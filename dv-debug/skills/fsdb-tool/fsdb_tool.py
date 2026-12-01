#!/usr/bin/env python3
"""fsdb_tool -- headless FSDB waveform queries over Verdi pynpi.

Runs under Verdi's bundled Python (3.6 in older releases, 3.11 in 2025.x);
always invoke through the `fsdbq` wrapper, which sets VERDI_HOME/PYTHONPATH
and a scratch cwd. `--serve SOCK` keeps one NPI session (license, open FSDBs,
loaded KDB) for many commands sent by fsdbq_client.py.

Output is TSV with a header row. Times print once, exact, as an integer in
the FSDB's own time unit, read from the file: the largest unit holding a whole
number of ticks (1ps or 10ps -> ps, 1ns -> ns). Every time column names it
(time_ps, produced_ps, ...); bare numbers in time arguments are read in it.
Values are hex by default; a nibble holding any x (or z) prints as
x (or z). Exit codes: 0 ok, 2 signal/scope not found, 3 KDB unavailable.
"""

import argparse
import collections
import difflib
import os
import re
import sys

# pynpi's C layer prints banners and log paths straight to fd 1/2. Keep the
# real descriptors for Python and point the C-level ones at /dev/null so the
# TSV on stdout stays machine-clean.
_out_fd = os.dup(1)
_err_fd = os.dup(2)
_null = os.open(os.devnull, os.O_WRONLY)
os.dup2(_null, 1)
os.dup2(_null, 2)
sys.stdout = os.fdopen(_out_fd, "w")
sys.stderr = os.fdopen(_err_fd, "w")

# lang must be imported before npisys.init(): imported later, get_hdl_info()
# returns statements with an empty line number.
from pynpi import lang, npisys, waveform  # noqa: E402

BIN = waveform.VctFormat_e.BinStrVal
EXIT_NOT_FOUND = 2
EXIT_NO_KDB = 3

_UNIT_FS = {"fs": 1, "ps": 10**3, "ns": 10**6, "us": 10**9, "ms": 10**12, "s": 10**15}


# ---------------------------------------------------------------- time/value


class Clock(object):
    """FSDB time unit. One tick = mult x unit, where unit is the largest of
    s..fs that holds a whole number of ticks (1ps -> ps x1, 10ps -> ps x10,
    1ns -> ns x1). Times print and bare time arguments read in unit."""

    def __init__(self, scale_unit):
        m = re.match(r"^\s*([\d.]+)\s*([a-z]+)\s*$", scale_unit)
        if not m or m.group(2) not in _UNIT_FS:
            raise SystemExit("unsupported FSDB scale unit: %r" % scale_unit)
        self.text = scale_unit.strip()
        self.unit_fs = float(m.group(1)) * _UNIT_FS[m.group(2)]
        fs = int(round(self.unit_fs))
        if fs < 1 or abs(fs - self.unit_fs) > 1e-6:
            raise SystemExit("unsupported FSDB scale unit: %r" % scale_unit)
        self.unit = next(u for u in ("s", "ms", "us", "ns", "ps", "fs") if fs % _UNIT_FS[u] == 0)
        self.mult = fs // _UNIT_FS[self.unit]

    def show(self, t):
        """ticks -> integer in self.unit."""
        return t * self.mult

    def col(self, name):
        """column name carrying the unit: time -> time_ps."""
        return "%s_%s" % (name, self.unit)

    def text_at(self, t):
        """ticks -> '2094999ps', for messages."""
        return "%d%s" % (self.show(t), self.unit)


def parse_time(tok, clk):
    """'100ns' / '1.5us' / '25' (bare = clk.unit, as times print) / '@100ns' -> ticks."""
    tok = tok.lstrip("@").strip()
    m = re.match(r"^([\d.]+)\s*([a-z]*)$", tok)
    if not m:
        raise SystemExit("bad time: %r (use e.g. 100ns, 1.5us, or a bare number in the unit times print in)" % tok)
    val, unit = float(m.group(1)), m.group(2)
    if not unit:
        return int(round(val / clk.mult))
    if unit not in _UNIT_FS:
        raise SystemExit("bad time unit in %r" % tok)
    return int(round(val * _UNIT_FS[unit] / clk.unit_fs))


def fmt_val(bits, radix="hex"):
    """BinStrVal string (MSB first) -> hex, x/z kept per nibble."""
    if radix == "bin" or not re.match(r"^[01xzXZ]+$", bits or ""):
        return bits
    bits = bits.lower()
    pad = (-len(bits)) % 4
    bits = "0" * pad + bits
    out = []
    for i in range(0, len(bits), 4):
        nib = bits[i : i + 4]
        if "x" in nib:
            out.append("x")
        elif "z" in nib:
            out.append("z")
        else:
            out.append("%x" % int(nib, 2))
    return "".join(out)


def has_x(bits):
    return bool(bits) and any(c in "xzXZ" for c in bits)


# ---------------------------------------------------------------- signals


class Sig(object):
    """A dumped signal, optionally narrowed to a [msb:lsb] / [bit] slice."""

    def __init__(self, hdl, name, sl=None):
        self.hdl = hdl
        self.name = name  # name as the user should see it
        self.slice = sl  # (msb, lsb) or None
        self.fmt = BIN
        if hdl.is_string():
            self.fmt = waveform.VctFormat_e.StringVal
        elif hdl.is_real():
            self.fmt = waveform.VctFormat_e.RealVal

    def cut(self, raw):
        if self.slice is None or self.fmt != BIN or raw is None:
            return raw
        left, right = self.hdl.left_range(), self.hdl.right_range()
        msb, lsb = self.slice
        step = -1 if msb >= lsb else 1
        out = []
        for p in range(msb, lsb + step, step):
            idx = (left - p) if left >= right else (p - left)
            if 0 <= idx < len(raw):
                out.append(raw[idx])
        return "".join(out)


def all_sig_names(f):
    names = []

    def walk(scope):
        for s in scope.sig_list() or []:
            names.append(s.full_name())
        for c in scope.child_scope_list() or []:
            walk(c)

    for top in f.top_scope_list() or []:
        walk(top)
    return names


def die_not_found(f, name, what="signal"):
    pool = (
        all_sig_names(f)
        if what == "signal"
        else [s.full_name() for s in iter_scopes(f, None, None)]
    )
    near = difflib.get_close_matches(name, pool, n=5, cutoff=0.5)
    sys.stderr.write("%s not found: %s\n" % (what, name))
    if near:
        sys.stderr.write("did you mean:\n")
        for n in near:
            sys.stderr.write("  %s\n" % n)
    sys.stderr.flush()
    raise SystemExit(EXIT_NOT_FOUND)


_SEL = re.compile(r"^(.*)\[(\d+)(?::(\d+))?\]$")


def resolve_sig(f, name):
    """Hierarchical name -> Sig, or None when not dumped. A trailing
    [msb:lsb] / [bit] slices a vector; on an unpacked array it selects the
    element instead (mem[2])."""
    m = _SEL.match(name)
    if m:
        hdl = f.sig_by_name(m.group(1))
        if hdl is not None and hdl.range_size() > 1 and not hdl.has_member():
            msb = int(m.group(2))
            lsb = int(m.group(3)) if m.group(3) is not None else msb
            return Sig(hdl, name, (msb, lsb))
    hdl = f.sig_by_name(name)
    return Sig(hdl, name) if hdl is not None else None


def open_sig(f, name):
    s = resolve_sig(f, name)
    if s is None:
        die_not_found(f, name)
    return s


def value_at(sig, t):
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(t):
            return None
        return sig.cut(str(vct.value(sig.fmt)))
    finally:
        vct.release()


def iter_changes(sig, b, e):
    """(b, value at b), then every change in (b, e]."""
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(b):
            return
        prev = sig.cut(str(vct.value(sig.fmt)))
        yield b, prev
        while vct.goto_next():
            t = vct.time()
            if t > e:
                break
            v = sig.cut(str(vct.value(sig.fmt)))
            if v != prev:  # a slice may not change when the vector does
                yield t, v
                prev = v
    finally:
        vct.release()


def iter_scopes(f, root, depth):
    """Yield scope handles under root (or all tops), depth-limited."""

    def walk(s, d):
        yield s
        if depth is not None and d >= depth:
            return
        for c in s.child_scope_list() or []:
            for x in walk(c, d + 1):
                yield x

    tops = [root] if root is not None else (f.top_scope_list() or [])
    for top in tops:
        for x in walk(top, 0):
            yield x


def open_scope(f, name):
    s = f.scope_by_name(name)
    if s is None:
        die_not_found(f, name, "scope")
    return s


# ---------------------------------------------------------------- output


def emit(header, rows, max_rows):
    w = sys.stdout.write
    w("\t".join(header) + "\n")
    n = 0
    extra = 0
    for r in rows:
        if max_rows and n >= max_rows:
            extra += 1
            continue
        w("\t".join(str(c) for c in r) + "\n")
        n += 1
    if extra:
        w("... %d more (narrow with -b/-e or raise --max)\n" % extra)


# ---------------------------------------------------------------- commands


def cmd_info(f, clk, a):
    b, e = f.min_time(), f.max_time()
    rows = [
        ["file", f.name()],
        ["unit", clk.text],
        ["begin_" + clk.unit, clk.show(b)],
        ["end_" + clk.unit, clk.show(e)],
    ]
    rows += [["top", s.full_name()] for s in f.top_scope_list() or []]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


def cmd_scopes(f, clk, a):
    root = open_scope(f, a.scope) if a.scope else None
    emit(
        ["scope", "module"],
        ([s.full_name(), s.def_name() or ""] for s in iter_scopes(f, root, a.depth)),
        a.max,
    )


def cmd_sigs(f, clk, a):
    root = open_scope(f, a.scope)
    pat = re.compile(a.grep) if a.grep else None

    def rows():
        for sc in iter_scopes(f, root, a.depth):
            for s in sc.sig_list() or []:
                n = s.full_name()
                if pat is None or pat.search(n):
                    yield [n, s.range_size()]

    emit(["signal", "width"], rows(), a.max)


def split_at(items, clk):
    """Separate the '@t' token from signal names."""
    names = [x for x in items if not x.startswith("@")]
    times = [x for x in items if x.startswith("@")]
    if len(times) != 1:
        raise SystemExit("give exactly one time as @<t>, e.g. @100ns")
    return names, parse_time(times[0], clk)


def cmd_value(f, clk, a):
    names, t = split_at(a.items, clk)
    sigs = [open_sig(f, n) for n in names]
    emit(
        ["signal", "value"],
        ([s.name, fmt_val(value_at(s, t) or "", a.radix)] for s in sigs),
        a.max,
    )


def window(f, clk, a):
    b = parse_time(a.b, clk) if a.b else f.min_time()
    e = parse_time(a.e, clk) if a.e else f.max_time()
    return b, e


def cmd_changes(f, clk, a):
    s = open_sig(f, a.sig)
    b, e = window(f, clk, a)
    rows = (
        []
        if b > f.max_time()
        else (
            [clk.show(t), fmt_val(v, a.radix)] for t, v in iter_changes(s, b, e)
        )
    )
    emit([clk.col("time"), "value"], rows, a.max)


# ---------------------------------------------------------------- clocked


class Prober(object):
    """Keeps one VCT per signal open for repeated random-access reads."""

    def __init__(self):
        self._vct = {}

    def at(self, sig, t):
        vct = self._vct.get(id(sig))
        if vct is None:
            vct = self._vct[id(sig)] = sig.hdl.create_vct()
        if not vct.goto_time(t):
            return None
        return sig.cut(str(vct.value(sig.fmt)))

    def close(self):
        for v in self._vct.values():
            v.release()


def rising_edges(clk_sig, b, e):
    """Times in [b, e] where the clock goes 0 -> 1 (x -> 1 is not an edge)."""
    vct = clk_sig.hdl.create_vct()
    out = []
    try:
        if not vct.goto_time(max(b - 1, 0)):
            return out
        prev = clk_sig.cut(str(vct.value(BIN)))
        while vct.goto_next():
            t = vct.time()
            if t > e:
                break
            v = clk_sig.cut(str(vct.value(BIN)))
            if t >= b and prev == "0" and v == "1":
                out.append(t)
            prev = v
    finally:
        vct.release()
    return out


def to_int(bits):
    if bits is None or has_x(bits) or not re.match(r"^[01]+$", bits):
        return None
    return int(bits, 2)


_TOK = re.compile(
    r"\s*(\|\||&&|==|!=|!|\(|\)|0x[0-9a-fA-F]+|\d+|[A-Za-z_$][\w$.\[\]:]*)"
)


