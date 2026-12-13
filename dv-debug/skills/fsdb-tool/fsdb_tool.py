#!/usr/bin/env python3
"""fsdb_tool -- headless FSDB waveform queries over Verdi pynpi.

Runs under Verdi's bundled Python (3.6 in older releases, 3.11 in 2025.x);
always invoke through the `fsdbq` wrapper, which sets VERDI_HOME/PYTHONPATH
and a scratch cwd. `--serve SOCK` keeps one NPI session (license, open FSDBs,
loaded KDB) for many commands sent by fsdbq_client.py.

Output is TSV with a header row; lines starting with '#' are comments.
Every time carries its unit, exact, in the FSDB's own unit (the largest
holding a whole number of ticks: 1ps or 10ps -> ps, 1ns -> ns): 2094999ps.
Time arguments need a unit (only 0 may be bare): @2094999ps; @T (= --at T)
stands anywhere; terms add up (@2095000ps-1ps) and +Ncyc/-Ncyc move to the
Nth rising edge of --clk; with @T, a -b/-e starting with +/- is relative to
it. A time outside the dump exits 1; a window past it is clipped. Every value carries width
and radix: one bit 0/1/x/z, wider 16'h97d1 (--bin 4'b1101); a nibble
holding any x (or z) prints as x (or z). An empty cell is '-'; no rows
prints '(none)' or '(none in <b>..<e>)'. Exit codes: 0 ok (also when nothing matched), 1 the command is
written wrong (stderr says how to fix it; a try: line is the corrected
command), 2 a name is not in the FSDB, 3 KDB unavailable, 4 license, FSDB
file or tool failure. Hints that change how to read a result print on
stdout as '# note:' lines before the header.

SystemVerilog class object fields (my_sb@1.match_cnt, UVM paths) are read
by objq, which needs no license: `objs` and object field names exit 1
before the license is checked out, with the objq command to run.
"""

import argparse
import collections
import difflib
import os
import re
import sys
import traceback

import fsdbq_core as core
import slang_db
from fsdbq_core import (  # noqa: F401
    _UNIT_FS,
    EXIT_ENV,
    EXIT_NO_DEP,
    EXIT_NOT_FOUND,
    EXIT_USAGE,
    Clock,
    EVal,
    QError,
    When,
    emit,
    fmt_comp,
    fmt_fs,
    fmt_val,
    has_x,
    none_in,
    rel_loc,
    split_braces,
    to_int,
)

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

# cov, like lang, must be imported before npisys.init(): the --serve server also
# runs covq commands in its NPI session, so fsdbq and covq share one license.
try:
    from pynpi import cov  # noqa: E402
except ImportError:  # a Verdi without the coverage API: covq requests exit 3
    cov = None

BIN = waveform.VctFormat_e.BinStrVal
EXIT_NO_KDB = EXIT_NO_DEP


# ---------------------------------------------------------------- time/value


def member_names(hdl):
    """Field-name tree of a struct/array signal: [(label, subtree or None)]
    in member_list() order; label 'a' for a struct field, '[0]' for an
    array element."""
    base = hdl.full_name()
    out = []
    for m in hdl.member_list() or []:
        fn = m.full_name()
        label = fn[len(base):] if fn.startswith(base) else fn
        if label.startswith("."):
            label = label[1:]
        out.append((label, member_names(m) if m.has_member() else None))
    return out


# ---------------------------------------------------------------- signals


class Sig(object):
    """A dumped signal, optionally narrowed to a [msb:lsb] / [bit] slice."""

    def __init__(self, hdl, name, sl=None):
        self.hdl = hdl
        self.name = name  # name as the user should see it
        self.slice = sl  # (msb, lsb) or None
        self.fmt = BIN
        self._kind = None  # read(): plain / enum / comp, set on first read
        if hdl.is_string():
            self.fmt = waveform.VctFormat_e.StringVal
        elif hdl.is_real():
            self.fmt = waveform.VctFormat_e.RealVal

    def read(self, vct):
        """The value at vct's position, sliced. For an unsliced enum signal
        an EVal that also carries the literal name read there; for a struct
        or array one that carries the enum names and the field names."""
        raw = self.cut(str(vct.value(self.fmt)))
        if self._kind is None:
            self._kind = "plain"
            if self.slice is None and self.fmt == BIN:
                if self.hdl.has_member():
                    self._kind = "comp"
                    self._names = member_names(self.hdl)
                    self._has_enum = bool(self.hdl.has_enum())
                elif self.hdl.has_enum():
                    self._kind = "enum"
        if self._kind == "enum":
            return EVal(raw, vct.value(waveform.VctFormat_e.EnumStrVal) or None)
        if self._kind == "comp":
            ev = vct.value(waveform.VctFormat_e.EnumStrVal) if self._has_enum else None
            return EVal(raw, ev or None, self._names)
        return raw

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
    """Exit EXIT_NOT_FOUND with close names. In an FSDB with class objects, a
    name that starts at no RTL top scope may be an object field or a UVM
    path: a note says objq reads those."""
    tops = [s.full_name() for s in f.top_scope_list() or []]
    if "$object_root" in tops and name.split(".", 1)[0] not in [t for t in tops if not t.startswith("$")]:
        core.note("not an RTL name; class object fields (UVM paths included) are read by objq")
    if what == "signal":
        _design_note(f, name)
    pool = all_sig_names(f) if what == "signal" else [s.full_name() for s in iter_scopes(f, None, None)]
    near = difflib.get_close_matches(name, pool, n=5, cutoff=0.5)
    raise QError(EXIT_NOT_FOUND, "%s not found: %s" % (what, name), near=near)


def _design_note(f, name):
    """A name the FSDB lacks but slang's index has: not dumped, or a
    parameter (with its value). Quiet when there is no slang index."""
    a = _DESIGN.get("args")
    if a is None or os.environ.get("FSDBQ_ENGINE", "auto") == "kdb":
        return
    try:
        ix = _slang_design(_daidir(a), [s.full_name() for s in (f.top_scope_list() or [])]).ix
    except slang_db.SlangUnavailable:
        return
    n = _vec_base(name)
    if ix.param(n) is not None:
        core.note("%s is a parameter: %s" % (n, ix.param(n)))
    elif n in ix.names:
        core.note("%s is in the design but not in the FSDB (not dumped: preparing-dumps.md)" % n)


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
        return sig.read(vct)
    finally:
        vct.release()