class When(object):
    """Tiny boolean filter: names, ints, == != && || ! ( ). Unknown (x/z)
    operands make the result unknown, and unknown counts as false."""

    def __init__(self, text):
        self.toks = []
        pos = 0
        text = text.strip()
        while pos < len(text):
            m = _TOK.match(text, pos)
            if not m or m.end() == pos:
                raise SystemExit("bad --when near: %r" % text[pos:])
            self.toks.append(m.group(1))
            pos = m.end()
        self.names = [t for t in self.toks if re.match(r"^[A-Za-z_$]", t)]

    def eval(self, env):
        self.i = 0
        self.env = env
        v = self._or()
        if self.i != len(self.toks):
            raise SystemExit("bad --when: trailing %r" % self.toks[self.i])
        return v is not None and v != 0

    def _peek(self):
        return self.toks[self.i] if self.i < len(self.toks) else None

    def _or(self):
        v = self._and()
        while self._peek() == "||":
            self.i += 1
            r = self._and()
            if v or r:
                v = 1
            elif v is None or r is None:
                v = None
            else:
                v = 0
        return v

    def _and(self):
        v = self._not()
        while self._peek() == "&&":
            self.i += 1
            r = self._not()
            if v == 0 or r == 0:
                v = 0
            elif v is None or r is None:
                v = None
            else:
                v = 1
        return v

    def _not(self):
        if self._peek() == "!":
            self.i += 1
            v = self._not()
            return None if v is None else int(not v)
        return self._cmp()

    def _cmp(self):
        v = self._atom()
        op = self._peek()
        if op in ("==", "!="):
            self.i += 1
            r = self._atom()
            if v is None or r is None:
                return None
            return int((v == r) if op == "==" else (v != r))
        return v

    def _atom(self):
        t = self._peek()
        if t is None:
            raise SystemExit("bad --when: unexpected end")
        self.i += 1
        if t == "(":
            v = self._or()
            if self._peek() != ")":
                raise SystemExit("bad --when: missing )")
            self.i += 1
            return v
        if t.startswith("0x"):
            return int(t, 16)
        if t.isdigit():
            return int(t)
        return to_int(self.env[t])


def cmd_sample(f, clk, a):
    clock = open_sig(f, a.clk)
    sigs = [open_sig(f, n) for n in a.sigs]
    when = When(a.when) if a.when else None
    wsigs = dict((n, open_sig(f, n)) for n in (when.names if when else []))
    b, e = window(f, clk, a)
    pr = Prober()

    def rows():
        for idx, t in enumerate(rising_edges(clock, b, e)):
            ts = t if a.post else max(t - 1, 0)
            if when is not None:
                env = dict((n, pr.at(s, ts)) for n, s in wsigs.items())
                if not when.eval(env):
                    continue
            yield [idx, clk.show(t)] + [
                fmt_val(pr.at(s, ts) or "", a.radix) for s in sigs
            ]

    try:
        emit(["edge", clk.col("time")] + [s.name for s in sigs], rows(), a.max)
    finally:
        pr.close()


def cmd_find(f, clk, a):
    if (a.eq is None) == (not a.x):
        raise SystemExit("give exactly one of --eq V or --x")
    s = open_sig(f, a.sig)
    b, e = window(f, clk, a)
    want = (
        a.eq.lower()[2:]
        if a.eq and a.eq.lower().startswith("0x")
        else (a.eq.lower() if a.eq else None)
    )

    def rows():
        if b > f.max_time():
            return
        for t, v in iter_changes(s, b, e):
            hexv = fmt_val(v)
            hit = has_x(v) if a.x else hexv.lstrip("0") == want.lstrip("0")
            if hit:
                yield [clk.show(t), fmt_val(v, a.radix)]
                if not a.all:
                    return

    emit([clk.col("time"), "value"], rows(), a.max)


def x_since(sig, t):
    """None if sig has no x/z at t, else the start of the x/z run holding t."""
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(t):
            return None
        if not has_x(sig.cut(str(vct.value(BIN)))):
            return None
        since = vct.time()
        while vct.goto_prev():
            if has_x(sig.cut(str(vct.value(BIN)))):
                since = vct.time()
            else:
                break
        return since
    finally:
        vct.release()


def scope_sigs(f, root, depth):
    for sc in iter_scopes(f, root, depth):
        for h in sc.sig_list() or []:
            yield Sig(h, h.full_name())


def cmd_xscan(f, clk, a):
    root = open_scope(f, a.scope)
    _, t = split_at([a.at], clk)
    found = []
    for s in scope_sigs(f, root, a.depth):
        if s.fmt != BIN:
            continue
        xs = x_since(s, t)
        if xs is not None:
            found.append((xs, s.name, value_at(s, t)))
    found.sort()
    emit(
        ["signal", clk.col("x_since"), "value"],
        ([n, clk.show(xs), fmt_val(v, a.radix)] for xs, n, v in found),
        a.max,
    )


def cmd_last_activity(f, clk, a):
    root = open_scope(f, a.scope)
    end = f.max_time()
    found = []
    for s in scope_sigs(f, root, None if a.recursive else 0):
        vct = s.hdl.create_vct()
        try:
            if vct.goto_time(end):
                found.append((vct.time(), s.name, str(vct.value(s.fmt))))
        finally:
            vct.release()
    found.sort()
    emit(
        ["signal", clk.col("last_change"), "value"],
        ([n, clk.show(t), fmt_val(v, a.radix)] for t, n, v in found),
        a.max,
    )


def cmd_hs(f, clk, a):
    clock, valid, ready = (open_sig(f, n) for n in (a.clk, a.valid, a.ready))
    b, e = window(f, clk, a)
    pr = Prober()
    xfer = []
    best = (0, None, None)  # (cycles, begin, end)
    run_n, run_b = 0, None
    last_pending = 0
    try:
        for t in rising_edges(clock, b, e):
            v = pr.at(valid, t - 1) == "1"
            r = pr.at(ready, t - 1) == "1"
            last_pending = int(v and not r)
            if v and r:
                xfer.append(t)
            if v and not r:
                if run_n == 0:
                    run_b = t
                run_n += 1
                if run_n > best[0]:
                    best = (run_n, run_b, t)
            else:
                run_n = 0
    finally:
        pr.close()

    def tt(t):
        return [clk.show(t) if t is not None else "-"]

    rows = [
        ["transfers", len(xfer)],
        [clk.col("first_transfer")] + tt(xfer[0] if xfer else None),
        [clk.col("last_transfer")] + tt(xfer[-1] if xfer else None),
        ["longest_stall_cycles", best[0]],
        [clk.col("longest_stall_begin")] + tt(best[1]),
        [clk.col("longest_stall_end")] + tt(best[2]),
        ["pending_at_end", last_pending],
    ]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


# ---------------------------------------------------------------- KDB trace

_INFO = re.compile(r"^(\w+), (.*), \{(.+?)\s*:\s*(\d+)\s*\}$")
_SKIP_DRV = ("npiEventControl",)  # clock events are not data/control X paths


def hdl_info(h):
    """lang handle -> (npi_type, text, 'file:line' or '')."""
    s = lang.get_hdl_info(h).strip()
    m = _INFO.match(s)
    if m:
        return m.group(1), m.group(2), "%s:%s" % (m.group(3), m.group(4))
    parts = s.split(", ", 2)
    return parts[0], (parts[1] if len(parts) > 1 else ""), ""


# The design npisys has loaded: {"dir": simv.daidir, "stamp": its kdb mtimes}.
# A later load_design replaces it, so one --serve process can switch designs.
_KDB = {}


def _kdb_stamp(kdb, names):
    """mtimes of simv.daidir, its kdb entries and their children: a recompile
    rewrites some of them, so a changed stamp means the loaded design is stale.
    None when the tree changes under us (then reload)."""
    try:
        out = [os.path.getmtime(kdb)]
        for n in names:
            d = os.path.join(kdb, n)
            out.append(os.path.getmtime(d))
            if os.path.isdir(d):
                out.extend(
                    os.path.getmtime(os.path.join(d, c)) for c in sorted(os.listdir(d))
                )
        return out
    except OSError:
        return None


def load_kdb(a, quiet=False):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    kdb = a.kdb or os.path.join(
        os.path.dirname(os.path.join(base, a.fsdb)), "simv.daidir"
    )
    kdb = os.path.join(base, kdb)
    key = os.path.realpath(kdb)
    names, stamp = [], None
    if os.path.isdir(kdb):
        names = sorted(
            n for n in os.listdir(kdb) if n.startswith("kdb") or n.endswith(".kdb")
        )
        stamp = _kdb_stamp(kdb, names)
    if (
        names
        and stamp is not None
        and _KDB.get("dir") == key
        and _KDB.get("stamp") == stamp
    ):
        return
    _KDB.clear()
    ok = bool(names) and bool(npisys.load_design([sys.argv[0], "-dbdir", kdb]))
    if not ok:
        if not quiet:
            sys.stderr.write(
                "KDB not available at %s\n"
                "compile with -kdb -lca\n" % kdb
            )
            sys.stderr.flush()
        raise SystemExit(EXIT_NO_KDB)
    _KDB.update(dir=key, stamp=stamp)


def stmt_rows(stmts):
    """DrvLoadStmt list -> [kind, file:line, statement, signals]."""
    rows = []
    for d in stmts:
        utype, utext, uloc = hdl_info(d.get_use_hdl())
        if utype in _SKIP_DRV:
            continue
        if utype == "npiPort":
            kind = "port"
        elif d.get_num_sig_use() == 0:
            kind = "ctrl"
        else:
            kind = "data"
        names = [
            hdl_info(h)[1]
            for h in d.get_sig_hdl_list()
            if hdl_info(h)[0] != "npiConstant"
        ]
        rows.append([kind, uloc, utext, ",".join(names)])
    return rows


NO_DRV_HINT = (
    "no driver statements for %s in KDB. If it is an interface/TB "
    "signal wired to a DUT port, query the DUT-side port instead "
    "(find it with `sigs <scope> --grep`).\n"
)


def cmd_drivers(f, clk, a):
    open_sig(f, a.sig)
    load_kdb(a)
    rows = stmt_rows(lang.trace_driver2(a.sig))
    if not rows:
        sys.stderr.write(NO_DRV_HINT % a.sig)
    emit(["kind", "file:line", "statement", "reads"], rows, a.max)


def cmd_loads(f, clk, a):
    open_sig(f, a.sig)
    load_kdb(a)
    emit(
        ["kind", "file:line", "statement", "drives"],
        stmt_rows(lang.trace_load2(a.sig)),
        a.max,
    )


_IDX = re.compile(r"^(.*?)\[(.+)\]$")
_IDENT = re.compile(r"[A-Za-z_]\w*(?:\[\d+(?::\d+)?\])?")


def _split_idx(text):
    """'a.g[3].mem[rd[1:0]]' -> ('a.g[3].mem', 'rd[1:0]'): split at the '[' that
    matches the final ']' (earlier brackets are generate-scope names)."""
    if not text.endswith("]"):
        return None
    depth = 0
    for i in range(len(text) - 1, -1, -1):
        if text[i] == "]":
            depth += 1
        elif text[i] == "[":
            depth -= 1
            if depth == 0:
                return (text[:i], text[i + 1 : -1]) if i > 0 else None
    return None


def resolve_read(f, text, t):
    """A driver's read expression -> dumped signal names to probe at t.
    `mem[rd_ptr[1:0]]` yields the element rd_ptr selects at t (every element
    if the index is unknown) plus the index signal itself."""
    if resolve_sig(f, text) is not None:
        return [text]
    m = _split_idx(text)
    if not m:
        return []
    base, idx = m
    prefix = base.rsplit(".", 1)[0]
    idx_names = ["%s.%s" % (prefix, n) for n in _IDENT.findall(idx)]
    out = [n for n in idx_names if resolve_sig(f, n) is not None]
    arr = f.sig_by_name(base)
    if arr is None or not arr.has_member():
        return out
    elems = [x.full_name() for x in arr.member_list() or []]
    if len(out) == 1 and _IDENT.fullmatch(idx):
        v = to_int(value_at(resolve_sig(f, out[0]), t))
        if v is not None and "%s[%d]" % (base, v) in elems:
            return out + ["%s[%d]" % (base, v)]
    return out + elems


def last_change(sig, t):
    vct = sig.hdl.create_vct()
    try:
        return vct.time() if vct.goto_time(t) else 0
    finally:
        vct.release()


def cmd_xtrace(f, clk, a):
    root = open_sig(f, a.sig)
    _, t = split_at([a.at], clk)
    if not has_x(value_at(root, t)):
        sys.stdout.write("no X on %s at %s\n" % (a.sig, clk.text_at(t)))
        return
    load_kdb(a)
    chain, sources, seen = [], [], set()

    def visit(name, t_probe, depth):
        """name holds X at t_probe. Look at its drivers' inputs when that
        value was produced (tc), and one tick earlier for flops."""
        seen.add(name)
        tc = last_change(resolve_sig(f, name), t_probe)
        probes = [tc] + ([tc - 1] if tc > 0 else [])
        best_loc, nxt = "", []
        stmts = stmt_rows(lang.trace_driver2(name))
        if not stmts:
            sys.stderr.write(NO_DRV_HINT % name)
        for kind, loc, text, reads in stmts:
            if kind == "port":
                continue
            if not best_loc and kind == "data":
                best_loc = loc
            for r in [x for x in reads.split(",") if x]:
                for rn in resolve_read(f, r, tc):
                    rs = resolve_sig(f, rn)
                    hit = next((p for p in probes if has_x(value_at(rs, p))), None)
                    if hit is not None and rn not in seen:
                        nxt.append((rn, hit, loc))
        row = [name, clk.show(tc)]
        if not nxt:
            sources.append(["SOURCE" if stmts else "SOURCE?"] + row + [best_loc])
        elif depth >= a.depth_limit:
            sources.append(["SOURCE?"] + row + [best_loc])
        else:
            chain.append([depth] + row + [nxt[0][2]])
            for rn, hit, _ in nxt:
                if rn not in seen:
                    visit(rn, hit, depth + 1)

    visit(a.sig, t, 0)
    emit(["depth", "signal", clk.col("changed_at"), "file:line"], chain + sources, a.max)


def _split_reads(reads):
    return [x for x in reads.split(",") if x]


def _drv_info(name):
    """Driver statements of `name` -> (main data stmt or None, all data read
    texts, is_reg, ctrl read names, has_drivers, every data stmt). The main
    statement is the first data statement with reads (else the first); the
    reads are the union over every data statement (a flop with reset + load +
    shift reads all of them); port crossings are not rows."""
    stmts = [
        r for r in stmt_rows(lang.trace_driver2(_vec_base(name))) if r[0] != "port"
    ]
    data = [r for r in stmts if r[0] == "data"]
    main = next((r for r in data if r[3]), data[0] if data else None)
    reads, ctrl = [], []
    for r in data:
        for n in _split_reads(r[3]):
            if n not in reads:
                reads.append(n)
    for r in stmts:
        if r[0] == "ctrl":
            for n in _split_reads(r[3]):
                if n not in ctrl:
                    ctrl.append(n)
    is_reg = any("<=" in r[2] for r in data)
    return main, reads, is_reg, ctrl, bool(stmts), data


LOC_CAP = 8  # line numbers listed per signal before '...(+N)'


def _locs(data, base=False):
    """Data statements -> 'f.sv:101,104,105' (lines sorted, one file named
    once); more than LOC_CAP lines end with ',...(+N)'. base: file basename."""
    pairs = sorted(
        set(
            (fn, int(ln))
            for fn, ln in (r[1].rsplit(":", 1) for r in data if ":" in r[1])
            if ln.isdigit()
        )
    )
    by_file = collections.OrderedDict()
    for fn, ln in pairs:
        by_file.setdefault(os.path.basename(fn) if base else fn, []).append(str(ln))
    parts, n = [], 0
    for fn, lns in by_file.items():
        keep = lns[: max(0, LOC_CAP - n)]
        n += len(lns)
        if keep:
            parts.append("%s:%s" % (fn, ",".join(keep)))
    out = ",".join(parts)
    if n > LOC_CAP:
        out += ",...(+%d)" % (n - LOC_CAP)
    return out


def _abs_read(f, text, name):
    """KDB prints some control reads relative to the driven signal's scope."""
    if resolve_sig(f, text) is not None or "." not in name:
        return text
    cand = "%s.%s" % (name.rsplit(".", 1)[0], text)
    return cand if resolve_sig(f, cand) is not None else text


def _vec_base(name):
    """'a.b.v[15:8]' -> 'a.b.v' (KDB is queried on the whole vector)."""
    return re.sub(r"\[\d+:\d+\]$", "", name)


def _qualify(f, via, name):
    """Port-connection expressions are relative to the instance's parent scope."""
    if resolve_sig(f, via) is not None:
        return via
    parent = name.rsplit(".", 2)[0] if name.count(".") >= 2 else ""
    scopes = [parent]
    if parent.endswith("]") and "." in parent:
        scopes.append(parent.rsplit(".", 1)[0])  # generate block is transparent
    for sc in scopes:
        cand = "%s.%s" % (sc, via) if sc else via
        if resolve_sig(f, cand) is not None:
            return cand
    return None


def _through_ports(f, name, seen):
    """A port-connected name -> the net that actually drives it (the deepest
    port crossing's source), so rows are named after real drivers."""
    while True:
        ports = [
            r for r in stmt_rows(lang.trace_driver2(_vec_base(name))) if r[0] == "port"
        ]
        via = _split_reads(ports[-1][3])[0] if ports and ports[-1][3] else None
        via = _qualify(f, via, name) if via else None
        if via is None or via == name or via in seen:
            return name
        seen.add(via)
        name = via


def _kind(is_reg, has_reads):
    if not has_reads:
        return "src"
    return "reg" if is_reg else "comb"


def _static_name(f, text):
    """Static read text -> (display name, name to trace) ; arrays as name[*]."""
    if resolve_sig(f, text) is not None:
        return text, text
    m = _split_idx(text)
    if m and f.sig_by_name(m[0]) is not None:
        return m[0] + "[*]", m[0]
    return None, None


def walk_upstream(
    f,
    sig,
    t=None,
    max_stages=8,
    clk=None,
    clk_sig=None,
    follow=(),
    stop=(),
    radix="hex",
    budget=0,
    trunc=None,
):
    """Walk the KDB driver graph upstream of `sig`.
    t=None: static, breadth-first over all data reads (path).
    t given: one chain following values at/before t (timeline): per level the
    data read produced latest, a --follow signal when the level reads it, and
    ending at a --stop signal. Rows are dicts: stage kind signal loc stmt ctrl
    value produced inputs up (+ expected/actual/note for timeline).
    budget (0 = none) caps the signals visited by path and the inputs resolved
    per timeline row; each cut appends a message line to `trunc`."""
    trunc = [] if trunc is None else trunc
    rows, seen = [], set([sig])
    if t is None:
        # 0-1 BFS: stage = minimum register count from the start (reg hop = 1,
        # comb/port hop = 0), independent of discovery order.
        info, dist, done = {}, {}, set()

        def lookup(name):
            """-> real driver net behind ports; caches its driver info."""
            thru = _through_ports(f, name, set())
            if thru not in info:
                info[thru] = _drv_info(thru)
            return thru

        def hop(name):
            return 1 if _kind(info[name][2], bool(info[name][1])) == "reg" else 0

        start = lookup(sig)
        dist[start] = hop(start)
        dq = collections.deque([(start, start)])
        while dq:
            disp, name = dq.popleft()
            if name in done:
                continue
            if budget and len(done) >= budget:
                trunc.append(
                    "... walk truncated after %d signals (raise --max or "
                    "narrow with --to/--max-stages)\n" % len(done)
                )
                break
            done.add(name)
            main, reads, is_reg, ctrl, has, data = info[name]
            if not has:
                sys.stderr.write(NO_DRV_HINT % name)
            kind = _kind(is_reg, bool(reads))
            stage = dist[name]
            rows.append(
                {
                    "stage": stage,
                    "kind": kind,
                    "signal": disp,
                    "loc": (_locs(data) if len(data) > 1 else main[1]) if main else "",
                    "stmt": main[2] if main else "",
                    "ctrl": ",".join(ctrl),
                    "value": "",
                    "produced": "",
                    "inputs": "",
                    "up": "",
                }
            )
            if stage >= max_stages and kind == "reg":
                continue
            for r in reads:
                d, n = _static_name(f, _abs_read(f, r, name))
                if n is None:
                    continue
                thru = lookup(n)
                if thru in done:
                    continue
                w = (
                    0 if _vec_base(thru) == _vec_base(name) else hop(thru)
                )  # X[3:0] -> X: one register
                if thru not in dist or stage + w < dist[thru]:
                    dist[thru] = stage + w
                    item = (d if thru == n else thru, thru)
                    if w:
                        dq.append(item)
                    else:
                        dq.appendleft(item)
        return rows

    name, tprobe, stage, prev = sig, t, 0, None
    while True:
        s = resolve_sig(f, name)
        tc = last_change(s, tprobe)
        val = value_at(s, tprobe)
        main, reads, is_reg, ctrl, has, _ = _drv_info(name)
        if not has:
            sys.stderr.write(NO_DRV_HINT % name)
        text = main[2] if main else ""
        kind = _kind(is_reg, bool(reads))
        tin = (tc - 1 if tc > 0 else tc) if kind == "reg" else tc
        if kind == "reg" and not (prev and _vec_base(prev) == _vec_base(name)):
            stage += 1  # X[3:0] then X is one register, counted once
        ins, cand, ups = [], {}, []
        sel = [] if reads else [_vec_base(_abs_read(f, r, name)) for r in ctrl]
        cut = False
        for r in (
            reads if reads else sel
        ):  # constant-only: selector values shown, chain ends
            r = _abs_read(f, r, name)  # part-selects ('s1_data[11:0]') come unqualified
            m = None if resolve_sig(f, r) is not None else _split_idx(r)
            names = resolve_read(f, r, tin)
            if not names and m and resolve_sig(f, m[0]) is not None:
                names = [m[0]]  # array dumped as one flat signal
            if budget and len(ins) + len(names) > budget:
                names, cut = names[: budget - len(ins)], True
            for rn in names:
                rs = resolve_sig(f, rn)
                rv = value_at(rs, tin)
                ins.append("%s=%s" % (rn, fmt_val(rv, radix)))
                pr = last_change(rs, tin)
                cand[rn] = pr
                if m and not rn.startswith(m[0] + "["):
                    continue  # array index: shown, but the element is the data
                if rn not in seen and reads:
                    ups.append((rn, pr, rv))
            if cut:
                trunc.append(
                    "... inputs of %s truncated after %d signals (raise --max)\n"
                    % (name, len(ins))
                )
                break
        up, up_prod = None, -1
        if ups:  # the unique read equal to this row's value, else the latest produced
            eq = [u for u in ups if u[2] == val]
            if len(eq) == 1:
                pick = eq[0]
            else:
                top = max(u[1] for u in ups)
                tied = [u for u in ups if u[1] == top]
                pick = next((u for u in tied if u[2] == val), tied[0])
            up, up_prod = pick[0], pick[1]
        ctrl_c = {}
        for r in ctrl:
            for rn in resolve_read(f, r, tin):
                ctrl_c[rn] = rn
        note = []
        exp = {"reg": 1, "comb": 0}.get(kind, "-")
        act = "-"
        if up is not None:
            act = len(rising_edges(clk_sig, up_prod + 1, tc)) if tc > up_prod else 0
            if kind == "reg" and act - 1 > 0:
                note.append("held %d" % (act - 1))
        if has_x(val):
            note.append("x")
        if not has:
            note.append("no-driver")
        rows.append(
            {
                "stage": stage,
                "kind": kind,
                "signal": name,
                "loc": main[1] if main else "",
                "stmt": text,
                "ctrl": ",".join(ctrl),
                "value": fmt_val(val, radix),
                "produced": tc,
                "inputs": ",".join(ins) or "-",
                "up": up or "",
                "expected": exp,
                "actual": act,
                "note": ",".join(note),
            }
        )
        if name in stop or kind == "src" or stage >= max_stages:
            break
        nxt = next((x for x in follow if x in cand or x in ctrl_c), None) or up
        if nxt is None or nxt in seen:
            break
        seen.add(nxt)
        prev, name, tprobe = name, _through_ports(f, nxt, seen), tin
    return rows


def _budget(a):
    """Signals a walk may visit (path) or resolve per row (timeline)."""
    return 4 * a.max if a.max else 0


def cmd_path(f, clk, a):
    open_sig(f, a.sig)
    load_kdb(a)
    trunc = []
    rows = walk_upstream(f, a.sig, None, a.max_stages, budget=_budget(a), trunc=trunc)
    emit(
        ["stage", "kind", "signal", "file:line", "statement", "ctrl"],
        [
            [r["stage"], r["kind"], r["signal"], r["loc"], r["stmt"], r["ctrl"]]
            for r in rows
        ],
        a.max,
    )
    for ln in trunc:
        sys.stdout.write(ln)
    if a.to:
        hit = [r["stage"] for r in rows if r["signal"] == a.to]
        if hit:
            sys.stdout.write("total register stages to %s: %d\n" % (a.to, min(hit)))
        else:
            sys.stdout.write("%s not reached within %d stages\n" % (a.to, a.max_stages))


def cmd_timeline(f, clk, a):
    open_sig(f, a.sig)
    _, t = split_at([a.at], clk)
    clk_sig = open_sig(f, a.clk)
    load_kdb(a)
    trunc = []
    rows = walk_upstream(
        f,
        a.sig,
        t,
        a.max_stages,
        clk,
        clk_sig,
        a.follow or [],
        a.stop or [],
        a.radix,
        budget=_budget(a),
        trunc=trunc,
    )
    emit(
        [
            "stage",
            "kind",
            "signal",
            "value",
            clk.col("produced"),
            "inputs@produce",
            "expected_cyc",
            "actual_cyc",
            "note",
        ],
        [
            [
                r["stage"],
                r["kind"],
                r["signal"],
                r["value"],
                clk.show(r["produced"]) if r["produced"] != "" else "",
                r["inputs"],
                r["expected"],
                r["actual"],
                r["note"],
            ]
            for r in rows
        ],
        a.max,
    )
    for ln in trunc:
        sys.stdout.write(ln)