def iter_changes(sig, b, e):
    """(b, value at b), then every change in (b, e]."""
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(b):
            return
        prev = sig.read(vct)
        yield b, prev
        while vct.goto_next():
            t = vct.time()
            if t > e:
                break
            v = sig.read(vct)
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


# ---------------------------------------------------------------- commands


def cmd_info(f, clk, a):
    b, e = f.min_time(), f.max_time()
    rows = [
        ["file", core.rel_path(f.name(), _cwd())],
        ["unit", clk.text],
        ["begin", clk.fmt(b)],
        ["end", clk.fmt(e)],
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


def sig_width(hdl):
    """Width shown by sigs: a struct's total bits (pynpi gives range_size()
    1 for a struct), an array's element count, else range_size()."""
    if hdl.composite_type() == waveform.SigCompositeType_e.Struct:
        return _bits(hdl)
    return hdl.range_size()


def _bits(hdl):
    """Total bits of a signal, summed over struct fields and array elements."""
    if hdl.composite_type() in (waveform.SigCompositeType_e.Struct, waveform.SigCompositeType_e.Array):
        return sum(_bits(m) for m in hdl.member_list() or [])
    return hdl.range_size()


def cmd_sigs(f, clk, a):
    root = open_scope(f, a.scope)
    if a.grep and a.re:
        raise QError(EXIT_USAGE, "give --grep TEXT or --re REGEX, not both", usage=True)
    try:
        pat = re.compile(a.re) if a.re else None
    except re.error as ex:
        raise QError(EXIT_USAGE, "bad --re: %s" % ex)

    def rows():
        for sc in iter_scopes(f, root, a.depth):
            for s in sc.sig_list() or []:
                n = s.full_name()
                if (a.grep is None or a.grep in n) and (pat is None or pat.search(n)):
                    yield [n, sig_width(s)]

    emit(["signal", "width"], rows(), a.max)


class NpiEdges(object):
    """Rising edges of the --clk signal, read through npi: the edges object
    that fsdbq_core.times/Rel take (edge(x, n) and rising(b, e))."""

    def __init__(self, clk_sig):
        self.sig = clk_sig

    def _val(self, vct):
        return self.sig.cut(str(vct.value(BIN)))

    # edge(x, n) for eval_tspec: the nth rising edge (0 -> 1, as in rising)
    # strictly after tick x for n > 0, the |n|th strictly before it for
    # n < 0; EdgeShort when the dump has fewer.
    def edge(self, x, n):
        vct = self.sig.hdl.create_vct()
        try:
            count = 0
            if n > 0:
                # x before the first change: start there (its value is no edge)
                if not vct.goto_time(x) and not vct.goto_first():
                    raise core.EdgeShort(0, x, n)
                prev = self._val(vct)
                while vct.goto_next():
                    v = self._val(vct)
                    if prev == "0" and v == "1" and vct.time() > x:
                        count += 1
                        if count == n:
                            return vct.time()
                    prev = v
                raise core.EdgeShort(count, x, n)
            if x <= 0 or not vct.goto_time(x - 1):
                raise core.EdgeShort(0, x, n)
            while True:
                t, v = vct.time(), self._val(vct)
                if not vct.goto_prev():
                    break
                if v == "1" and self._val(vct) == "0":
                    count += 1
                    if count == -n:
                        return t
            raise core.EdgeShort(count, x, n)
        finally:
            vct.release()

    def rising(self, b, e):
        """Times in [b, e] where the clock goes 0 -> 1 (x -> 1 is not an edge)."""
        vct = self.sig.hdl.create_vct()
        out = []
        try:
            if not vct.goto_time(max(b - 1, 0)):
                return out
            prev = self.sig.cut(str(vct.value(BIN)))
            while vct.goto_next():
                t = vct.time()
                if t > e:
                    break
                v = self.sig.cut(str(vct.value(BIN)))
                if t >= b and prev == "0" and v == "1":
                    out.append(t)
                prev = v
        finally:
            vct.release()
        return out


def _need_clk(f, a, names):
    """--clk, else the clock of the first name's register (or of the nearest
    register up to 3 levels upstream) from slang's index, noted; without one
    the usage error as before."""
    if getattr(a, "clk", None):
        return
    c = _infer_clk(f, a, names)
    if c is None:
        core.need_clk(a)
    a.clk = c


def _infer_clk(f, a, names):
    if os.environ.get("FSDBQ_ENGINE", "auto") == "kdb":
        return None
    try:
        d = load_design(a, f)
    except QError:
        return None
    if not isinstance(d, SlangDesign):
        return None
    ix, seen, frontier = d.ix, set(), [slang_db.base(n) for n in names]
    for _ in range(4):
        nxt = []
        for n in frontier:
            if n in seen:
                continue
            seen.add(n)
            c = ix.clock(n)
            if c:
                clk = _clock_source(ix, c[1])
                if resolve_sig(f, clk) is not None:
                    core.note("--clk %s (the clock of %s)" % (clk, n))
                    return clk
            for r in ix.drivers(n):
                if r[0] in ("data", "port"):
                    nxt += [slang_db.base(x) for x in r[3].split(",") if x]
        frontier = nxt
    return None


def _clock_source(ix, clk):
    """A clock port followed up to the net that feeds it (u_arb.clk ->
    tb_top.clk), so the note names the clock the testbench drives."""
    seen = set([clk])
    while True:
        rows = ix.drivers(clk)
        ports = [r for r in rows if r[0] == "port" and r[3]]
        if len(ports) != 1 or any(r[0] == "data" for r in rows):
            return clk
        nxt = slang_db.base(ports[0][3])
        if nxt in seen:
            return clk
        seen.add(nxt)
        clk = nxt


def _edges(f, a):
    """NpiEdges of the --clk signal when given (cyc terms), else None."""
    return NpiEdges(open_sig(f, a.clk)) if getattr(a, "clk", None) else None


def fsdb_comment(f, clk, path):
    """'# fsdb <abspath> scale <s> begin <b> end <e>': what fsdbrc reads to
    write the rc (absolute: Verdi may open it from another directory)."""
    core.comment(
        "fsdb %s scale %s begin %s end %s"
        % (os.path.abspath(path), re.sub(r"\s+", "", clk.text), clk.fmt(f.min_time()), clk.fmt(f.max_time()))
    )


def cmd_value(f, clk, a):
    core.need_at(a)
    t = core.times(f, clk, a, _edges(f, a)).anchor
    core.anchor_comment(clk, t, a)
    sigs = [open_sig(f, n) for n in a.items]
    emit(["signal", "value"], ([s.name, fmt_val(value_at(s, t) or "", a.radix)] for s in sigs), a.max)


def cmd_changes(f, clk, a):
    sigs = [open_sig(f, n) for n in a.sigs]
    cs = _edges(f, a)
    anchor, b, e = core.times(f, clk, a, cs)
    rel = core.window_rel(clk, a, anchor, cs, b, e)
    if len(sigs) == 1:
        rows = (rel.tcells(t) + [fmt_val(v, a.radix)] for t, v in iter_changes(sigs[0], b, e))
        emit(rel.cols("time") + ["value"], rows, a.max, none_in(b, e, clk))
        return
    # several: merged by time, the argument order within one time
    merged = sorted(
        ((t, i, n, v) for i, (n, s) in enumerate(zip(a.sigs, sigs)) for t, v in iter_changes(s, b, e)),
        key=lambda x: (x[0], x[1]),
    )
    emit(
        rel.cols("time") + ["signal", "value"],
        (rel.tcells(t) + [n, fmt_val(v, a.radix)] for t, _, n, v in merged),
        a.max,
        none_in(b, e, clk),
    )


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
        return sig.read(vct)

    def close(self):
        for v in self._vct.values():
            v.release()


def cmd_sample(f, clk, a):
    _need_clk(f, a, a.sigs)
    clock = _edges(f, a)
    sigs = [open_sig(f, n) for n in a.sigs]
    when = When(a.when) if a.when else None
    wsigs = dict((n, open_sig(f, n)) for n in (when.names if when else []))
    anchor, b, e = core.times(f, clk, a, clock)
    rel = core.window_rel(clk, a, anchor, clock, b, e)
    pr = Prober()

    def rows():
        for idx, t in enumerate(clock.rising(b, e)):
            ts = t if a.post else max(t - 1, 0)
            if when is not None:
                env = dict((n, pr.at(s, ts)) for n, s in wsigs.items())
                if not when.eval(env):
                    continue
            yield [idx] + rel.tcells(t) + [
                fmt_val(pr.at(s, ts) or "", a.radix) for s in sigs
            ]

    try:
        emit(["edge"] + rel.cols("time") + [s.name for s in sigs], rows(), a.max, none_in(b, e, clk))
    finally:
        pr.close()


def cmd_find(f, clk, a):
    if (a.eq is None) == (not a.x):
        raise QError(EXIT_USAGE, "give exactly one of --eq V or --x", usage=True)
    s = open_sig(f, a.sig)
    cs = _edges(f, a)
    anchor, b, e = core.times(f, clk, a, cs)
    rel = core.window_rel(clk, a, anchor, cs, b, e)
    num = core.parse_number(a.eq, "eq") if a.eq is not None else None  # None: a name / printed value

    seen = []  # enum literal names met while scanning, for the no-match note
    hits = []

    def rows():
        for t, v in iter_changes(s, b, e):
            name = getattr(v, "enum", None) if getattr(v, "names", None) is None else None
            if name and name not in seen:
                seen.append(name)
            if a.x:
                hit = has_x(v)
            else:
                hit = (
                    (num is not None and to_int(str(v)) == num)
                    or (name is not None and name == a.eq)
                    or a.eq in (fmt_val(v), fmt_val(v, "bin"))  # a value as printed
                )
            if hit:
                hits.append(t)
                yield rel.tcells(t) + [fmt_val(v, a.radix)]
                if not a.all:
                    return

    emit(rel.cols("time") + ["value"], rows(), a.max, none_in(b, e, clk))
    if a.eq is not None and not hits and seen:
        core.note("no match; literals seen: %s" % ", ".join(seen))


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
    core.need_at(a)
    cs = _edges(f, a)
    t = core.times(f, clk, a, cs).anchor
    core.anchor_comment(clk, t, a)
    found = []
    for s in scope_sigs(f, root, a.depth):
        if s.fmt != BIN:
            continue
        xs = x_since(s, t)
        if xs is not None:
            found.append((xs, s.name, value_at(s, t)))
    found.sort()
    rel = core.Rel(clk, a, t, cs, found[0][0] if found else t, t)
    emit(
        ["signal"] + rel.cols("x_since") + ["value"],
        ([n] + rel.tcells(xs) + [fmt_val(v, a.radix)] for xs, n, v in found),
        a.max,
    )


def cmd_last_activity(f, clk, a):
    root = open_scope(f, a.scope)
    cs = _edges(f, a)
    end = core.times(f, clk, a, cs).anchor if a.at else f.max_time()  # default anchor: end of dump
    core.anchor_comment(clk, end, a)
    found = []
    for s in scope_sigs(f, root, a.depth):
        vct = s.hdl.create_vct()
        try:
            if vct.goto_time(end):
                found.append((vct.time(), s.name, s.read(vct)))
        finally:
            vct.release()
    found.sort()
    rel = core.Rel(clk, a, end, cs, found[0][0] if found else end, end)
    emit(
        ["signal"] + rel.cols("last_change") + ["value"],
        ([n] + rel.tcells(t) + [fmt_val(v, a.radix)] for t, n, v in found),
        a.max,
    )


def cmd_hs(f, clk, a):
    _need_clk(f, a, [a.valid])
    clock = _edges(f, a)
    valid, ready = (open_sig(f, n) for n in (a.valid, a.ready))
    anchor, b, e = core.times(f, clk, a, clock)
    rel = core.window_rel(clk, a, anchor, clock, b, e)
    pr = Prober()
    xfer = []
    best = (0, None, None)  # (cycles, begin, end)
    run_n, run_b = 0, None
    last_pending = 0
    try:
        for t in clock.rising(b, e):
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
        return rel.tcells(t)

    rows = [
        ["transfers", len(xfer)],
        ["first_transfer"] + tt(xfer[0] if xfer else None),
        ["last_transfer"] + tt(xfer[-1] if xfer else None),
        ["longest_stall_cycles", best[0]],
        ["longest_stall_begin"] + tt(best[1]),
        ["longest_stall_end"] + tt(best[2]),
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


def _daidir(a):
    """simv.daidir: --kdb, else next to the FSDB (relative to the caller's cwd)."""
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    kdb = a.kdb or os.path.join(
        os.path.dirname(os.path.join(base, a.fsdb)), "simv.daidir"
    )
    return os.path.join(base, kdb)


def load_kdb(a, quiet=False):
    kdb = _daidir(a)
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
        raise QError(EXIT_NO_DEP, "KDB not available at %s (compile with -kdb -lca)" % kdb)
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


# ---------------------------------------------------------------- design database
# The tracing commands read the design's static connectivity through one of
# two databases with the same interface: slang's index (slang_db, built from
# the daidir's vcs_rebuild; the default) or the Verdi KDB (compiled with -kdb).
# FSDBQ_ENGINE=auto (slang, else the KDB with a note) | slang | kdb.


class KdbDesign(object):
    engine = "kdb"

    def known(self, name):
        return True

    def drivers(self, name):
        return stmt_rows(lang.trace_driver2(name))

    def loads(self, name):
        return stmt_rows(lang.trace_load2(name))

    def nonblocking(self, row):
        return "<=" in row[2]

    def ports(self, inst):
        """HighConn FullName -> LowConn FullName for the ports of inst."""
        out = {}
        L = lang.lang_l0
        h = L.handle_by_name(inst, None)
        if not h:
            return out
        it = L.iterate(L.Port, h)
        while True:
            p = L.scan(it)
            if not p:
                break
            hi = L.handle(L.HighConn, p)
            lo = L.handle(L.LowConn, p)
            if not hi or not lo:
                continue
            a, b = L.get_str(L.FullName, hi), L.get_str(L.FullName, lo)
            if a and b:
                out[a] = b
        return out


class SlangDesign(object):
    engine = "slang"

    def __init__(self, ix):
        self.ix = ix
        self.begin(None)

    def begin(self, kdb_loader):
        """Start a command: kdb_loader() gives a KdbDesign (or raises
        QError) for names slang does not index."""
        self._loader, self._kdb, self._noted = kdb_loader, None, set()

    def known(self, name):
        return self.ix.known(name) is not None

    def _other(self, name):
        """A name slang does not index (a module it could not elaborate):
        note it once, and answer from the KDB when there is one."""
        if self._kdb is None:
            try:
                self._kdb = self._loader() if self._loader else False
            except QError:
                self._kdb = False
        n = _vec_base(name)
        if n not in self._noted:
            self._noted.add(n)
            why = "a module slang could not elaborate: VHDL, encrypted, or not in the compile"
            if self.ix.errors:
                why += "; slang reported %d errors, first: %s" % (len(self.ix.errors), self.ix.errors[0])
            core.note("%s is not in slang's index (%s)%s" % (n, why, "; using the KDB for it" if self._kdb else ""))
        return self._kdb or None

    def drivers(self, name):
        if not self.known(name):
            k = self._other(name)
            return k.drivers(name) if k else []
        return self.ix.drivers(name)

    def loads(self, name):
        if not self.known(name):
            k = self._other(name)
            return k.loads(name) if k else []
        return self.ix.loads(name)

    def nonblocking(self, row):
        return self.ix.nonblocking(row[1]) or bool(self._kdb and "<=" in row[2])

    def ports(self, inst):
        return self.ix.ports(inst)


# {"slang": (key, stamp, SlangDesign)} kept across --serve commands; "cur" is
# the design the running command loaded.
_DESIGN = {}


def _slang_stamp(daidir, files):
    def mt(p):
        try:
            return os.path.getmtime(p)
        except OSError:
            return None
    return (mt(os.path.join(daidir, "vcs_rebuild")), tuple((f, mt(f)) for f in sorted(files)))


def _slang_design(daidir, tops):
    """The slang design of daidir, kept in memory while its stamp holds. A
    failure is kept too (until vcs_rebuild changes), so a server does not run
    a failing slang again for every command. Any exception building the index
    (an AST this code does not expect) counts as slang being unavailable."""
    key = (os.path.realpath(daidir), tuple(tops)) + tuple(
        os.environ.get(k, "") for k in ("FSDBQ_SLANG", "FSDBQ_UVM", "FSDBQ_CACHE"))
    hit = _DESIGN.get("slang")
    if hit and hit[0] == key and hit[1] == _slang_stamp(daidir, hit[2].ix.files):
        return hit[2]
    built = _slang_stamp(daidir, ())[0]
    fail = _DESIGN.get("slang_fail")
    if fail and fail[0] == key and fail[1] == built:
        raise slang_db.SlangUnavailable(fail[2])
    try:
        d = SlangDesign(slang_db.load(daidir, tops))
    except Exception as e:  # noqa: BLE001 (not BaseException: a cancel still cancels)
        why = str(e) if isinstance(e, slang_db.SlangUnavailable) else \
            "slang index failed (%s: %s)" % (type(e).__name__, e)
        _DESIGN["slang_fail"] = (key, built, why)
        raise slang_db.SlangUnavailable(why)
    _DESIGN["slang"] = (key, _slang_stamp(daidir, d.ix.files), d)
    _DESIGN.pop("slang_fail", None)
    return d


def load_design(a, f):
    """The design database of this command (see FSDBQ_ENGINE above); exit 3
    when none is available."""
    engine = os.environ.get("FSDBQ_ENGINE", "auto")
    daidir = _daidir(a)
    _recompile_note(a, daidir)
    why = None
    if engine != "kdb":
        try:
            tops = [s.full_name() for s in (f.top_scope_list() or [])]
            d = _slang_design(daidir, tops)
            for n in d.ix.notes:
                core.note(n)
            d.begin(None if engine == "slang" else lambda: (load_kdb(a), KdbDesign())[1])
            _DESIGN["cur"] = d
            return d
        except slang_db.SlangUnavailable as e:
            why = str(e)
            if engine == "slang":
                raise QError(EXIT_NO_DEP, "design database unavailable at %s: slang: %s" % (daidir, why))
    try:
        load_kdb(a)
    except QError as e:
        if why is None:
            raise
        raise QError(EXIT_NO_DEP, "design database unavailable at %s: slang: %s; KDB: %s" % (daidir, why, e.msg))
    if why is not None:
        core.note("slang unavailable (%s); using the KDB" % why)
    _DESIGN["cur"] = KdbDesign()
    return _DESIGN["cur"]


def _design():
    return _DESIGN["cur"]


def _recompile_note(a, daidir):
    """The design was compiled again after the FSDB was written: what slang
    (or the KDB) reads may not be what was simulated."""
    if not getattr(a, "fsdb", None):
        return
    fsdb = os.path.join(_cwd(), a.fsdb)
    try:
        if os.path.getmtime(os.path.join(daidir, "vcs_rebuild")) > os.path.getmtime(fsdb):
            core.note("%s was compiled after %s was written: the design may differ from the simulation"
                      % (daidir, fsdb))
    except OSError:
        pass


def _no_drivers_note(name):
    """The no-driver hint, for a name the design database indexes (a name
    slang does not have was noted already)."""
    if _design().known(name):
        core.note((NO_DRV_HINT % name).strip())


NO_DRV_HINT = (
    "no driver statements for %s in the design: a signal driven only from "
    "the testbench (a class through a virtual interface) has none; query the "
    "DUT-side signal instead (find it with `sigs <scope> --grep`).\n"
)


def _cwd():
    """The caller's cwd (R5 makes file:line relative to it)."""
    return os.environ.get("FSDBQ_CWD", os.getcwd())


def _rel_rows(rows):
    """stmt_rows rows with file:line relative to the caller's cwd."""
    return [[r[0], rel_loc(r[1], _cwd())] + list(r[2:]) for r in rows]


def _stmt_cmd(f, a, which, last, hint):
    """drivers / loads of one or more SIGs; several add a leading signal column."""
    for n in a.sigs:
        open_sig(f, n)
    d = load_design(a, f)
    rows = []
    for n in a.sigs:
        rs = _rel_rows(getattr(d, which)(n))
        if not rs and hint:
            _no_drivers_note(n)
        rows += [([n] if len(a.sigs) > 1 else []) + r for r in rs]
    head = (["signal"] if len(a.sigs) > 1 else []) + ["kind", "file:line", "statement", last]
    emit(head, rows, a.max)


def cmd_drivers(f, clk, a):
    _stmt_cmd(f, a, "drivers", "reads", True)


def cmd_loads(f, clk, a):
    _stmt_cmd(f, a, "loads", "drives", False)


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
    core.need_at(a)
    cs = _edges(f, a)
    t = core.times(f, clk, a, cs).anchor
    if not has_x(value_at(root, t)):
        sys.stdout.write("no X on %s at %s\n" % (a.sig, clk.text_at(t)))
        return
    d = load_design(a, f)
    chain, sources, seen = [], [], set()

    def visit(name, t_probe, depth):
        """name holds X at t_probe. Look at its drivers' inputs when that
        value was produced (tc), and one tick earlier for flops."""
        seen.add(name)
        tc = last_change(resolve_sig(f, name), t_probe)
        probes = [tc] + ([tc - 1] if tc > 0 else [])
        best_loc, nxt = "", []
        stmts = d.drivers(name)
        if not stmts:
            _no_drivers_note(name)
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
        row = [name, tc]
        if not nxt:
            sources.append(["SOURCE" if stmts else "SOURCE?"] + row + [rel_loc(best_loc, _cwd()), _x_cause(d, name)])
        elif depth >= a.depth:
            sources.append(["SOURCE?"] + row + [rel_loc(best_loc, _cwd()), "-"])
        else:
            chain.append([depth] + row + [rel_loc(nxt[0][2], _cwd()), "-"])
            for rn, hit, _ in nxt:
                if rn not in seen:
                    visit(rn, hit, depth + 1)

    visit(a.sig, t, 0)
    core.anchor_comment(clk, t, a)
    rows = chain + sources
    rel = core.Rel(clk, a, t, cs, min([r[2] for r in rows] + [t]), t)
    emit(
        ["depth", "signal"] + rel.cols("changed") + ["file:line", "cause"],
        ([r[0], r[1]] + rel.tcells(r[2]) + [r[3], r[4]] for r in rows),
        a.max,
    )


def _x_cause(d, name):
    """Why a source holds X, from slang's index: no-driver, tied <c>,
    tb-driven (written only in initial blocks), multi-driver (two or more
    processes), no-reset (a register without a reset and no constant
    assignment); '-' when none applies or the KDB answers."""
    if not isinstance(d, SlangDesign) or not d.known(name):
        return "-"
    ix, n = d.ix, _vec_base(name)
    t = ix.tied(n)
    if t:
        return "tied %s" % t
    data = [r for r in ix.drivers(n) if r[0] == "data"]
    if not data:
        return "no-driver"
    procs = [ix.proc(r[1]) or ("?", r[1]) for r in data]
    kinds = set(p[0] for p in procs)
    if kinds <= set(["initial", "init"]):
        return "tb-driven"
    if len(set(p[1] for p in procs if p[0] not in ("initial", "init"))) > 1:
        return "multi-driver"
    if ix.clock(n) and not ix.reset(n) and all(r[3] for r in data):
        return "no-reset"
    return "-"


def _split_reads(reads):
    return [x for x in reads.split(",") if x]


def _drv_info(name):
    """Driver statements of `name` -> (main data stmt or None, all data read
    texts, is_reg, ctrl read names, has_drivers, every data stmt). The main
    statement is the first data statement with reads (else the first); the
    reads are the union over every data statement (a flop with reset + load +
    shift reads all of them); port crossings are not rows."""
    d = _design()
    stmts = [r for r in d.drivers(_vec_base(name)) if r[0] != "port"]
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
    is_reg = any(d.nonblocking(r) for r in data)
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
        ports = [r for r in _design().drivers(_vec_base(name)) if r[0] == "port"]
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
    edges=None,
    follow=(),
    stop=(),
    radix="hex",
    budget=0,
    trunc=None,
    seen_reads=None,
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
                _no_drivers_note(name)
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
        main, reads, is_reg, ctrl, has, data = _drv_info(name)
        if not has:
            _no_drivers_note(name)
        text = main[2] if main else ""
        locs = _locs([r for r in data if r[3]] or data)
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
            act = len(edges.rising(up_prod + 1, tc)) if tc > up_prod else 0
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
                "locs": locs,
            }
        )
        if name in stop or kind == "src" or stage >= max_stages:
            break
        if seen_reads is not None:  # every name a stage could follow (--follow note)
            seen_reads.update(cand)
            seen_reads.update(ctrl_c)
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
    load_design(a, f)
    trunc = []
    rows = walk_upstream(f, a.sig, None, a.max_stages, budget=_budget(a), trunc=trunc)
    emit(
        ["stage", "kind", "signal", "file:line", "statement", "ctrl"],
        [
            [r["stage"], r["kind"], r["signal"], rel_loc(r["loc"], _cwd()), r["stmt"], r["ctrl"]]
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
    core.need_at(a)
    _need_clk(f, a, [a.sig])
    edges = _edges(f, a)
    for n in (a.follow or []) + (a.stop or []):
        open_sig(f, n)
    t = core.times(f, clk, a, edges).anchor
    fsdb_comment(f, clk, os.path.join(_cwd(), a.fsdb))
    core.anchor_comment(clk, t, a, " period %s" % clk.fmt(_clock_period(f, edges)))
    seen_reads = set()
    load_design(a, f)
    trunc = []
    rows = walk_upstream(
        f,
        a.sig,
        t,
        a.max_stages,
        clk,
        edges,
        a.follow or [],
        a.stop or [],
        a.radix,
        budget=_budget(a),
        trunc=trunc,
        seen_reads=seen_reads,
    )
    for x in a.follow or []:
        if x not in seen_reads:
            core.note("--follow %s: no stage of this chain reads it" % x)
    prods = [r["produced"] for r in rows if r["produced"] != ""]
    rel = core.Rel(clk, a, t, edges, min(prods + [t]), max(prods + [t]))
    emit(
        ["stage", "kind", "signal", "value", "produced"]
        + (["produced_rel"] if rel.on else [])
        + ["inputs@produce", "expected_cyc", "actual_cyc", "loc", "note"],
        [
            [
                r["stage"],
                r["kind"],
                r["signal"],
                r["value"],
            ]
            + rel.tcells(r["produced"] if r["produced"] != "" else None)
            + [
                r["inputs"],
                r["expected"],
                r["actual"],
                rel_loc(r["locs"], _cwd()),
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
    cs = _edges(f, a)
    anchor, b, e = core.times(f, clk, a, cs)
    rel = core.window_rel(clk, a, anchor, cs, b, e)
    load_design(a, f)
    net = _through_ports(f, a.sig, set())
    stmts = [r for r in _design().drivers(_vec_base(net)) if r[0] != "port"]
    if not stmts:
        _no_drivers_note(net)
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
    for i, (n, role, loc, last) in enumerate(sigs):
        s = target if last else resolve_sig(f, n)
        for t, v in iter_changes(s, b, e):
            rows.append(
                (
                    (t, last, i),
                    rel.tcells(t) + [n, fmt_val(v, a.radix), role, rel_loc(loc, _cwd())],
                )
            )
    rows.sort(key=lambda x: x[0])
    emit(
        rel.cols("time") + ["signal", "value", "role", "file:line"],
        [r for _, r in rows],
        a.max,
        none_in(b, e, clk),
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
        return clk.fmt(int(round(fs / clk.unit_fs)))
    return fmt_fs(fs)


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
    """(HighConn FullName -> LowConn FullName for the ports of tb_top.dut,
    the engine that gave it) from the design database (S1); ({}, None) when
    no database or no such instance."""
    try:
        d = load_design(a, f)
    except QError:
        return {}, None
    return d.ports(_tb_names(a)[1]), d.engine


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
    dmap, engine = _dut_map(f, a)
    rows = []
    for path, (vif, via) in found.items():
        dut, dvia = dmap.get(path), engine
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


def _slang_only(a, f, what):
    """The slang design: sva and state read what only slang's index has."""
    d = load_design(a, f)
    if not isinstance(d, SlangDesign):
        raise QError(EXIT_NO_DEP, "%s needs slang's index (the KDB has no %s)" % (a.cmd, what))
    return d


def cmd_sva(f, clk, a):
    ix = _slang_only(a, f, "assertions").ix
    asr = ix.assertion(a.name)
    if asr is None:
        names = [x["name"] for x in ix.assertions()]
        near = [n for n in names if n.endswith("." + a.name)] or difflib.get_close_matches(
            a.name, names + [n.rsplit(".", 1)[-1] for n in names], n=5, cutoff=0.5)
        raise QError(EXIT_NOT_FOUND, "assertion not found: %s (labeled concurrent assertions only)" % a.name,
                     near=near)
    if asr["clock"]:
        a.clk = _clock_source(ix, asr["clock"][1])
    elif not getattr(a, "clk", None):
        raise QError(EXIT_USAGE, "assertion %s has no clock of its own: give --clk" % asr["name"], usage=True)
    want = list(asr["reads"]) + [x for x in asr["disable_reads"] if x not in asr["reads"]]
    sigs = [x for x in want if resolve_sig(f, x) is not None]
    gone = [x for x in want if x not in sigs]
    if gone:
        core.note("not in the FSDB: %s" % ", ".join(gone))
    if not sigs:
        raise QError(EXIT_NOT_FOUND, "none of the signals of %s is in the FSDB" % asr["name"])
    core.comment("assertion %s %s %s" % (asr["name"], asr["kind"], rel_loc(asr["loc"], _cwd())))
    core.comment("clock %s %s" % (asr["clock"][0] if asr["clock"] else "posedge", a.clk))
    core.comment("disable iff %s" % (asr["disable"] or "-"))
    core.comment("property %s" % asr["property"])
    if a.at and a.b is None and a.e is None:
        a.b, a.e = "-8cyc", "+1cyc"
    a.sigs, a.post, a.when = sigs, False, None
    cmd_sample(f, clk, a)


def cmd_state(f, clk, a):
    root = open_scope(f, a.scope)
    ix = _slang_only(a, f, "state machines").ix
    cs = _edges(f, a)
    end = core.times(f, clk, a, cs).anchor if a.at else f.max_time()
    core.anchor_comment(clk, end, a)
    pre = a.scope + "."
    found = []
    for n in sorted(x for x in ix.names if x.startswith(pre)):
        kind = _state_kind(ix, n)
        s = resolve_sig(f, n) if kind else None
        if s is None:
            continue
        vct = s.hdl.create_vct()
        try:
            if vct.goto_time(end):
                found.append((n, kind, vct.time(), s.read(vct)))
        finally:
            vct.release()
    order = {"fsm": 0, "pointer": 1, "counter": 2}
    found.sort(key=lambda x: (order[x[1]], x[0]))
    rel = core.Rel(clk, a, end, cs, min([x[2] for x in found] + [end]), end)
    emit(
        ["signal", "kind"] + rel.cols("last_change") + ["value"],
        ([n, k] + rel.tcells(t) + [fmt_val(v, a.radix)] for n, k, t, v in found),
        a.max,
    )


def _state_kind(ix, n):
    """fsm (a case selects on it and assigns it), pointer (a counter used as
    an index), counter (a register that adds to or subtracts from itself)."""
    if ix.fsm(n):
        return "fsm"
    if not ix.clock(n):
        return None
    leaf = n.rsplit(".", 1)[-1]
    counts = any(r[0] == "data" and n in r[3].split(",") and
                 re.search(r"\b%s\b\s*(\+\+|--|[-+]=|<?=\s*%s\s*[-+])" % (re.escape(leaf), re.escape(leaf)), r[2])
                 for r in ix.drivers(n))
    if not counts:
        return None
    return "pointer" if ix.is_index(n) else "counter"


def cmd_errors(f, clk, a):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    log = os.path.join(base, a.log)
    if not os.path.isfile(log):
        raise QError(EXIT_USAGE, "no such log: %s" % log)
    unparsed = []
    with open(log, errors="replace") as fh:
        errs = parse_log(fh.readlines(), clk, unparsed)
    w = sys.stdout.write
    if f is not None:
        fsdb_comment(f, clk, os.path.join(base, a.fsdb))
    if clk is None:
        core.note("no FSDB, log times assumed in ps")
    if unparsed:
        core.note(
            "%d UVM_ERROR/FATAL lines not parsed (first: %s)"
            % (len(unparsed), unparsed[0].strip())
        )

    def show(e):
        """R1: in the FSDB's unit, or (no FSDB) the log's stamp in ps/fs."""
        return clk.fmt(e["time"]) if clk is not None else fmt_fs(e["fs"])

    emit(
        ["row", "time", "sev", "id", "component", "checker", "fields", "message"],
        (
            [
                n,
                show(e),
                e["sev"],
                e["id"],
                e["comp"],
                "%s:%d" % (e["file"], e["line"]) if e["file"] else "-",
                e["fields"],
                e["msg"],
            ]
            for n, e in enumerate(errs[: a.first], 1)
        ),
        0,
    )
    w("\n")
    ids = collections.OrderedDict()
    for e in errs:
        ids.setdefault(e["id"], []).append(e)
    emit(
        ["id", "count", "first", "last"],
        (
            [k, len(es), show(min(es, key=lambda x: x["fs"])), show(max(es, key=lambda x: x["fs"]))]
            for k, es in ids.items()
        ),
        0,
    )
    w("\n")
    rows = _map_signals(f, clk, a, errs[0], os.path.dirname(log)) if f is not None and errs else []
    emit(["vif_signal", "fsdb_path", "dut_signal", "via", "dut_via"], rows, 0)


# ---------------------------------------------------------------- rc (moved to fsdbrc)


def _clock_period(f, edges):
    """Ticks between two rising edges of the clock (first ones in the dump)."""
    b0, e0 = f.min_time(), f.max_time()
    span = 1000
    while True:
        rising = edges.rising(b0, min(e0, b0 + span))
        if len(rising) >= 2:
            return rising[1] - rising[0]
        if b0 + span >= e0:
            return 1
        span *= 10


# Cancelling a --serve command: SIGUSR1 raises _Cancelled at the next bytecode,
# except inside `with _NoCancel()`, where it waits for the block to end, so an
# FSDB handle is never left half-registered.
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


class Session(object):
    """npisys and the FSDBs it has open. A plain fsdbq call uses one for a
    single command; --serve keeps one, so the NPI license, the open FSDBs and
    the loaded KDB (_KDB) carry over from one command to the next (covq
    commands run in it too, see _run_covq)."""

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
        _DESIGN.clear()
        if self.up:
            npisys.end()
            self.up = False


CMDS = {
    "info": cmd_info,
    "scopes": cmd_scopes,
    "sigs": cmd_sigs,
    "value": cmd_value,
    "changes": cmd_changes,
    "sample": cmd_sample,
    "find": cmd_find,
    "xscan": cmd_xscan,
    "last-activity": cmd_last_activity,
    "hs": cmd_hs,
    "drivers": cmd_drivers,
    "loads": cmd_loads,
    "fanin": cmd_fanin,
    "xtrace": cmd_xtrace,
    "path": cmd_path,
    "timeline": cmd_timeline,
    "errors": cmd_errors,
    "sva": cmd_sva,
    "state": cmd_state,
}


def main(argv, sess):
    """Run one command; return its exit code (core.run_main: stdout only on
    success, errors on stderr, FSDBQ_DEBUG=1 adds an internal error's
    traceback; SystemExit, argparse -h, keeps what was printed)."""
    return core.run_main(argv, lambda argv: _run(argv, sess), "fsdbq", core.USAGE, prog_name(), "FSDBQ_DEBUG")


def prog_name():
    """How the caller ran fsdbq (try: lines start with it)."""
    return os.environ.get("FSDBQ_PROG") or "fsdbq"


def fsdbrc_prog():
    """fsdbrc as the caller would type it: beside fsdbq in a flat tool
    directory, in ../fsdb-rc in the skills (beside fsdbq when neither exists)."""
    d = os.path.dirname(prog_name())
    if not d:
        return "fsdbrc"
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    for cand in (os.path.join(d, "fsdbrc"), os.path.normpath(os.path.join(d, "..", "fsdb-rc", "fsdbrc"))):
        if os.path.isfile(os.path.join(base, os.path.expanduser(cand))):
            return cand
    return os.path.join(d, "fsdbrc")


def objq_prog():
    """objq as the caller would type it: beside fsdbq in a flat tool
    directory (install-tools.sh), else ../fsdb-class-objects/objq (the skills)."""
    d = os.path.dirname(prog_name())
    if not d:
        return "objq"
    if os.path.isfile(os.path.join(os.path.dirname(os.path.abspath(__file__)), "objq")):
        return os.path.join(d, "objq")
    return os.path.normpath(os.path.join(d, "..", "fsdb-class-objects", "objq"))


def _run(argv, sess):
    a = core.parse_argv(argv, description=__doc__)
    if not getattr(a, "cmd", None):
        core.build_parser(__doc__).print_help()
        return 1
    if os.environ.get("FSDBQ_FAULT") == "internal":  # test hook: the internal-error path
        raise RuntimeError("fault injected")
    if a.cmd == "rc":  # removed: say what fsdbrc command does the same (spec 9.5)
        raise core.rc_migration(argv, prog_name(), fsdbrc_prog())
    moved = core.obj_migration(a, argv, prog_name(), objq_prog())  # before the license
    if moved is not None:
        raise moved
    fn = CMDS[a.cmd]
    _DESIGN["args"] = a
    for opt in core.ignored(a):
        core.note("%s ignores %s" % (a.cmd, opt))
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    if getattr(a, "log_tool", False):
        # log tool: the FSDB is optional
        given = a.fsdb
        cand = a.fsdb or os.path.join(os.path.dirname(a.log), "novas.fsdb")
        a.fsdb = cand
        f = None
        if os.path.isfile(os.path.join(base, cand)):
            if not sess.start():
                raise QError(EXIT_ENV, "cannot start NPI (license or VERDI_HOME?)")
            f = sess.fsdb(os.path.join(base, cand))
            if f is None:
                core.note("cannot open FSDB %s; signal block left empty" % cand)
        elif given:
            raise QError(EXIT_USAGE, "no such FSDB: %s" % given)
        fn(f, Clock(f.scale_unit()) if f is not None else None, a)
        return 0
    path = os.path.join(base, a.fsdb)
    if not os.path.isfile(path):
        raise QError(EXIT_USAGE, "no such FSDB: %s" % path)
    if not sess.start():
        raise QError(EXIT_ENV, "cannot start NPI (license or VERDI_HOME?)")
    f = sess.fsdb(path)
    if f is None:
        raise QError(EXIT_ENV, "cannot open FSDB: %s" % path)
    fn(f, Clock(f.scale_unit()), a)
    return 0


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


_COVQ = {}  # covq.py path -> ((mtime_ns, size), module)


def _covq_module(path):
    """covq.py at path, loaded on first use and again after it changes: a
    covq update needs no restart (an fsdb_tool.py update restarts the server)."""
    import importlib.util

    st = os.stat(path)
    stamp = (st.st_mtime_ns, st.st_size)
    hit = _COVQ.get(path)
    if hit is not None and hit[0] == stamp:
        return hit[1]
    spec = importlib.util.spec_from_file_location("covq_served", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    _COVQ[path] = (stamp, mod)
    return mod


def _run_covq(req):
    """One covq command in this server's NPI session: the license is already
    checked out, the vdb is opened and closed per command (covq changes the
    test handles it reads). Exit codes and output as a direct covq run."""
    if cov is None:
        sys.stderr.write("covq: pynpi cov is not available in this Verdi\n")
        return EXIT_NO_DEP
    mod = _covq_module(req["covq"])
    mod._npi = (cov, npisys)
    try:
        return mod.run(req["argv"], guard=_NoCancel)
    except SystemExit as ex:  # die(), argparse
        return core.exit_code(ex)
    except Exception:  # noqa: BLE001 -- as a direct run: the traceback, exit 1
        traceback.print_exc()
        return 1


def _run_request(conn, sess, req, fds):
    """Run one command with the client's fds as stdout/stderr; the reply is
    its exit code. The watcher cancels the command if the client hangs up."""
    import select
    import signal
    import socket
    import threading

    for k in [k for k in os.environ if k.startswith(("FSDBQ_", "COVQ_"))]:
        del os.environ[k]
    os.environ.update(req.get("env") or {})
    os.environ["FSDBQ_CWD"] = req["cwd"]
    covq = req.get("tool") == "covq"
    if covq:
        os.environ["COVQ_CWD"] = req["cwd"]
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
            rc = _run_covq(req) if covq else main(req["argv"], sess)
        finally:
            _CANCEL["armed"] = False
    except SystemExit as ex:
        rc = core.exit_code(ex)
    except _Cancelled:
        rc = 128 + signal.SIGTERM
    except Exception as ex:  # main() catches these; a failure in main itself
        sys.stderr.write(core.format_internal(req.get("argv") or [], ex))
        rc = EXIT_ENV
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
    """Answer fsdbq_client.py requests (fsdbq and covq commands) on the Unix
    socket sock_path, one at a time, until idle seconds pass without a run request,
    a stop request, a client of another fsdb_tool.py version (stamp), or SIGTERM/SIGHUP."""
    import fcntl
    import select
    import signal
    import socket
    import time

    sess = Session()
    if not sess.start():
        sys.stderr.write("npisys.init failed (license or VERDI_HOME?)\n")
        return EXIT_ENV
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
                            "slang": (_DESIGN.get("slang") or [[None]])[0][0],
                        },
                    )
                elif op == "stop":
                    _send(conn, {"pid": os.getpid()})
                    break
                for fd in fds:
                    os.close(fd)
            finally:
                conn.close()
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
            rc = core.exit_code(ex)
        finally:
            sys.stdout.flush()
            sess.stop()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(rc)