def _window_reads(f, text):
    """A read expression -> dumped names whose changes a window shows:
    the signal itself, or for `mem[idx]` the index signal(s) and every
    element (a flat-dumped array as one signal)."""
    if resolve_sig(f, text) is not None:
        return [text]
    m = _split_idx(text)
    if not m:
        return []
    base, idx = m
    prefix = base.rsplit(".", 1)[0]
    out = [
        n
        for n in ("%s.%s" % (prefix, x) for x in _IDENT.findall(idx))
        if resolve_sig(f, n) is not None
    ]
    arr = f.sig_by_name(base)
    if arr is None:
        return out
    if arr.has_member():
        return out + [x.full_name() for x in arr.member_list() or []]
    return out + [base]


def cmd_fanin(f, clk, a):
    """SIG and the signals its driver statements read (one level), every
    change in the window, merged in time order (drivers before SIG)."""
    target = open_sig(f, a.sig)
    b, e = window(f, clk, a)
    load_kdb(a)
    net = _through_ports(f, a.sig, set())
    stmts = [r for r in stmt_rows(lang.trace_driver2(_vec_base(net))) if r[0] != "port"]
    if not stmts:
        sys.stderr.write(NO_DRV_HINT % net)
    own = set([_vec_base(a.sig), _vec_base(net)])
    drv = collections.OrderedDict()  # name -> {"roles": [...], "rows": [...]}
    budget, cut = _budget(a), False
    for r in stmts:
        for text in _split_reads(r[3]):
            for n in _window_reads(f, _abs_read(f, text, net)):
                if _vec_base(n) in own:
                    continue  # a self-read: its changes are the target rows
                if n not in drv:
                    if budget and len(drv) >= budget:
                        cut = True
                        continue
                    drv[n] = {"roles": [], "rows": []}
                if r[0] not in drv[n]["roles"]:
                    drv[n]["roles"].append(r[0])
                drv[n]["rows"].append(r)
    data = [r for r in stmts if r[0] == "data"]
    sigs = [
        (n, ",".join(sorted(d["roles"])), _locs(d["rows"]), 0) for n, d in drv.items()
    ]
    sigs.append((a.sig, "target", _locs(data or stmts), 1))
    rows = []
    if b <= f.max_time():
        for i, (n, role, loc, last) in enumerate(sigs):
            s = target if last else resolve_sig(f, n)
            for t, v in iter_changes(s, b, e):
                rows.append(
                    (
                        (t, last, i),
                        [clk.show(t), n, fmt_val(v, a.radix), role, loc],
                    )
                )
    rows.sort(key=lambda x: x[0])
    emit(
        [clk.col("time"), "signal", "value", "role", "file:line"],
        [r for _, r in rows],
        a.max,
    )
    if net != a.sig:
        sys.stdout.write("via port: %s is driven by %s\n" % (a.sig, net))
    if cut:
        sys.stdout.write(
            "... drivers of %s truncated after %d signals (raise --max)\n"
            % (net, len(drv))
        )


# ---------------------------------------------------------------- main

# ---------------------------------------------------------------- errors

# log times: bare numbers are ps; $timeformat stamps carry a unit and decimals
_T = r"(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)?"
_RE_UVM = re.compile(
    r"^(?:#\s*)?(UVM_ERROR|UVM_FATAL) (?:(\S+)\((\d+)\) )?@\s*"
    + _T
    + r"\s*: (\S+) \[([^\]]+)\] ?(.*)$"
)
_RE_UVM_ANY = re.compile(r"^(?:#\s*)?UVM_(ERROR|FATAL)\b")
_RE_UVM_SUMMARY = re.compile(r"^(?:#\s*)?UVM_(ERROR|FATAL)\s*:\s*\d+\s*$")
_RE_IDENT = re.compile(r"(?<![\w.$])[A-Za-z_]\w*(?![\w(])")
_SV_WORDS = frozenset(
    """iff throughout within intersect first_match and or not
    if else posedge negedge disable inside dist""".split()
)
_RE_HIER = re.compile(r"\b[A-Za-z_]\w*(?:\.\w+)+")
_RE_SVA = re.compile(
    r'^"(\S+)", (\d+): (\S+): started at ' + _T + r" failed at " + _T + r"\s*$"
)
_RE_OFF = re.compile(r"^\s*Offending '(.*)'\s*$")
# a virtual-interface handle in checker source: vif.x, m_vif.x, cfg.vif.cb.x
_RE_VIF = re.compile(r"\b\w*vif((?:\.\w+)+)")
_RE_KV = re.compile(r"(\w+)=(\S+)")


def _tb_names(a):
    """(vif scope + '.', dut instance) from --tb/--vif/--dut."""
    tb = getattr(a, "tb", None) or "tb_top"
    vif = getattr(a, "vif", None) or tb + ".vif"
    dut = getattr(a, "dut", None) or tb + ".dut"
    return vif + ".", dut


def _vif_members(chain):
    """'.cb.out_data' -> ['cb.out_data', 'out_data'] (clocking block or not)."""
    parts = chain.strip(".").split(".")
    out = [".".join(parts)]
    if len(parts) > 1:
        out.append(parts[-1])
    return out


def _log_fs(num, unit):
    """Log time stamp -> femtoseconds (no unit: ps, VCS's default print)."""
    return int(round(float(num) * _UNIT_FS[unit or "ps"]))


def _log_text(fs, clk):
    """Femtoseconds -> '245000ps': in the FSDB's unit, or ps without an FSDB."""
    if clk is not None:
        return clk.text_at(int(round(fs / clk.unit_fs)))
    return "%sps" % _log_time(fs, None)


def _log_time(fs, clk):
    """Femtoseconds -> FSDB ticks, or ps (int when whole) without an FSDB."""
    if clk is not None:
        return int(round(fs / clk.unit_fs))
    return fs // 1000 if fs % 1000 == 0 else fs / 1000.0


def parse_log(lines, clk=None, unparsed=None):
    """run.log lines -> list of error dicts (UVM_ERROR/UVM_FATAL/SVA); "time"
    is in FSDB ticks (ps without clk), "fs" in femtoseconds. The UVM_ERROR
    [SVA] line the simulator prints right after an SVA failure is not a
    separate row; its message becomes the SVA row's message. UVM_ERROR /
    UVM_FATAL lines that match no format are appended to `unparsed`."""
    errs = []
    i = 0
    while i < len(lines):
        ln = lines[i].rstrip("\n")
        m = _RE_SVA.match(ln)
        if m:
            off = ""
            if i + 1 < len(lines):
                mo = _RE_OFF.match(lines[i + 1].rstrip("\n"))
                if mo:
                    off = mo.group(1)
                    i += 1
            fail = _log_fs(m.group(6), m.group(7))
            fields = ["started=%s" % _log_text(_log_fs(m.group(4), m.group(5)), clk)]
            if off:
                fields.append("offending=%s" % off)
            errs.append(
                {
                    "time": _log_time(fail, clk),
                    "fs": fail,
                    "sev": "SVA",
                    "id": m.group(3),
                    "comp": "-",
                    "file": m.group(1),
                    "line": int(m.group(2)),
                    "fields": " ".join(fields),
                    "kv": {},
                    "off": off,
                    "msg": "",
                }
            )
            if i + 1 < len(lines):
                mu = _RE_UVM.match(lines[i + 1].rstrip("\n"))
                if (
                    mu
                    and mu.group(7) == "SVA"
                    and _log_fs(mu.group(4), mu.group(5)) == fail
                ):
                    errs[-1]["msg"] = mu.group(8)
                    i += 1
            i += 1
            continue
        m = _RE_UVM.match(ln)
        if m:
            msg = m.group(8)
            kv = collections.OrderedDict()
            mn = re.search(r"#(\d+)", msg)
            if mn:
                kv["n"] = mn.group(1)
            for k, v in _RE_KV.findall(msg):
                kv[k] = v
            fs = _log_fs(m.group(4), m.group(5))
            errs.append(
                {
                    "time": _log_time(fs, clk),
                    "fs": fs,
                    "sev": m.group(1),
                    "id": m.group(7),
                    "comp": m.group(6),
                    "file": m.group(2),
                    "line": int(m.group(3)) if m.group(3) else 0,
                    "msg": msg,
                    "fields": " ".join("%s=%s" % kv_ for kv_ in kv.items()),
                    "kv": kv,
                    "off": "",
                }
            )
        elif (
            unparsed is not None
            and _RE_UVM_ANY.match(ln)
            and not _RE_UVM_SUMMARY.match(ln)
        ):
            unparsed.append(ln)
        i += 1
    return errs


def _dut_map(f, a):
    """HighConn FullName -> LowConn FullName for the ports of tb_top.dut, from
    the KDB (S1). {} when the KDB or the instance is unavailable."""
    try:
        load_kdb(a)
    except SystemExit:
        return {}
    out = {}
    L = lang.lang_l0
    inst = L.handle_by_name(_tb_names(a)[1], None)
    if not inst:
        return out
    it = L.iterate(L.Port, inst)
    while True:
        p = L.scan(it)
        if not p:
            break
        hi = L.handle(L.HighConn, p)
        lo = L.handle(L.LowConn, p)
        if not hi or not lo:
            continue
        h, l_ = L.get_str(L.FullName, hi), L.get_str(L.FullName, lo)
        if h and l_:
            out[h] = l_
    return out


def _map_signals(f, clk, a, err, logdir):
    """[(vif_signal, fsdb_path, dut_signal, via, dut_via)] for one error."""
    _VIF, _DUT = _tb_names(a)
    found = collections.OrderedDict()  # fsdb path -> (vif name or "-", via)
    scope_only = set()  # resolved in the checker scope only

    def add(path, vif, via):
        if path not in found and resolve_sig(f, path) is not None:
            found[path] = (vif, via)

    if err["file"]:
        try:
            with open(os.path.join(logdir, err["file"])) as fh:
                sl = fh.read().split("\n")
            for ln in sl[max(0, err["line"] - 6) : err["line"]]:
                for chain in _RE_VIF.findall(ln):
                    for n in _vif_members(chain):
                        add(_VIF + n, n, "src")
        except (IOError, OSError):
            pass
    for n in _RE_HIER.findall(err["off"]):
        if n.startswith(_VIF):
            add(n, n[len(_VIF) :], "src")
        elif _RE_VIF.match(n):
            for v in _vif_members(_RE_VIF.match(n).group(1)):
                add(_VIF + v, v, "src")
        else:
            add(n, "-", "src")
    if err["sev"] == "SVA" and "." in err["id"]:
        # unqualified names resolve in the assertion scope, then in the
        # instance the checker is bound into
        ascope = err["id"].rsplit(".", 1)[0]
        parent = ascope.rsplit(".", 1)[0] if "." in ascope else None
        rest = _RE_HIER.sub(" ", err["off"])
        for n in _RE_IDENT.findall(rest):
            if n in _SV_WORDS:
                continue
            ppath = "%s.%s" % (parent, n) if parent else None
            if ppath and resolve_sig(f, ppath) is not None:
                add(ppath, "-", "src")
            elif resolve_sig(f, "%s.%s" % (ascope, n)) is not None:
                add("%s.%s" % (ascope, n), "-", "src")
                scope_only.add("%s.%s" % (ascope, n))
    for k in err["kv"]:
        add(_VIF + k, k, "name")
    got = err["kv"].get("got")
    if got and re.match(r"^[0-9a-fA-F]+$", got):
        want = int(got, 16)
        t = int(round(err["fs"] / clk.unit_fs)) - 1
        vsc = f.scope_by_name(_VIF[:-1])
        for s in scope_sigs(f, vsc, 0) if vsc is not None else []:
            if s.hdl.range_size() <= 1 or s.name in found:
                continue
            v = to_int(value_at(s, max(t, 0)))
            if v is not None and v == want:
                found[s.name] = (s.name[len(_VIF) :], "value")
    dmap = _dut_map(f, a)
    rows = []
    for path, (vif, via) in found.items():
        dut, dvia = dmap.get(path), "kdb"
        if dut is None:
            dut, dvia = None, "name"
            if path in scope_only:
                dut = None
            elif path.startswith(_DUT + "."):
                dut = path
            elif vif != "-":
                dut = _DUT + "." + vif
            if dut is None or resolve_sig(f, dut) is None:
                dut, dvia = "-", "-"
        rows.append((vif, path, dut, via, dvia))
    return rows


def cmd_errors(f, clk, a):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    log = os.path.join(base, a.log)
    if not os.path.isfile(log):
        raise SystemExit("no such log: %s" % log)
    unparsed = []
    with open(log, errors="replace") as fh:
        errs = parse_log(fh.readlines(), clk, unparsed)
    w = sys.stdout.write
    if clk is None:
        sys.stderr.write("note: no FSDB, log times assumed in ps\n")
    if unparsed:
        sys.stderr.write(
            "errors: %d UVM_ERROR/FATAL lines not parsed (first: %s)\n"
            % (len(unparsed), unparsed[0].strip())
        )

    unit = clk.unit if clk is not None else "ps"

    def show(t):
        return clk.show(t) if clk is not None else t

    w("#\ttime_%s\tsev\tid\tcomponent\tchecker\tfields\tmessage\n" % unit)
    for n, e in enumerate(errs[: a.first], 1):
        chk = "%s:%d" % (e["file"], e["line"]) if e["file"] else "-"
        w(
            "%d\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n"
            % (
                n,
                show(e["time"]),
                e["sev"],
                e["id"],
                e["comp"],
                chk,
                e["fields"],
                e["msg"],
            )
        )
    w("\n")
    w("id\tcount\tfirst_%s\tlast_%s\n" % (unit, unit))
    ids = collections.OrderedDict()
    for e in errs:
        ids.setdefault(e["id"], []).append(e["time"])
    for k, ts in ids.items():
        w("%s\t%d\t%s\t%s\n" % (k, len(ts), show(min(ts)), show(max(ts))))
    w("\n")
    w("vif_signal\tfsdb_path\tdut_signal\tvia\tdut_via\n")
    if f is not None and errs:
        for r in _map_signals(f, clk, a, errs[0], os.path.dirname(log)):
            w("\t".join(r) + "\n")


# ---------------------------------------------------------------- rc

EXIT_RC_UNRESOLVED = 5
EXIT_RC_NOCHECK = 4
RC_MAX_SIGNALS = 40
RC_TIMEOUT = 120  # S3: load+save ~3.7 s, so max(2 x 3.7, 120)
RC_RED = "ID_RED5"
RC_YELLOW = "ID_YELLOW5"
PLAIN_COLORS = dict(
    (c, "ID_%s5" % c.upper())
    for c in ("red", "orange", "yellow", "green", "cyan", "blue", "purple", "gray")
)
# a literal id must name a color Verdi has: an unknown one (ID_PINK5) hides the row's name
_COLOR_ID = re.compile(
    r"^ID_(%s)[0-9]*$" % "|".join(c.upper() for c in tuple(PLAIN_COLORS) + ("white",))
)
# --note layout (docs/rc-comment-spike.md): Verdi draws comment text ~15px per
# char, 24px per line; layout assumes a 1000px waveform area (docked nWave).
NOTE_COLOR = "ID_ORANGE5"
NOTE_WAVE_PX = 1000
NOTE_CHAR_PX = 15
NOTE_LINE_PX = 24
NOTE_MIN_CHARS = 12
NOTE_ROWS_WARN = 4
NOTE_VIEW_H_MAX = 1000
Note = collections.namedtuple("Note", "idx t0 t1 anchor text")
_NOTE_WHERE = re.compile(r"^(?P<t0>[^@-]+)(?:-(?P<t1>[^@]+))?(?:@(?P<anchor>.+))?$")
RC_HEAD = """Magic 271485
Revision Verdi_S-2021.09-SP2-9

; Window Layout <x> <y> <width> <height> <signalwidth> <valuewidth>
viewPort 0 29 1920 %(vh)d 496 34

; File list:
; openDirFile [-d delimiter] [-s time_offset] [-rf auto_bus_rule_file] path_name file_name
openDirFile -d / "" "%(fsdb)s"

; file time scale:
; fileTimeScale ### s|ms|us|ns|ps

; signal spacing:
signalSpacing 5

; windowTimeUnit is used for zoom, cursor & marker
; waveform viewport range
zoom %(z0).6f %(z1).6f
cursor %(cur).6f
marker 0.000000

; user define markers
; userMarker time_pos marker_name color linestyle
"""
RC_MID = """
; visible top row signal index
top 0
; marker line index
markerPos 1

; event list
; addEvent event_name event_expression
; curEvent event_name



COMPLEX_EVENT_BEGIN


COMPLEX_EVENT_END



; toolbar current search type
; curSTATUS search_type
curSTATUS ByChange


"""
RC_TAIL = """
; getSignalForm Scope Hierarchy Status
; active file of getSignalForm
"""


def _rc_entry(f, name):
    """FSDB name -> (rc path, is_bus). Bus names carry their [msb:lsb]."""
    hdl = f.sig_by_name(name)
    if hdl is None:
        m = _SEL.match(name)
        if m and f.sig_by_name(m.group(1)) is not None:
            name, hdl = m.group(1), f.sig_by_name(m.group(1))
    rng, bus = "", False
    if hdl is not None and hdl.range_size() > 1 and not hdl.has_member():
        m = _SEL.match(name)
        if not (m and m.group(3) is not None):  # 'rd_ptr[1:0]' already carries it
            rng = "[%d:%d]" % (hdl.left_range(), hdl.right_range())
        bus = True
    return "/" + name.replace(".", "/") + rng, bus


def _read_timeline(path, clk):
    """Timeline TSV -> row dicts, columns read by header name; "produced" in
    ticks. produced_<unit> (fs..s) is converted; a bare "produced" column (TSVs
    written before times carried a unit) already holds ticks."""
    with open(path) as fh:
        lines = fh.read().split("\n")
    hdr = None
    rows = []
    for ln in lines:
        c = ln.split("\t")
        if hdr is None:
            if "stage" in c and "signal" in c:
                hdr = c
            continue
        if len(c) < len(hdr) or not c[0].strip().lstrip("-").isdigit():
            continue
        r = dict(zip(hdr, c))
        r["stage"] = int(r["stage"])
        pcol = next((h for h in hdr if h == "produced" or (h.startswith("produced_") and h[9:] in _UNIT_FS)), None)
        try:
            v = float(r[pcol])
            if pcol == "produced":
                r["produced"] = int(round(v))
            else:
                r["produced"] = int(round(v * _UNIT_FS[pcol[9:]] / clk.unit_fs))
        except (KeyError, TypeError, ValueError):
            r["produced"] = None
        rows.append(r)
    if hdr is None:
        raise SystemExit("not a timeline TSV: %s" % path)
    return rows


def _clock_period(f, clk_sig):
    """Ticks between two rising edges of the clock (first ones in the dump)."""
    b0, e0 = f.min_time(), f.max_time()
    span = 1000
    while True:
        edges = rising_edges(clk_sig, b0, min(e0, b0 + span))
        if len(edges) >= 2:
            return edges[1] - edges[0]
        if b0 + span >= e0:
            return 1
        span *= 10


def clean_note_text(text, idx):
    """--note text -> what Verdi can show: ASCII only, no double quotes, one line."""
    s = text.replace('"', "'")
    s = re.sub(r"[\t\r\n\v\f]", " ", s).strip()
    if any(ord(c) > 126 for c in s):
        sys.stderr.write(
            "rc: note %d has non-ASCII text, Verdi cannot show it; replaced with ?\n" % idx
        )
        s = "".join(c if ord(c) <= 126 else "?" for c in s)
    s = "".join(c for c in s if ord(c) >= 32)
    return s


def parse_notes(pairs, f, clk):
    """[[WHERE, TEXT], ...] from --note -> [Note]. WHERE = T or T1-T2, then
    an optional @ANCHOR (signal or group-name prefix)."""
    notes = []
    for i, (where, text) in enumerate(pairs or [], 1):
        m = _NOTE_WHERE.match(where.strip())
        if not m:
            raise SystemExit("rc: note %d: bad WHERE %r (use T, T1-T2, optionally @SIGNAL or @GROUP)" % (i, where))
        t0 = parse_time(m.group("t0"), clk)
        t1 = parse_time(m.group("t1"), clk) if m.group("t1") else None
        for t in (t0, t1):
            if t is not None and not (f.min_time() <= t <= f.max_time()):
                raise SystemExit(
                    "rc: note %d: time %s outside the FSDB (%s..%s)"
                    % (i, clk.text_at(t), clk.text_at(f.min_time()), clk.text_at(f.max_time()))
                )
        if t1 is not None and t1 <= t0:
            raise SystemExit("rc: note %d: range end must be after its start" % i)
        s = clean_note_text(text, i)
        if not s:
            raise SystemExit("rc: note %d: empty text" % i)
        anchor = m.group("anchor").strip() if m.group("anchor") else None
        notes.append(Note(i, t0, t1, anchor, s))
    return notes


def parse_colors(specs, groups):
    """--color COLOR=s1,s2 list -> {rc signal name: Verdi color id}; the last
    one wins. Exit 1 on a bad COLOR, 2 on a signal the rc does not show."""
    have = [s for g in groups for s in g[1]]
    colors = {}
    for spec in specs or []:
        if "=" not in spec:
            raise SystemExit("bad --color %r (use COLOR=sig1,sig2)" % spec)
        c, sl = spec.split("=", 1)
        c = c.strip()
        cid = PLAIN_COLORS.get(c.lower()) or (c if _COLOR_ID.match(c) else None)
        if cid is None:
            raise SystemExit(
                "bad --color COLOR %r (use %s or ID_...)" % (c, "|".join(PLAIN_COLORS))
            )
        for s in (x.strip() for x in sl.split(",")):
            if not s:
                continue
            if s not in have:
                leaf = re.sub(r"\[[^\]]*\]$", "", s).rsplit(".", 1)[-1]
                near = [h for h in collections.OrderedDict.fromkeys(have)
                        if re.sub(r"\[[^\]]*\]$", "", h).rsplit(".", 1)[-1] == leaf][:5]
                sys.stderr.write(
                    "rc: --color: %s is not in the rc; add it to a --group (e.g. EVIDENCE) to color it\n" % s
                )
                if near:
                    sys.stderr.write("rc signals named %s: %s\n" % (leaf, " ".join(near)))
                raise SystemExit(EXIT_NOT_FOUND)
            colors[s] = cid
    return colors


def resolve_note_anchor(f, note, groups):
    """Where a note goes: ("story", None), ("signal", rc signal name: its
    first occurrence), ("group", group name: its end; a prefix that ends at a
    space), ("added", FSDB signal the rc lacks: added to BUG STORY)."""
    a = note.anchor
    if a is None or a == "BUG STORY":
        return ("story", None)
    for g in groups:
        for s in g[1]:
            m = _SEL.match(s)
            if s == a or (m and m.group(1) == a):
                return ("signal", s)
    for g in groups:
        if g[0] == a or g[0].startswith(a + " "):
            return ("group", g[0])
    if resolve_sig(f, a) is not None:
        return ("added", a)
    sys.stderr.write(
        "rc: note %d: no signal or group '%s'; groups: %s\n"
        % (note.idx, a, " | ".join(g[0] for g in groups))
    )
    die_not_found(f, a)


def _note_legend(kind, key):
    if kind == "story":
        return "story"
    if kind == "group":
        return "note"
    return "^ " + key.rsplit(".", 1)[-1]


def _wrap_lines(text, chars):
    """Lines Verdi needs for text wrapped at word boundaries, chars per line."""
    chars = max(1, chars)
    lines, cur = 1, 0
    for w in text.split(" "):
        while len(w) > chars:  # a word longer than a line breaks anywhere
            if cur:
                lines, cur = lines + 1, 0
            w = w[chars:]
            lines += 1
        need = len(w) + (1 if cur else 0)
        if cur + need > chars:
            lines, cur = lines + 1, len(w)
        else:
            cur += need
    return lines


def _note_box(kind, l, r, a, txt, chars):
    h = NOTE_LINE_PX * _wrap_lines(txt, chars) + 12
    return dict(t=kind, l=int(l), r=int(r), a=None if a is None else int(a), h=h, dy=h + 5, txt=txt)


def _point_box(a, txt, px, z1):
    """ATTACHED box pointing at tick a: right of it, or left when it would
    run past the right edge of the first view."""
    chars = min(len(txt), 30)
    w = (chars * NOTE_CHAR_PX + 10) / px
    g = 20 / px
    l, r = a + g, a + g + w
    if r > z1:
        r, l = a - g, a - g - w
    return _note_box("ATTACHED", l, r, a, txt, chars)


def layout_notes(notes, anchors, z0, z1):
    """{(kind, key): [row, ...]}, row = [box, ...], box = dict(t, l, r, a, h,
    dy, txt). Sized for the first view (zoom z0..z1 over NOTE_WAVE_PX pixels);
    boxes that overlap in time go to the next row of the same anchor."""
    px = NOTE_WAVE_PX / float(max(1, z1 - z0))
    pad = 5 / px
    rows = collections.OrderedDict()
    for n, an in zip(notes, anchors):
        if n.t1 is None:
            boxes = [_point_box(n.t0, n.text, px, z1)]
        else:
            chars = int(((n.t1 - n.t0) * px - 10) // NOTE_CHAR_PX)
            if chars >= NOTE_MIN_CHARS:
                boxes = [_note_box("SQUARE", n.t0, n.t1, None, n.text, chars)]
            else:  # too narrow for text: mark the range, put the text beside it
                tag = "[%d]" % n.idx
                boxes = [
                    _note_box("PERIOD", n.t0, n.t1, None, tag, len(tag)),
                    _point_box((n.t0 + n.t1) // 2, "%s %s" % (tag, n.text), px, z1),
                ]
        lst = rows.setdefault(an, [])
        for b in boxes:
            x0 = min(b["l"], b["a"] if b["a"] is not None else b["l"]) - pad
            x1 = max(b["r"], b["a"] if b["a"] is not None else b["r"]) + pad
            for row in lst:
                if all(x1 <= o["_x0"] or o["_x1"] <= x0 for o in row):
                    break
            else:
                row = []
                lst.append(row)
            b["_x0"], b["_x1"] = x0, x1
            row.append(b)
    return rows


def note_rows_text(legend, rows):
    """CMT_NODE blocks for one anchor (format as Verdi re-saves it)."""
    out = []
    for row in rows:
        rh = max(b["h"] for b in row) + 20
        out.append('CMT_NODE_BEGIN\n-legendcmt  "%s"  -color %s -h %d\n' % (legend, NOTE_COLOR, rh))
        for b in row:
            att = (" -a %d -ady %d" % (b["a"], rh // 2)) if b["t"] == "ATTACHED" else ""
            out.append(
                'CMT_BOX  -txt  "%s"  -t %s  -l %d -r %d -dy %d -h %d%s -lock on\n'
                % (b["txt"], b["t"], b["l"], b["r"], b["dy"], b["h"], att)
            )
        out.append("CMT_NODE_END\n")
    return "".join(out)


def gen_rc(f, clk, a, base):
    """Build the rc text for the parsed args (see cmd_rc)."""
    notes = parse_notes(getattr(a, "note", None), f, clk)
    clk_sig = open_sig(f, a.clk)
    period = _clock_period(f, clk_sig)
    markers = []  # (ticks, label)
    for m in a.marker or []:
        if ":" not in m:
            raise SystemExit("bad --marker %r (use <time>:<label>)" % m)
        t, label = m.split(":", 1)
        markers.append((parse_time(t, clk), label.strip().replace(" ", "_")))
    prio = {"first_error": 0, "divergence": 1}
    markers = sorted(markers, key=lambda x: prio.get(x[1], 2))
    if len(markers) > 3:
        sys.stderr.write(
            "rc: %d markers given, kept 3; dropped: %s\n"
            % (len(markers), " ".join("%s@%s" % (lab, clk.text_at(t)) for t, lab in markers[3:]))
        )
        markers = markers[:3]
    mt = dict((lab, t) for t, lab in reversed(markers))

    groups = []  # [name, [signal names], red?, mandatory?]
    # A signal may appear in several groups (a group never loses a signal it
    # owns); only repeats inside one group are removed.

    def add_group(name, sigs, red=False, essential=True, opt=()):
        """opt: signals listed after `sigs` that are second-tier trimmable."""
        out = []
        for s in list(sigs) + list(opt):
            if s not in out:
                out.append(s)
        if not out:
            return
        n, k = name, 2
        while any(g[0] == n for g in groups):
            n, k = "%s #%d" % (name, k), k + 1
        groups.append([n, out, red, essential, set(opt) - set(sigs)])

    def inputs_of(r):
        res = []
        for item in r.get("inputs@produce", "-").split(","):
            nm = item.split("=")[0].strip()
            if nm and nm != "-":
                res.append(nm)
        return res

    add_group("CLK_RST", [a.clk] + ([a.rst] if a.rst else []))

    if a.log:
        log = os.path.join(base, a.log)
        if not os.path.isfile(log):
            raise SystemExit("no such log: %s" % log)
        with open(log, errors="replace") as fh:
            errs = parse_log(fh.readlines(), clk)
        if errs:
            e = errs[0]
            rows = _map_signals(f, clk, a, e, os.path.dirname(log))
            sigs = []
            for r in rows:
                sigs += [r[1]] + ([r[2]] if r[2] != "-" else [])
            add_group("ERROR %s @%s" % (e["id"], clk.text_at(e["time"])), sigs, essential=False)

    tls = []
    for tl in a.timeline or []:
        p = os.path.join(base, tl)
        if not os.path.isfile(p):
            raise SystemExit("no such timeline: %s" % p)
        tls.append(_read_timeline(p, clk))
    allrows = [r for rows in tls for r in rows]

    div_stage, div_rows = None, []
    if "divergence" in mt:
        hit = [r for r in allrows if r["produced"] == mt["divergence"]]
        if hit:
            div_stage = max(r["stage"] for r in hit)
            div_rows = [r for r in allrows if r["stage"] == div_stage]
        else:
            sys.stderr.write(
                "rc: divergence marker @%s matches no timeline row's produced "
                "time; DIVERGENCE and ROOT CAUSE groups omitted\n" % clk.text_at(mt["divergence"])
            )
            seen, cand = set(), []
            for r in sorted((r for r in allrows if r["produced"] is not None), key=lambda r: -r["produced"]):
                if r["signal"] not in seen:
                    seen.add(r["signal"])
                    cand.append("%s@%s" % (r["signal"], clk.text_at(r["produced"])))
            if cand:
                sys.stderr.write("rc:   rows produced: %s%s\n" % (" ".join(cand[:8]), " ..." if len(cand) > 8 else ""))
            sys.stderr.write(
                "rc:   set the marker to the divergence signal's produced time above (a value held wrong "
                "keeps its earlier time); if its row is missing or produced too early, tee a timeline "
                "of it, rerun drivers/value on it, then rc\n"
            )

    for rows in tls:
        for st in sorted(set(r["stage"] for r in rows), reverse=True):
            sr = [r["signal"] for r in rows if r["stage"] == st]
            scopes = []
            for s in sr:
                sc = s.rsplit(".", 1)[0] if "." in s else s
                if sc not in scopes:
                    scopes.append(sc)
            ins = [i for r in rows if r["stage"] == st for i in inputs_of(r)]
            add_group("STAGE %d %s" % (st, ",".join(scopes)), sr, opt=ins)

    if div_rows:
        sigs = []
        for r in div_rows:
            sigs.append(r["signal"])
            sigs += inputs_of(r)
        add_group(">> DIVERGENCE stage %d" % div_stage, sigs, red=True)
        title = None
        try:
            load_kdb(a, quiet=True)
            for r in div_rows:
                if r["produced"] != mt["divergence"]:
                    continue
                data = [d for d in _drv_info(r["signal"])[5] if ":" in d[1]]
                if not data:
                    continue
                with_reads = [d for d in data if d[3]]
                if len(with_reads) == 1:
                    fn, ln = with_reads[0][1].rsplit(":", 1)
                    title = "ROOT CAUSE %s:%s" % (os.path.basename(fn), ln)
                else:  # several assignments: the bug may be any of them
                    title = "ROOT CAUSE %s (%d stmts: %s)" % (
                        r["signal"],
                        len(data),
                        _locs(data, base=True),
                    )
                break
        except SystemExit:
            title = None
            sys.stderr.write("rc: no KDB, ROOT CAUSE group skipped\n")
        if title:
            add_group(title, sigs)

    extra = []
    for g in a.group or []:
        if "=" not in g:
            raise SystemExit("bad --group %r (use NAME=sig1,sig2)" % g)
        nm, sl = g.split("=", 1)
        extra.append((nm, [s.strip() for s in sl.split(",") if s.strip()]))
    extra.sort(key=lambda x: 0 if x[0].startswith("ROOT CAUSE") else 1)
    for nm, sl in extra:
        add_group(nm, sl)

    # Cap at RC_MAX_SIGNALS unique signals. Mandatory: everything except the
    # ERROR group (tier 1, trimmed first) and stage inputs that no mandatory
    # group lists (tier 2, trimmed next); both are cut from the end.
    dropped = []
    mand = set()
    for g in groups:
        if g[3]:
            mand.update(s for s in g[1] if s not in g[4])
    tier2 = [s for g in groups if g[3] for s in g[1] if s in g[4] and s not in mand]
    tier1 = [s for g in groups if not g[3] for s in g[1] if s not in mand]
    trim = list(collections.OrderedDict.fromkeys(tier2 + tier1))
    total = len(mand) + len(trim)
    if total > RC_MAX_SIGNALS:
        dropped = trim[max(0, RC_MAX_SIGNALS - len(mand)) :]
        for g in groups:
            g[1] = [x for x in g[1] if x not in dropped]
        groups = [g for g in groups if g[1]]
        if dropped:
            sys.stderr.write(
                "rc: %d signals > %d, dropped %d: %s\n"
                % (total, RC_MAX_SIGNALS, len(dropped), " ".join(dropped))
            )
        if len(mand) > RC_MAX_SIGNALS:
            sys.stderr.write(
                "rc: %d mandatory signals exceed %d, kept all\n"
                % (len(mand), RC_MAX_SIGNALS)
            )

    anchors = [resolve_note_anchor(f, n, groups) for n in notes]
    if notes:
        added = []
        for kind, key in anchors:
            if kind == "added" and key not in added:
                added.append(key)
        groups.insert(0, ["BUG STORY", added, False, True, set()])
    colors = parse_colors(getattr(a, "color", None), groups)

    # zoom / cursor
    prod = [r["produced"] for r in allrows if r["produced"] is not None]
    prod += [t for n in notes for t in (n.t0, n.t1) if t is not None]
    lo = min(prod) if prod else f.min_time()
    hi = max([t for t, _ in markers] + prod) if (markers or prod) else f.max_time()
    z0, z1 = max(f.min_time(), lo - 5 * period), hi + 5 * period
    cur = mt.get("first_error", 0)

    fsdb = os.path.abspath(os.path.join(base, a.fsdb))
    nrows = layout_notes(notes, anchors, z0, z1) if notes else {}
    nrow_total = sum(len(v) for v in nrows.values())
    if nrow_total > NOTE_ROWS_WARN:
        sys.stderr.write("rc: %d note rows; the first view may not show the signals\n" % nrow_total)
    # docked height = BUG STORY (story rows, added signals and their rows) on top of the default
    story_rows = list(nrows.get(("story", None), []))
    for s in (groups[0][1] if notes else []):
        story_rows += nrows.get(("added", s), [])
    vh = 489 + 25 * (len(groups[0][1]) if notes else 0)
    vh += sum(max(b["h"] for b in row) + 20 for row in story_rows)
    vh = min(NOTE_VIEW_H_MAX, vh)
    out = [RC_HEAD % {"fsdb": fsdb, "z0": z0, "z1": z1, "cur": cur, "vh": vh}]
    cols = {"divergence": RC_RED}
    for t, lab in markers:
        out.append(
            "userMarker %d %s %s long_dashed\n" % (t, lab, cols.get(lab, RC_YELLOW))
        )
    out.append(RC_MID)
    done = set()

    def emit_notes(key):
        if key in nrows and key not in done:
            done.add(key)
            out.append(note_rows_text(_note_legend(*key), nrows[key]))

    first = True
    for gi, (name, sigs, red, _, _) in enumerate(groups):
        out.append('addGroup "%s"\n' % name)
        if first:
            out.append('activeDirFile "" "%s"\n' % fsdb)
            first = False
        story = bool(notes) and gi == 0
        if story:
            emit_notes(("story", None))
        for s in sigs:
            path, bus = _rc_entry(f, s)
            cid = colors.get(s) or (RC_RED if red else None)
            opt = ("-c %s -ls solid -lw 1 " % cid) if cid else ""
            out.append(
                "addSignal %s-h 25 %s%s\n"
                % (opt, "-UNSIGNED -HEX " if bus else "", path)
            )
            emit_notes(("added", s) if story else ("signal", s))
        if not story:
            emit_notes(("group", name))
    if dropped:
        out.append(
            "; dropped (more than %d signals): %s\n"
            % (RC_MAX_SIGNALS, " ".join(dropped))
        )
    out.append(RC_TAIL)
    return "".join(out)


_CMT_TXT = re.compile(r'^CMT_BOX\s+-txt\s+"([^"]*)"\s+-t\s+(\S+)')


def parse_rc(text):
    """rc text -> (signal paths without bus ranges, [(time, marker name)],
    [(note text, box type)]; a CMT_BOX without quoted text gives (None, None))."""
    sigs, marks, notes, scope = [], [], [], ""
    for ln in text.splitlines():
        t = ln.split()
        if not t:
            continue
        if t[0] == "CMT_BOX":
            m = _CMT_TXT.match(ln)
            notes.append((m.group(1), m.group(2)) if m else (None, None))
            continue
        if t[0] == "addSignal" and len(t) >= 2:
            name = re.sub(r"\[\d+:\d+\]$", "", t[-1])
            if "-holdScope" in t[1:-1]:
                name = scope + "/" + name
            scope = name.rsplit("/", 1)[0]
            sigs.append(name)
        elif t[0] == "userMarker" and len(t) >= 3:
            try:
                marks.append((int(float(t[1])), t[2]))
            except ValueError:
                pass
    return sigs, marks, notes


def _pick_display():
    start = os.getpid() % 80
    for k in range(80):
        n = 120 + (start + k) % 80
        if not os.path.exists("/tmp/.X%d-lock" % n) and not os.path.exists(
            "/tmp/.X11-unix/X%d" % n
        ):
            yield n


_PRCTL = []


def _die_with_parent():
    """preexec_fn: PR_SET_PDEATHSIG(SIGKILL), so a child never outlives
    fsdbq even when fsdbq itself is SIGKILLed."""
    if _PRCTL:
        _PRCTL[0](1, 9)  # PR_SET_PDEATHSIG = 1, SIGKILL = 9


_STOP = []  # TERM/HUP/INT seen while rc --check ran: --serve exits after the command


def _exit_on_signal(signum, frame):
    _STOP.append(signum)
    raise SystemExit(128 + signum)  # unwinds through run_verdi's finally


def _note_signal(signum, frame):
    _STOP.append(signum)  # during cleanup: remember it, do not interrupt


# Cancelling a --serve command: SIGUSR1 raises _Cancelled at the next bytecode,
# except inside `with _NoCancel()`, where it waits for the block to end, so an
# FSDB handle is never left half-registered and run_verdi's cleanup is never
# cut short.
_CANCEL = {"armed": False, "hold": 0, "pending": False}


class _Cancelled(BaseException):
    """The client hung up mid-command (SIGUSR1 from the watcher thread)."""


def _cancel(signum, frame):
    if not _CANCEL["armed"]:
        return
    if _CANCEL["hold"]:
        _CANCEL["pending"] = True
        return
    _CANCEL["armed"] = False
    raise _Cancelled()


class _NoCancel(object):
    def __enter__(self):
        _CANCEL["hold"] += 1

    def __exit__(self, typ, val, tb):
        _CANCEL["hold"] -= 1
        if (
            not _CANCEL["hold"]
            and _CANCEL["pending"]
            and _CANCEL["armed"]
            and typ is None
        ):
            _CANCEL["pending"] = False
            _CANCEL["armed"] = False
            raise _Cancelled()


def run_verdi(fsdb, rc):
    """Load fsdb+rc in headless Verdi, return the re-saved rc text or None
    when Verdi could not be run (caller exits 4). Xvfb and Verdi run in their
    own process groups; SIGTERM/SIGHUP/SIGINT to fsdbq and fsdbq's own death
    both take them down (no orphaned Xvfb, no Verdi holding a licence)."""
    import shutil
    import signal
    import subprocess
    import tempfile
    import time

    if not _PRCTL:
        try:
            import ctypes

            _PRCTL.append(ctypes.CDLL("libc.so.6", use_errno=True).prctl)
        except (OSError, AttributeError):
            pass
    here = os.path.dirname(os.path.abspath(__file__))
    tcl = os.path.join(here, "rc_check.tcl")
    if not os.path.isfile(tcl):
        sys.stderr.write("rc check unavailable: %s missing (reinstall fsdbq)\n" % tcl)
        return None
    vhome = os.environ.get("VERDI_HOME") or os.environ.get("NOVAS_HOME") or ""
    verdi = os.path.join(vhome, "bin", "verdi")
    if not os.path.isfile(verdi):
        verdi = shutil.which("verdi")
    if not verdi or not shutil.which("Xvfb"):
        sys.stderr.write("rc check unavailable: verdi or Xvfb not found\n")
        return None
    sigs = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
    old = dict((sg, signal.signal(sg, _exit_on_signal)) for sg in sigs)
    work = tempfile.mkdtemp(prefix="fsdbq_rc.")
    export = os.path.join(work, "out.rc")
    procs, locks = [], []
    res = None
    try:
        disp = None
        for n in _pick_display():
            xv = subprocess.Popen(
                ["Xvfb", ":%d" % n, "-screen", "0", "1920x1200x24", "-nolisten", "tcp"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                preexec_fn=_die_with_parent,
            )
            procs.append(xv)
            for _ in range(100):
                if xv.poll() is not None or os.path.exists("/tmp/.X11-unix/X%d" % n):
                    break
                time.sleep(0.1)
            if xv.poll() is None and os.path.exists("/tmp/.X11-unix/X%d" % n):
                disp = n
                # only the display whose Xvfb we started is ours to clean up
                locks.append("/tmp/.X%d-lock" % n)
                break
        if disp is None:
            sys.stderr.write("rc check unavailable: Xvfb did not start\n")
            return None
        env = dict(os.environ)
        lic = os.environ.get("FSDBQ_VERDI_LICENSE") or os.environ.get(
            "SNPSLMD_LICENSE_FILE", ""
        )
        if lic:
            env["SNPSLMD_LICENSE_FILE"] = lic
            env["LM_LICENSE_FILE"] = lic
        env["DISPLAY"] = ":%d" % disp
        env["FSDBQ_RC_OUT"] = export
        env.pop("PYTHONPATH", None)
        vlog = open(os.path.join(work, "verdi.out"), "w")
        vp = subprocess.Popen(
            [verdi, "-ssf", fsdb, "-sswr", rc, "-play", tcl, "-nologo"],
            cwd=work,
            env=env,
            stdout=vlog,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            preexec_fn=_die_with_parent,
        )
        procs.append(vp)
        deadline = time.time() + RC_TIMEOUT
        while time.time() < deadline:
            if os.path.exists(export):
                txt = open(export).read()
                if "active file of getSignalForm" in txt:
                    res = txt
                    break
            if vp.poll() is not None and not os.path.exists(export):
                break
            time.sleep(0.2)
        if res is None:
            tail = ""
            try:
                tail = open(os.path.join(work, "verdi.out")).read()[-400:]
            except (IOError, OSError):
                pass
            sys.stderr.write(
                "rc check unavailable: Verdi produced no rc (%s)\n"
                % tail.strip().replace("\n", " | ")
            )
    finally:
        with _NoCancel():
            for sg in sigs:  # a second signal must not cut the cleanup short
                signal.signal(sg, _note_signal)
            # only groups whose leader is still running: a reaped pid may be reused
            live = [p for p in reversed(procs) if p.poll() is None]
            for p in live:
                try:
                    os.killpg(p.pid, signal.SIGTERM)
                except OSError:
                    pass
            if live:
                time.sleep(0.3)
            for p in live:
                # not polled since: a leader that died on SIGTERM is an unreaped
                # zombie, so its pgid is still ours and catches leftover members
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except OSError:
                    pass
                try:
                    p.wait()
                except OSError:
                    pass
            for lk in locks:
                for path in (
                    lk,
                    lk.replace("/tmp/.X", "/tmp/.X11-unix/X").replace("-lock", ""),
                ):
                    try:
                        os.remove(path)
                    except OSError:
                        pass
            shutil.rmtree(work, ignore_errors=True)
            for sg, h in old.items():
                signal.signal(sg, h)
    return res


def verify_rc(fsdb, rcfile, clk=None):
    """Section 4.3 check: load rcfile in Verdi, compare what it kept with what
    the file asked for. Prints three lines; exits 5 / 4 as documented."""
    with open(rcfile) as fh:
        want_s, want_m, want_n = parse_rc(fh.read())
    got = run_verdi(fsdb, rcfile)
    if got is None:
        raise SystemExit(EXIT_RC_NOCHECK)
    got_s, got_m, got_n = parse_rc(got)
    # notes: (text, box type) multiset; Verdi keeps a box of unknown type as
    # APERIOD, so the type is what shows a box it could not read
    pool = collections.Counter(n for n in got_n if n[0] is not None)
    missn = []
    for n in want_n:
        if n[0] is not None and pool[n] > 0:
            pool[n] -= 1
        else:
            missn.append(n)
    gs, gm = set(got_s), set(t for t, _ in got_m)
    ws = list(collections.OrderedDict.fromkeys(want_s))
    wm = list(collections.OrderedDict.fromkeys(want_m))
    miss = [s for s in ws if s not in gs]
    missm = [(t, n) for t, n in wm if t not in gm]
    w = sys.stdout.write
    w("resolved\t%d/%d\n" % (len(ws) - len(miss), len(ws)))
    w("markers\t%d/%d\n" % (len(wm) - len(missm), len(wm)))
    w("notes\t%d/%d\n" % (len(want_n) - len(missn), len(want_n)))
    bad = (
        [s.strip("/").replace("/", ".") for s in miss]
        + ["marker:%s@%s" % (n, clk.text_at(t) if clk is not None else t) for t, n in missm]
        + ['note:"%s"' % (n[0] or "")[:30] for n in missn]
    )
    w("unresolved\t%s\n" % (" ".join(bad) if bad else "(none)"))
    sys.stdout.flush()
    if bad:
        raise SystemExit(EXIT_RC_UNRESOLVED)


def cmd_rc(f, clk, a):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    fsdb = os.path.abspath(os.path.join(base, a.fsdb))
    if a.verify:
        verify_rc(fsdb, os.path.join(base, a.verify), clk)
        return
    if not a.timeline or not a.clk or not a.out:
        raise SystemExit("rc needs --timeline, --clk and -o (or --verify RCFILE)")
    text = gen_rc(f, clk, a, base)
    out = os.path.join(base, a.out)
    with open(out, "w") as fh:
        fh.write(text)
    sys.stderr.write("wrote %s\n" % out)
    if a.check:
        verify_rc(fsdb, out, clk)


def build_parser():
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("fsdb", help="FSDB file")
    common.add_argument(
        "--max",
        type=int,
        default=200,
        help="max data rows (0 = unlimited, default 200)",
    )
    common.add_argument(
        "--bin",
        dest="radix",
        action="store_const",
        const="bin",
        default="hex",
        help="binary values",
    )
    win = argparse.ArgumentParser(add_help=False)
    win.add_argument("-b", help="window begin (e.g. 100ns)")
    win.add_argument("-e", help="window end")

    p = argparse.ArgumentParser(
        prog="fsdbq",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = p.add_subparsers(dest="cmd")
    sp = sub.add_parser("info", parents=[common], help="time range, unit, tops")
    sp.set_defaults(fn=cmd_info)
    sp = sub.add_parser("scopes", parents=[common], help="scope hierarchy")
    sp.add_argument("scope", nargs="?")
    sp.add_argument("--depth", type=int)
    sp.set_defaults(fn=cmd_scopes)
    sp = sub.add_parser(
        "sigs", parents=[common], help="signals under a scope (recursive)"
    )
    sp.add_argument("scope")
    sp.add_argument("--grep", help="regex on full name")
    sp.add_argument("--depth", type=int)
    sp.set_defaults(fn=cmd_sigs)
    sp = sub.add_parser("value", parents=[common], help="values at one time: SIG... @t")
    sp.add_argument("items", nargs="+", metavar="SIG|@t")
    sp.set_defaults(fn=cmd_value)
    sp = sub.add_parser(
        "changes", parents=[common, win], help="transitions of one signal"
    )
    sp.add_argument("sig")
    sp.set_defaults(fn=cmd_changes)
    sp = sub.add_parser(
        "sample",
        parents=[common, win],
        help="per-rising-edge table (value just BEFORE the edge)",
    )
    sp.add_argument("--clk", required=True)
    sp.add_argument("--post", action="store_true", help="value just after the edge")
    sp.add_argument(
        "--when", help="keep edges where expr holds, e.g. 'a.valid && a.ready'"
    )
    sp.add_argument("sigs", nargs="+")
    sp.set_defaults(fn=cmd_sample)
    sp = sub.add_parser(
        "find", parents=[common, win], help="first (or --all) time SIG == V or has X"
    )
    sp.add_argument("sig")
    sp.add_argument("--eq", help="hex value, e.g. 5a")
    sp.add_argument("--x", action="store_true", help="value contains x/z")
    sp.add_argument("--all", action="store_true")
    sp.set_defaults(fn=cmd_find)
    sp = sub.add_parser(
        "xscan", parents=[common], help="signals holding x/z at @t, earliest first"
    )
    sp.add_argument("scope")
    sp.add_argument("at", metavar="@t")
    sp.add_argument("--depth", type=int)
    sp.set_defaults(fn=cmd_xscan)
    sp = sub.add_parser(
        "last-activity",
        parents=[common],
        help="last change time per signal, oldest first",
    )
    sp.add_argument("scope")
    sp.add_argument("--recursive", action="store_true")
    sp.set_defaults(fn=cmd_last_activity)
    sp = sub.add_parser(
        "hs", parents=[common, win], help="valid/ready handshake statistics"
    )
    sp.add_argument("--clk", required=True)
    sp.add_argument("--valid", required=True)
    sp.add_argument("--ready", required=True)
    sp.set_defaults(fn=cmd_hs)
    kdb = argparse.ArgumentParser(add_help=False)
    kdb.add_argument("--kdb", help="simv.daidir (default: next to the FSDB)")
    tbn = argparse.ArgumentParser(add_help=False)
    tbn.add_argument("--tb", default="tb_top", help="testbench top (default tb_top)")
    tbn.add_argument("--vif", help="virtual-interface instance (default <tb>.vif)")
    tbn.add_argument("--dut", help="DUT instance (default <tb>.dut)")
    sp = sub.add_parser(
        "drivers", parents=[common, kdb], help="statements driving SIG (file:line)"
    )
    sp.add_argument("sig")
    sp.set_defaults(fn=cmd_drivers)
    sp = sub.add_parser(
        "loads", parents=[common, kdb], help="statements reading SIG (file:line)"
    )
    sp.add_argument("sig")
    sp.set_defaults(fn=cmd_loads)
    sp = sub.add_parser(
        "fanin",
        parents=[common, win, kdb],
        help="SIG and its driver signals (one level): every change in -b/-e, time order",
    )
    sp.add_argument("sig")
    sp.set_defaults(fn=cmd_fanin)
    sp = sub.add_parser(
        "xtrace",
        parents=[common, kdb],
        help="follow X on SIG at @t back through drivers to its source",
    )
    sp.add_argument("sig")
    sp.add_argument("at", metavar="@t")
    sp.add_argument("--depth-limit", dest="depth_limit", type=int, default=20)
    sp.set_defaults(fn=cmd_xtrace)
    sp = sub.add_parser(
        "path",
        parents=[common, kdb],
        help="static data upstream of SIG (stages, ctrl) from the KDB",
    )
    sp.add_argument("sig")
    sp.add_argument("--to", help="report register stages to this upstream signal")
    sp.add_argument("--max-stages", dest="max_stages", type=int, default=8)
    sp.set_defaults(fn=cmd_path)
    sp = sub.add_parser(
        "timeline",
        parents=[common, kdb],
        help="one upstream chain of SIG at @t with produce times",
    )
    sp.add_argument("sig")
    sp.add_argument("at", metavar="@t")
    sp.add_argument("--clk", required=True)
    sp.add_argument("--follow", action="append", help="switch to this input where read")
    sp.add_argument("--stop", action="append", help="end the chain at this signal")
    sp.add_argument("--max-stages", dest="max_stages", type=int, default=8)
    sp.set_defaults(fn=cmd_timeline)
    sp = sub.add_parser(
        "rc",
        parents=[common, kdb, tbn],
        help="generate a Verdi signal.rc from timeline TSV(s); --check/--verify load it headless",
    )
    sp.add_argument("--timeline", action="append", help="timeline TSV (repeatable)")
    sp.add_argument("--clk", help="clock signal")
    sp.add_argument("--rst", help="reset signal")
    sp.add_argument("--log", help="run.log: add a group for the first error's signals")
    sp.add_argument(
        "--group",
        action="append",
        metavar="NAME=s1,s2",
        help="extra group, names written verbatim (repeatable)",
    )
    sp.add_argument(
        "--marker",
        action="append",
        metavar="T:LABEL",
        help="userMarker; labels first_error / divergence are special (max 3)",
    )
    sp.add_argument(
        "--note",
        nargs=2,
        action="append",
        metavar=("WHERE", "TEXT"),
        help="note: WHERE = T or T1-T2, optional @SIGNAL or @GROUP prefix; ASCII text (repeatable)",
    )
    sp.add_argument(
        "--color",
        action="append",
        metavar="COLOR=SIG,...",
        help="color these signals' rows (%s or ID_...; repeatable)" % "|".join(PLAIN_COLORS),
    )
    sp.add_argument("-o", dest="out", help="output rc file")
    sp.add_argument(
        "--check", action="store_true", help="load the generated rc in headless Verdi"
    )
    sp.add_argument(
        "--verify",
        metavar="RCFILE",
        help="only verify an existing rc (exit 5 unresolved, 4 not run)",
    )
    sp.set_defaults(fn=cmd_rc)
    sp = sub.add_parser(
        "errors",
        parents=[tbn],
        help="UVM/SVA errors of a run.log and the vif signals involved",
    )
    sp.add_argument("log", help="simulation run.log")
    sp.add_argument("--fsdb", help="FSDB (default: novas.fsdb next to the log)")
    sp.add_argument("--kdb", help="simv.daidir (default: next to the FSDB)")
    sp.add_argument(
        "--first", type=int, default=5, help="error rows to list (default 5)"
    )
    sp.set_defaults(fn=cmd_errors, log_tool=True)
    return p


class Session(object):
    """npisys and the FSDBs it has open. A plain fsdbq call uses one for a
    single command; --serve keeps one, so the NPI license, the open FSDBs and
    the loaded KDB (_KDB) carry over from one command to the next."""

    MAX_FSDB = 4

    def __init__(self):
        self.up = False
        self.fsdbs = collections.OrderedDict()  # path -> (stamp, handle)

    def start(self):
        if not self.up:
            self.up = bool(npisys.init([sys.argv[0]]))
        return self.up

    @staticmethod
    def _stamp(path):
        try:
            st = os.stat(path)
        except OSError:
            return None
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime, st.st_ctime)

    def fsdb(self, path):
        """waveform.open(path), reusing the open handle while the file is
        unchanged (a running simulation keeps growing it). Handles of FSDBs
        deleted or rewritten since are closed: they would pin the disk space."""
        with _NoCancel():
            for p, (stamp, f) in list(self.fsdbs.items()):
                if self._stamp(p) != stamp:
                    del self.fsdbs[p]
                    waveform.close(f)
            hit = self.fsdbs.pop(path, None)
            if hit is not None:
                self.fsdbs[path] = hit
                return hit[1]
            stamp = self._stamp(path)
            f = waveform.open(path)
            if f is not None:
                self.fsdbs[path] = (stamp, f)
                while len(self.fsdbs) > self.MAX_FSDB:
                    waveform.close(self.fsdbs.popitem(last=False)[1][1])
            return f

    def stop(self):
        for _, f in self.fsdbs.values():
            waveform.close(f)
        self.fsdbs.clear()
        _KDB.clear()
        if self.up:
            npisys.end()
            self.up = False


def main(argv, sess):
    p = build_parser()
    a = p.parse_args(argv)
    if not getattr(a, "fn", None):
        p.print_help()
        return 1
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    if getattr(a, "log_tool", False):
        # log tool: the FSDB is optional
        given = a.fsdb
        cand = a.fsdb or os.path.join(os.path.dirname(a.log), "novas.fsdb")
        a.fsdb = cand
        sess.start()
        f = None
        if os.path.isfile(os.path.join(base, cand)):
            f = sess.fsdb(os.path.join(base, cand))
            if f is None:
                sys.stderr.write(
                    "errors: cannot open FSDB %s; signal block left empty\n" % cand
                )
        elif given:
            sys.stderr.write(
                "errors: no such FSDB %s; signal block left empty\n" % given
            )
        try:
            a.fn(f, Clock(f.scale_unit()) if f is not None else None, a)
        finally:
            sys.stdout.flush()
        return 0
    path = os.path.join(base, a.fsdb)
    if not os.path.isfile(path):
        sys.stderr.write("no such FSDB: %s\n" % path)
        return 1
    sess.start()
    f = sess.fsdb(path)
    if f is None:
        sys.stderr.write("cannot open FSDB: %s\n" % path)
        return 1
    try:
        a.fn(f, Clock(f.scale_unit()), a)
    finally:
        sys.stdout.flush()
    return 0


def exit_code(ex):
    """SystemExit -> process exit code; a message goes to stderr as code 1."""
    if isinstance(ex.code, str):
        sys.stderr.write(ex.code + "\n")
        return 1
    return ex.code or 0


# ---------------------------------------------------------------- --serve


class _Shutdown(BaseException):
    """SIGTERM/SIGHUP to the server: finish nothing, release the license."""


def _shutdown(signum, frame):
    raise _Shutdown()


def _recv_request(conn):
    """One JSON line plus the client's stdout/stderr fds (SCM_RIGHTS)."""
    import array
    import json
    import socket

    data, fds = b"", []
    isz = array.array("i").itemsize
    while not data.endswith(b"\n"):
        msg, anc, _, _ = conn.recvmsg(65536, socket.CMSG_LEN(4 * isz))
        for lvl, typ, cd in anc:
            if lvl == socket.SOL_SOCKET and typ == socket.SCM_RIGHTS:
                fa = array.array("i")
                fa.frombytes(cd[: len(cd) - len(cd) % isz])
                fds.extend(fa)
        if not msg:
            break
        data += msg
    if not data.endswith(b"\n"):
        for fd in fds:
            os.close(fd)
        return None, []
    try:
        return json.loads(data.decode("utf-8")), fds
    except ValueError:
        return None, fds


def _send(conn, obj):
    import json

    try:
        conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))
    except OSError:
        pass


def _run_request(conn, sess, req, fds):
    """Run one command with the client's fds as stdout/stderr; the reply is
    its exit code. The watcher cancels the command if the client hangs up."""
    import select
    import signal
    import socket
    import threading
    import traceback

    for k in [k for k in os.environ if k.startswith("FSDBQ_")]:
        del os.environ[k]
    os.environ.update(req.get("env") or {})
    os.environ["FSDBQ_CWD"] = req["cwd"]
    out = os.fdopen(fds[0], "w")
    err = os.fdopen(fds[1], "w")
    keep = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err
    done = threading.Event()
    wake_r, wake_w = os.pipe()  # ends the watcher as soon as the command ends

    def watch():
        if conn in select.select([conn, wake_r], [], [])[0] and not done.is_set():
            try:
                gone = conn.recv(1, socket.MSG_PEEK) == b""
            except OSError:
                gone = True
            if gone and not done.is_set():
                os.kill(os.getpid(), signal.SIGUSR1)

    w = threading.Thread(target=watch)
    w.daemon = True
    rc = 1
    try:
        try:
            # armed before the watcher starts: a client already gone cancels at once
            _CANCEL.update(armed=True, hold=0, pending=False)
            w.start()
            rc = main(req["argv"], sess)
        finally:
            _CANCEL["armed"] = False
    except SystemExit as ex:
        rc = exit_code(ex)
    except _Cancelled:
        rc = 128 + signal.SIGTERM
    except Exception:
        traceback.print_exc()
        rc = 1
    finally:
        done.set()
        for fh in (out, err):
            try:
                fh.flush()
            except (IOError, OSError):
                pass
        sys.stdout, sys.stderr = keep
        for fh in (out, err):
            try:
                fh.close()
            except (IOError, OSError):
                pass
        os.write(wake_w, b"x")
        if w.ident is not None:
            w.join()
        os.close(wake_r)
        os.close(wake_w)
    return rc


def serve(sock_path, idle, stamp):
    """Answer fsdbq_client.py requests on the Unix socket sock_path, one at a
    time, until idle seconds pass without a run request, a stop request, a client of
    another fsdb_tool.py version (stamp), or SIGTERM/SIGHUP."""
    import fcntl
    import select
    import signal
    import socket
    import time

    sess = Session()
    if not sess.start():
        sys.stderr.write("npisys.init failed (license or VERDI_HOME?)\n")
        return 1
    signal.signal(signal.SIGUSR1, _cancel)
    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGHUP, _shutdown)
    # Binding and unlinking happen under this lock, and only a socket nobody
    # answers on is replaced: a server that started late (slow license) never
    # takes over a live one, and an exiting server never removes its successor.
    bind_lock = open(sock_path + ".bind", "a")
    fcntl.flock(bind_lock, fcntl.LOCK_EX)
    try:
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            probe.connect(sock_path)
            live = True
        except OSError:
            live = False
        finally:
            probe.close()
        if live:
            sys.stderr.write(
                "fsdbq server %d: another one is up on %s\n" % (os.getpid(), sock_path)
            )
            sess.stop()
            return 0
        try:
            os.unlink(sock_path)
        except OSError:
            pass
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(sock_path)
        os.chmod(sock_path, 0o600)
        srv.listen(16)
        mine = os.stat(sock_path).st_ino
    finally:
        fcntl.flock(bind_lock, fcntl.LOCK_UN)
    born = last = time.time()  # last: end of the last command; status/stop do not count
    sys.stderr.write("fsdbq server %d up on %s\n" % (os.getpid(), sock_path))
    sys.stderr.flush()
    try:
        while True:
            left = last + idle - time.time()
            if left <= 0 or not select.select([srv], [], [], left)[0]:
                break
            conn, _ = srv.accept()
            try:
                req, fds = _recv_request(conn)
                op = req and req.get("op")
                if op == "run" and req.get("stamp") != stamp:
                    _send(conn, {"restart": 1})
                    break
                if op == "run" and len(fds) >= 2:
                    _send(conn, {"ack": 1})
                    _send(conn, {"rc": _run_request(conn, sess, req, fds)})
                    fds = fds[2:]
                    last = time.time()
                elif op == "status":
                    now = time.time()
                    _send(
                        conn,
                        {
                            "pid": os.getpid(),
                            "up_s": int(now - born),
                            "idle_s": idle,
                            "quiet_s": int(now - last),
                            "fsdbs": list(sess.fsdbs),
                            "kdb": _KDB.get("dir"),
                        },
                    )
                elif op == "stop":
                    _send(conn, {"pid": os.getpid()})
                    break
                for fd in fds:
                    os.close(fd)
            finally:
                conn.close()
            if _STOP:  # TERM/HUP arrived while rc --check ran
                break
    except _Shutdown:
        pass
    finally:
        fcntl.flock(bind_lock, fcntl.LOCK_EX)
        srv.close()
        try:
            if os.stat(sock_path).st_ino == mine:
                os.unlink(sock_path)
        except OSError:
            pass
        fcntl.flock(bind_lock, fcntl.LOCK_UN)
        sess.stop()
        sys.stderr.write("fsdbq server %d down\n" % os.getpid())
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--serve"]:
        sp = argparse.ArgumentParser(prog="fsdb_tool.py --serve")
        sp.add_argument("sock")
        sp.add_argument("--idle", type=float, default=600)
        sp.add_argument("--stamp", default="")
        sa = sp.parse_args(sys.argv[2:])
        rc = serve(sa.sock, sa.idle, sa.stamp)
    else:
        sess = Session()
        try:
            rc = main(sys.argv[1:], sess)
        except SystemExit as ex:
            rc = exit_code(ex)
        finally:
            sys.stdout.flush()
            sess.stop()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(rc)
