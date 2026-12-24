#!/usr/bin/env python3
import argparse
import bisect
import collections
import difflib
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
_FSDB_TOOL = os.path.join(HERE, "..", "fsdb-tool")
if _FSDB_TOOL not in sys.path:
    sys.path.append(_FSDB_TOOL)

import fsdbq_core as core  # noqa: E402
from fsdbq_core import (  # noqa: E402
    EXIT_ENV,
    EXIT_NOT_FOUND,
    EXIT_USAGE,
    Clock,
    QError,
    When,
    emit,
    fmt_val,
    has_x,
    none_in,
    to_int,
)

USAGE = {
    "info": "vcdq info VCD",
    "scopes": "vcdq scopes VCD [SCOPE] [--depth N] [--max N]",
    "sigs": "vcdq sigs VCD SCOPE [--grep TEXT | --re REGEX] [--depth N] [--max N]",
    "value": "vcdq value VCD SIG... @T [--clk C] [--bin] [--max N]",
    "changes": "vcdq changes VCD SIG... [@T] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "sample": "vcdq sample VCD --clk C SIG... [@T] [--post] [--when EXPR] [-b T] [-e T] [--rel cyc|time|none] [--bin] [--max N]",
    "find": "vcdq find VCD SIG (--eq V | --x) [@T] [--all] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "xscan": "vcdq xscan VCD SCOPE @T [--clk C] [--rel cyc|time|none] [--depth N] [--bin] [--max N]",
    "last-activity": "vcdq last-activity VCD SCOPE [@T] [--depth N | --recursive] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
}

EXAMPLES = {
    "info": ["vcdq info F"],
    "scopes": ["vcdq scopes F tb_top --depth 1"],
    "sigs": ["vcdq sigs F tb_top.dut --grep pc", "vcdq sigs F tb_top.dut --re 'cnt$'"],
    "value": ["vcdq value F tb_top.dut.a tb_top.dut.b @1234000ps-1ps"],
    "changes": [
        "vcdq changes F tb_top.dut.a -b 1us -e 3us",
        "vcdq changes F tb_top.dut.a tb_top.dut.b @2095000ps -b -20cyc -e +2cyc --clk tb_top.clk",
    ],
    "sample": [
        "vcdq sample F --clk tb_top.clk tb_top.dut.v tb_top.dut.d -b 1us -e 2us",
        "vcdq sample F --clk tb_top.clk --when 'tb_top.dut.v && tb_top.dut.r' tb_top.dut.d",
    ],
    "find": ["vcdq find F tb_top.dut.d --eq \"16'h97d1\"", "vcdq find F tb_top.dut.d --x"],
    "xscan": ["vcdq xscan F tb_top.dut @2095000ps-1ps"],
    "last-activity": ["vcdq last-activity F tb_top.dut --depth 1"],
}

COLS = {
    "info": ["file", "unit", "begin", "end", "top"],
    "scopes": ["scope", "module"],
    "sigs": ["signal", "width"],
    "value": ["signal", "value"],
    "changes": ["time", "rel", "signal", "value"],
    "sample": ["edge", "time", "rel"],
    "find": ["time", "rel", "value"],
    "xscan": ["signal", "x_since", "rel", "value"],
    "last-activity": ["signal", "last_change", "rel", "value"],
}

_OPTS = {
    "--max": dict(type=int, default=200, help="max data rows (0 = unlimited, default 200)"),
    "--bin": dict(dest="radix", action="store_const", const="bin", default="hex", help="binary values"),
    "--clk": dict(help="clock: sample edges, cyc terms, the rel column"),
    "--at": dict(metavar="T", help="the time (same as @T)"),
    "-b": dict(help="window begin (e.g. 100ns; with @T, +/- is relative to it)"),
    "-e": dict(help="window end"),
    "--rel": dict(
        choices=("cyc", "time", "none"),
        help="offset column after each time, from @T (default: cyc with --clk, else time)",
    ),
}


def build_parser(description=None):
    p = core._Parser(
        prog="vcdq",
        description=description,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        allow_abbrev=False,
    )
    sub = p.add_subparsers(dest="cmd", parser_class=core._Parser)

    def add(name, help_text, opts, **required):
        sp = sub.add_parser(
            name,
            help=help_text,
            allow_abbrev=False,
            epilog="examples:\n" + "\n".join("  " + e for e in EXAMPLES[name]),
            formatter_class=argparse.RawDescriptionHelpFormatter,
        )
        sp.set_defaults(cmd=name)
        sp.add_argument("vcd", help="VCD file")
        for o in opts:
            kw = dict(_OPTS[o])
            if o in required:
                kw["required"] = True
            sp.add_argument(o, **kw)
        return sp

    add("info", "time range, unit, tops", [])
    sp = add("scopes", "scope hierarchy", ["--max"])
    sp.add_argument("scope", nargs="?")
    sp.add_argument("--depth", type=int)
    sp = add("sigs", "signals under a scope (recursive)", ["--max"])
    sp.add_argument("scope")
    sp.add_argument("--grep", help="substring of the full name (case-sensitive)")
    sp.add_argument("--re", help="regex searched in the full name")
    sp.add_argument("--depth", type=int)
    sp = add("value", "values at one time: SIG... @T", ["--at", "--clk", "--bin", "--max"])
    sp.add_argument("items", nargs="+", metavar="SIG")
    wopts = ["-b", "-e", "--at", "--clk", "--rel", "--bin", "--max"]
    sp = add("changes", "transitions of one or more signals", wopts)
    sp.add_argument("sigs", nargs="+", metavar="SIG")
    sp = add("sample", "per-rising-edge table (value just BEFORE the edge)", wopts, **{"--clk": True})
    sp.add_argument("--post", action="store_true", help="value just after the edge")
    sp.add_argument("--when", help="keep edges where expr holds, e.g. 'a.valid && a.ready'")
    sp.add_argument("sigs", nargs="+")
    sp = add("find", "first (or --all) time SIG == V or has X", wopts)
    sp.add_argument("sig")
    sp.add_argument("--eq", help="hex value (5a) or a value as printed")
    sp.add_argument("--x", action="store_true", help="value contains x/z")
    sp.add_argument("--all", action="store_true")
    sp = add("xscan", "signals holding x/z at @T, earliest first", ["--at", "--clk", "--rel", "--bin", "--max"])
    sp.add_argument("scope")
    sp.add_argument("--depth", type=int)
    sp = add("last-activity", "last change time per signal, oldest first", ["--at", "--clk", "--rel", "--bin", "--max"])
    sp.add_argument("scope")
    sp.add_argument("--depth", type=int, default=0, help="scope levels below SCOPE (default 0: SCOPE only)")
    sp.add_argument("--recursive", dest="depth", action="store_const", const=None, help="every level")
    return p


def parse_argv(argv):
    return core.parse_argv(argv, description=None, build=build_parser)


_RANGE_RE = re.compile(r"^\[(-?\d+):(-?\d+)\]$")
_BIT_RE = re.compile(r"^\[(-?\d+)\]$")
_REF_RANGE_RE = re.compile(r"^(.*)\[(-?\d+):(-?\d+)\]$")
_SEL_RE = re.compile(r"^(.*)\[(\d+)(?::(\d+))?\]$")
_OCT_ESC_RE = re.compile(r"\\([0-7]{3})")
_HASH_LINE_RE = re.compile(r"(?:^|\s)#(\d+)(?=\s|$)")


class Scope(object):
    __slots__ = ("name", "full_name", "kind", "children", "sigs", "_sig_set")

    def __init__(self, name, full_name, kind):
        self.name = name
        self.full_name = full_name
        self.kind = kind
        self.children = collections.OrderedDict()
        self.sigs = []
        self._sig_set = set()

    def add_sig(self, var):
        if var.full_name not in self._sig_set:
            self._sig_set.add(var.full_name)
            self.sigs.append(var)


class Var(object):
    __slots__ = ("full_name", "idcode", "width", "kind", "left", "right")

    def __init__(self, full_name, idcode, width, kind, left, right):
        self.full_name = full_name
        self.idcode = idcode
        self.width = width
        self.kind = kind
        self.left = left
        self.right = right


class Sig(object):
    __slots__ = ("var", "name", "slice")

    def __init__(self, var, name, sl=None):
        self.var = var
        self.name = name
        self.slice = sl

    def normalize(self, raw):
        if raw is None:
            return None
        if self.var.kind != "vec":
            return raw
        bits = raw.lower()
        w = self.var.width
        if w > 0:
            if len(bits) < w:
                pad = bits[0] if bits and bits[0] in ("x", "z") else "0"
                bits = pad * (w - len(bits)) + bits
            elif len(bits) > w:
                bits = bits[-w:]
        if self.slice is None:
            return bits
        left, right = self.var.left, self.var.right
        msb, lsb = self.slice
        step = -1 if msb >= lsb else 1
        out = []
        for p in range(msb, lsb + step, step):
            idx = (left - p) if left >= right else (p - left)
            if 0 <= idx < len(bits):
                out.append(bits[idx])
        return "".join(out)


def _unescape_vcd_str(s):
    return _OCT_ESC_RE.sub(lambda m: chr(int(m.group(1), 8)), s)


class VcdFile(object):
    def __init__(self, path):
        self.path = path
        self.timescale = None
        self.top_scopes = collections.OrderedDict()
        self.scopes_by_name = {}
        self.vars_by_name = {}
        self.root_sigs = []
        self.body_offset = 0
        self.body_prefix = ""
        self._min_time = None
        self._max_time = None
        self._parse_header()

    def name(self):
        return self.path

    def _parse_header(self):
        stack = []
        cmd = None
        args = []
        found_enddefs = False
        try:
            fh = open(self.path, "rb")
        except OSError as ex:
            raise QError(EXIT_ENV, "cannot open VCD: %s (%s)" % (self.path, ex.strerror or ex))
        with fh:
            while True:
                raw_line = fh.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", "replace")
                pos = 0
                n = len(line)
                while pos < n:
                    while pos < n and line[pos].isspace():
                        pos += 1
                    if pos >= n:
                        break
                    end = pos
                    while end < n and not line[end].isspace():
                        end += 1
                    tok = line[pos:end]
                    pos = end
                    if cmd is None:
                        if tok.startswith("$"):
                            cmd = tok
                            args = []
                            if cmd == "$enddefinitions":
                                continue
                    elif tok == "$end":
                        if cmd == "$enddefinitions":
                            found_enddefs = True
                            self.body_offset = fh.tell()
                            self.body_prefix = line[pos:]
                            break
                        self._handle_header_cmd(cmd, args, stack)
                        cmd = None
                        args = []
                    else:
                        args.append(tok)
                if found_enddefs:
                    break
        if not found_enddefs:
            raise QError(EXIT_ENV, "not a VCD file (missing $enddefinitions): %s" % self.path)
        if self.timescale is None:
            core.note("no $timescale in VCD; assuming 1ps")
            self.timescale = "1ps"

    def _handle_header_cmd(self, cmd, args, stack):
        if cmd == "$timescale":
            self.timescale = " ".join(args).strip()
        elif cmd == "$scope":
            if len(args) >= 2:
                kind = args[0]
                sname = args[1]
                parent = stack[-1] if stack else None
                full = (parent.full_name + "." + sname) if parent else sname
                sc = self.scopes_by_name.get(full)
                if sc is None:
                    sc = Scope(sname, full, kind)
                    self.scopes_by_name[full] = sc
                    if parent is None:
                        self.top_scopes[sname] = sc
                    else:
                        parent.children[sname] = sc
                stack.append(sc)
        elif cmd == "$upscope":
            if stack:
                stack.pop()
        elif cmd == "$var":
            if len(args) < 4:
                return
            vtype = args[0].lower()
            try:
                size = int(args[1])
            except ValueError:
                return
            idcode = args[2]
            ref_toks = args[3:]
            left, right = (size - 1, 0) if size > 0 else (0, 0)
            if len(ref_toks) >= 2:
                mr = _RANGE_RE.match(ref_toks[-1])
                mb = _BIT_RE.match(ref_toks[-1]) if mr is None else None
                if mr:
                    left, right = int(mr.group(1)), int(mr.group(2))
                    ref = " ".join(ref_toks[:-1])
                elif mb:
                    idx = int(mb.group(1))
                    left, right = idx, idx
                    ref = " ".join(ref_toks[:-1]) + ref_toks[-1]
                else:
                    ref = " ".join(ref_toks)
            else:
                mr = _REF_RANGE_RE.match(ref_toks[0])
                if mr and mr.group(1):
                    ref = mr.group(1)
                    left, right = int(mr.group(2)), int(mr.group(3))
                else:
                    ref = ref_toks[0]
            if vtype in ("real", "realtime", "shortreal"):
                kind = "real"
            elif vtype == "string":
                kind = "string"
            else:
                kind = "vec"
            parent = stack[-1] if stack else None
            full = (parent.full_name + "." + ref) if parent else ref
            var = Var(full, idcode, size, kind, left, right)
            if full not in self.vars_by_name:
                self.vars_by_name[full] = var
            if parent is not None:
                parent.add_sig(var)
            else:
                self.root_sigs.append(var)

    def _scan_bounds(self):
        if self._min_time is not None and self._max_time is not None:
            return
        try:
            fh = open(self.path, "rb")
        except OSError as ex:
            raise QError(EXIT_ENV, "cannot open VCD: %s (%s)" % (self.path, ex.strerror or ex))
        with fh:
            fh.seek(self.body_offset)
            first_t = None
            in_comment = False

            def check_text(text):
                nonlocal first_t, in_comment
                for tok in text.split():
                    if in_comment:
                        if tok == "$end":
                            in_comment = False
                        continue
                    if tok == "$comment":
                        in_comment = True
                        continue
                    if tok.startswith("#") and len(tok) > 1 and tok[1:].isdigit():
                        first_t = int(tok[1:])
                        return True
                return False

            if self.body_prefix and check_text(self.body_prefix):
                pass
            else:
                for raw_line in fh:
                    if raw_line and raw_line[0:1] == b"#" and not in_comment:
                        line = raw_line.decode("utf-8", "replace").strip()
                        parts = line.split()
                        if parts and parts[0].startswith("#") and parts[0][1:].isdigit():
                            first_t = int(parts[0][1:])
                            break
                    if check_text(raw_line.decode("utf-8", "replace")):
                        break

            fh.seek(0, os.SEEK_END)
            fsize = fh.tell()
            last_t = None
            chunk = 65536
            end_pos = fsize
            while end_pos > self.body_offset and last_t is None:
                start_pos = max(self.body_offset, end_pos - chunk)
                fh.seek(start_pos)
                data = fh.read(end_pos - start_pos)
                if start_pos > self.body_offset:
                    nl = data.find(b"\n")
                    if nl != -1:
                        data = data[nl + 1 :]
                        start_pos += nl + 1
                text = data.decode("utf-8", "replace")
                if "$comment" in text:
                    last_t = self._scan_last_time_full(fh)
                    break
                for m in _HASH_LINE_RE.finditer(text):
                    last_t = int(m.group(1))
                if last_t is None:
                    if start_pos <= self.body_offset:
                        break
                    end_pos = start_pos
                    chunk = min(chunk * 4, 4 * 1024 * 1024)
            if last_t is None and self.body_prefix:
                for m in _HASH_LINE_RE.finditer(self.body_prefix):
                    last_t = int(m.group(1))
            if first_t is None:
                first_t = 0
            if last_t is None:
                last_t = first_t
            self._min_time = first_t
            self._max_time = last_t

    def _scan_last_time_full(self, fh):
        fh.seek(self.body_offset)
        last_t = None
        in_comment = False

        def feed(text):
            nonlocal last_t, in_comment
            for tok in text.split():
                if in_comment:
                    if tok == "$end":
                        in_comment = False
                    continue
                if tok == "$comment":
                    in_comment = True
                    continue
                if tok.startswith("#") and len(tok) > 1 and tok[1:].isdigit():
                    last_t = int(tok[1:])

        if self.body_prefix:
            feed(self.body_prefix)
        for raw_line in fh:
            if not in_comment and raw_line.startswith(b"#"):
                s = raw_line.decode("utf-8", "replace").strip()
                if " " not in s and "\t" not in s and s[1:].isdigit():
                    last_t = int(s[1:])
                    continue
            if b"$" in raw_line or b"#" in raw_line or in_comment:
                feed(raw_line.decode("utf-8", "replace"))
        return last_t

    def min_time(self):
        self._scan_bounds()
        return self._min_time

    def max_time(self):
        self._scan_bounds()
        return self._max_time

    def load_changes(self, wanted_ids, stop_time=None):
        wanted = set(wanted_ids)
        data = dict((i, ([], [])) for i in wanted)
        if not wanted:
            return data
        cur_t = 0
        in_comment = False
        pending_val = None
        pending_kind = None

        def record(idcode, val):
            ts, vs = data[idcode]
            if ts and ts[-1] == cur_t:
                if len(ts) >= 2 and vs[-2] == val:
                    ts.pop()
                    vs.pop()
                else:
                    vs[-1] = val
            elif not vs or vs[-1] != val:
                ts.append(cur_t)
                vs.append(val)

        def feed_tokens(toks):
            nonlocal cur_t, in_comment, pending_val, pending_kind
            for tok in toks:
                if in_comment:
                    if tok == "$end":
                        in_comment = False
                    continue
                if pending_val is not None:
                    idcode = tok
                    if idcode in wanted:
                        val = _unescape_vcd_str(pending_val) if pending_kind == "s" else pending_val
                        record(idcode, val)
                    pending_val = None
                    pending_kind = None
                    continue
                c0 = tok[0]
                if c0 == "#":
                    if tok[1:].isdigit():
                        cur_t = int(tok[1:])
                        if stop_time is not None and cur_t > stop_time:
                            return True
                elif c0 == "$":
                    if tok == "$comment":
                        in_comment = True
                elif c0 in "01xXzZ":
                    idcode = tok[1:]
                    if idcode in wanted:
                        record(idcode, c0.lower())
                elif c0 in "bBrRsS":
                    pending_val = tok[1:]
                    pending_kind = c0.lower()
            return False

        try:
            fh = open(self.path, "rb")
        except OSError as ex:
            raise QError(EXIT_ENV, "cannot open VCD: %s (%s)" % (self.path, ex.strerror or ex))
        with fh:
            fh.seek(self.body_offset)
            if self.body_prefix:
                if feed_tokens(self.body_prefix.split()):
                    return data
            for raw_line in fh:
                line = raw_line.decode("utf-8", "replace").strip()
                if not line:
                    continue
                if in_comment or pending_val is not None:
                    if feed_tokens(line.split()):
                        break
                    continue
                c0 = line[0]
                if c0 == "#":
                    if " " not in line and "\t" not in line and line[1:].isdigit():
                        cur_t = int(line[1:])
                        if stop_time is not None and cur_t > stop_time:
                            break
                        continue
                    if feed_tokens(line.split()):
                        break
                elif c0 in "01xXzZ":
                    if " " not in line and "\t" not in line:
                        idcode = line[1:]
                        if idcode in wanted:
                            record(idcode, c0.lower())
                        continue
                    if feed_tokens(line.split()):
                        break
                elif c0 in "bBrRsS":
                    parts = line.split()
                    if len(parts) == 2:
                        idcode = parts[1]
                        if idcode in wanted:
                            raw_v = parts[0][1:]
                            if c0 in "sS":
                                raw_v = _unescape_vcd_str(raw_v)
                            record(idcode, raw_v)
                        continue
                    if feed_tokens(parts):
                        break
                elif c0 == "$":
                    if line in ("$dumpvars", "$end", "$dumpoff", "$dumpon", "$dumpall"):
                        continue
                    if feed_tokens(line.split()):
                        break
                else:
                    if feed_tokens(line.split()):
                        break
        return data


def iter_scopes(vcd, root, depth):
    def walk(sc, d):
        yield sc
        if depth is not None and d >= depth:
            return
        for c in sc.children.values():
            for x in walk(c, d + 1):
                yield x

    tops = [root] if root is not None else list(vcd.top_scopes.values())
    for top in tops:
        for x in walk(top, 0):
            yield x


def die_not_found(vcd, name, what="signal"):
    pool = list(vcd.vars_by_name.keys()) if what == "signal" else list(vcd.scopes_by_name.keys())
    near = difflib.get_close_matches(name, pool, n=5, cutoff=0.5)
    raise QError(EXIT_NOT_FOUND, "%s not found: %s" % (what, name), near=near)


def open_scope(vcd, name):
    sc = vcd.scopes_by_name.get(name)
    if sc is None:
        die_not_found(vcd, name, "scope")
    return sc


def resolve_sig(vcd, name):
    m = _SEL_RE.match(name)
    if m:
        var = vcd.vars_by_name.get(m.group(1))
        if var is not None and var.kind == "vec" and var.width > 1:
            msb = int(m.group(2))
            lsb = int(m.group(3)) if m.group(3) is not None else msb
            return Sig(var, name, (msb, lsb))
    var = vcd.vars_by_name.get(name)
    return Sig(var, name) if var is not None else None


def open_sig(vcd, name):
    s = resolve_sig(vcd, name)
    if s is None:
        die_not_found(vcd, name, "signal")
    return s


def scope_sigs(vcd, root, depth):
    for sc in iter_scopes(vcd, root, depth):
        for var in sc.sigs:
            yield Sig(var, var.full_name)


def value_at(sig, data, t):
    ts, vs = data[sig.var.idcode]
    i = bisect.bisect_right(ts, t) - 1
    if i < 0:
        return None
    return sig.normalize(vs[i])


def iter_changes(sig, data, b, e):
    ts, vs = data[sig.var.idcode]
    i = bisect.bisect_right(ts, b) - 1
    prev = None
    if i >= 0:
        prev = sig.normalize(vs[i])
        yield b, prev
    j = i + 1
    while j < len(ts) and ts[j] <= e:
        v = sig.normalize(vs[j])
        if prev is None or v != prev:
            yield ts[j], v
            prev = v
        j += 1


def x_since(sig, data, t):
    ts, vs = data[sig.var.idcode]
    i = bisect.bisect_right(ts, t) - 1
    if i < 0:
        return None
    if not has_x(sig.normalize(vs[i])):
        return None
    since = ts[i]
    while i > 0:
        i -= 1
        if has_x(sig.normalize(vs[i])):
            since = ts[i]
        else:
            break
    return since


def last_change(sig, data, end):
    ts, vs = data[sig.var.idcode]
    i = bisect.bisect_right(ts, end) - 1
    if i < 0:
        return None
    return ts[i], sig.normalize(vs[i])


class VcdEdges(object):
    def __init__(self, clk_sig, data):
        self.sig = clk_sig
        self._rising = []
        ts, vs = data[clk_sig.var.idcode]
        prev = None
        for t, raw in zip(ts, vs):
            v = clk_sig.normalize(raw)
            if prev == "0" and v == "1":
                self._rising.append(t)
            prev = v

    def edge(self, x, n):
        if n > 0:
            idx = bisect.bisect_right(self._rising, x)
            target = idx + n - 1
            if target < len(self._rising):
                return self._rising[target]
            raise core.EdgeShort(len(self._rising) - idx, x, n)
        idx = bisect.bisect_left(self._rising, x)
        target = idx + n
        if target >= 0:
            return self._rising[target]
        raise core.EdgeShort(idx, x, n)

    def rising(self, b, e):
        lo = bisect.bisect_left(self._rising, b)
        hi = bisect.bisect_right(self._rising, e)
        return self._rising[lo:hi]


def _cwd():
    return os.environ.get("VCDQ_CWD", os.getcwd())


def vcd_comment(vcd, clk, a):
    path = os.path.join(_cwd(), a.vcd)
    core.comment(
        "vcd %s scale %s begin %s end %s"
        % (os.path.abspath(path), re.sub(r"\s+", "", clk.text), clk.fmt(vcd.min_time()), clk.fmt(vcd.max_time()))
    )


def cmd_info(vcd, clk, a):
    b, e = vcd.min_time(), vcd.max_time()
    rows = [
        ["file", core.rel_path(vcd.name(), _cwd())],
        ["unit", clk.text],
        ["begin", clk.fmt(b)],
        ["end", clk.fmt(e)],
    ]
    rows += [["top", s.full_name] for s in vcd.top_scopes.values()]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


def cmd_scopes(vcd, clk, a):
    root = open_scope(vcd, a.scope) if a.scope else None
    emit(
        ["scope", "module"],
        ([s.full_name, s.kind or ""] for s in iter_scopes(vcd, root, a.depth)),
        a.max,
    )


def cmd_sigs(vcd, clk, a):
    root = open_scope(vcd, a.scope)
    if a.grep and a.re:
        raise QError(EXIT_USAGE, "give --grep TEXT or --re REGEX, not both", usage=True)
    try:
        pat = re.compile(a.re) if a.re else None
    except re.error as ex:
        raise QError(EXIT_USAGE, "bad --re: %s" % ex)

    def rows():
        for sc in iter_scopes(vcd, root, a.depth):
            for var in sc.sigs:
                n = var.full_name
                if (a.grep is None or a.grep in n) and (pat is None or pat.search(n)):
                    yield [n, var.width]

    emit(["signal", "width"], rows(), a.max)


def cmd_value(vcd, clk, a):
    core.need_at(a)
    sigs = [open_sig(vcd, n) for n in a.items]
    clk_sig = open_sig(vcd, a.clk) if a.clk else None
    ids = [s.var.idcode for s in sigs] + ([clk_sig.var.idcode] if clk_sig else [])
    if clk_sig is None:
        t = core.times(vcd, clk, a, None).anchor
        data = vcd.load_changes(ids, stop_time=t)
    else:
        data = vcd.load_changes(ids)
        cs = VcdEdges(clk_sig, data)
        t = core.times(vcd, clk, a, cs).anchor
    vcd_comment(vcd, clk, a)
    core.anchor_comment(clk, t, a)
    emit(["signal", "value"], ([s.name, fmt_val(value_at(s, data, t) or "", a.radix)] for s in sigs), a.max)


def cmd_changes(vcd, clk, a):
    sigs = [open_sig(vcd, n) for n in a.sigs]
    clk_sig = open_sig(vcd, a.clk) if a.clk else None
    ids = [s.var.idcode for s in sigs] + ([clk_sig.var.idcode] if clk_sig else [])
    if clk_sig is None:
        anchor, b, e = core.times(vcd, clk, a, None)
        data = vcd.load_changes(ids, stop_time=e)
        cs = None
    else:
        data = vcd.load_changes(ids)
        cs = VcdEdges(clk_sig, data)
        anchor, b, e = core.times(vcd, clk, a, cs)
    vcd_comment(vcd, clk, a)
    rel = core.window_rel(clk, a, anchor, cs, b, e)
    if len(sigs) == 1:
        rows = (rel.tcells(t) + [fmt_val(v, a.radix)] for t, v in iter_changes(sigs[0], data, b, e))
        emit(rel.cols("time") + ["value"], rows, a.max, none_in(b, e, clk))
        return
    merged = sorted(
        ((t, i, n, v) for i, (n, s) in enumerate(zip(a.sigs, sigs)) for t, v in iter_changes(s, data, b, e)),
        key=lambda x: (x[0], x[1]),
    )
    emit(
        rel.cols("time") + ["signal", "value"],
        (rel.tcells(t) + [n, fmt_val(v, a.radix)] for t, _, n, v in merged),
        a.max,
        none_in(b, e, clk),
    )


def cmd_sample(vcd, clk, a):
    core.need_clk(a)
    clk_sig = open_sig(vcd, a.clk)
    sigs = [open_sig(vcd, n) for n in a.sigs]
    when = When(a.when) if a.when else None
    wsigs = dict((n, open_sig(vcd, n)) for n in (when.names if when else []))
    ids = [clk_sig.var.idcode] + [s.var.idcode for s in sigs] + [s.var.idcode for s in wsigs.values()]
    data = vcd.load_changes(ids)
    clock = VcdEdges(clk_sig, data)
    anchor, b, e = core.times(vcd, clk, a, clock)
    vcd_comment(vcd, clk, a)
    rel = core.window_rel(clk, a, anchor, clock, b, e)

    def rows():
        for idx, t in enumerate(clock.rising(b, e)):
            ts = t if a.post else max(t - 1, 0)
            if when is not None:
                env = dict((n, value_at(s, data, ts)) for n, s in wsigs.items())
                if not when.eval(env):
                    continue
            yield [idx] + rel.tcells(t) + [
                fmt_val(value_at(s, data, ts) or "", a.radix) for s in sigs
            ]

    emit(["edge"] + rel.cols("time") + [s.name for s in sigs], rows(), a.max, none_in(b, e, clk))


def cmd_find(vcd, clk, a):
    if (a.eq is None) == (not a.x):
        raise QError(EXIT_USAGE, "give exactly one of --eq V or --x", usage=True)
    s = open_sig(vcd, a.sig)
    clk_sig = open_sig(vcd, a.clk) if a.clk else None
    num = core.parse_number(a.eq, "eq") if a.eq is not None else None
    ids = [s.var.idcode] + ([clk_sig.var.idcode] if clk_sig else [])
    if clk_sig is None:
        anchor, b, e = core.times(vcd, clk, a, None)
        data = vcd.load_changes(ids, stop_time=e)
        cs = None
    else:
        data = vcd.load_changes(ids)
        cs = VcdEdges(clk_sig, data)
        anchor, b, e = core.times(vcd, clk, a, cs)
    rel = core.window_rel(clk, a, anchor, cs, b, e)

    def rows():
        for t, v in iter_changes(s, data, b, e):
            if a.x:
                hit = has_x(v)
            else:
                hit = (
                    (num is not None and to_int(str(v)) == num)
                    or a.eq in (fmt_val(v), fmt_val(v, "bin"))
                )
            if hit:
                yield rel.tcells(t) + [fmt_val(v, a.radix)]
                if not a.all:
                    return

    emit(rel.cols("time") + ["value"], rows(), a.max, none_in(b, e, clk))


def cmd_xscan(vcd, clk, a):
    root = open_scope(vcd, a.scope)
    core.need_at(a)
    clk_sig = open_sig(vcd, a.clk) if a.clk else None
    sigs = [s for s in scope_sigs(vcd, root, a.depth) if s.var.kind == "vec"]
    ids = [s.var.idcode for s in sigs] + ([clk_sig.var.idcode] if clk_sig else [])
    if clk_sig is None:
        t = core.times(vcd, clk, a, None).anchor
        data = vcd.load_changes(ids, stop_time=t)
        cs = None
    else:
        data = vcd.load_changes(ids)
        cs = VcdEdges(clk_sig, data)
        t = core.times(vcd, clk, a, cs).anchor
    core.anchor_comment(clk, t, a)
    found = []
    for s in sigs:
        xs = x_since(s, data, t)
        if xs is not None:
            found.append((xs, s.name, value_at(s, data, t)))
    found.sort()
    rel = core.Rel(clk, a, t, cs, found[0][0] if found else t, t)
    emit(
        ["signal"] + rel.cols("x_since") + ["value"],
        ([n] + rel.tcells(xs) + [fmt_val(v, a.radix)] for xs, n, v in found),
        a.max,
    )


def cmd_last_activity(vcd, clk, a):
    root = open_scope(vcd, a.scope)
    clk_sig = open_sig(vcd, a.clk) if a.clk else None
    sigs = list(scope_sigs(vcd, root, a.depth))
    ids = [s.var.idcode for s in sigs] + ([clk_sig.var.idcode] if clk_sig else [])
    if clk_sig is None:
        end = core.times(vcd, clk, a, None).anchor if a.at else vcd.max_time()
        data = vcd.load_changes(ids, stop_time=end)
        cs = None
    else:
        data = vcd.load_changes(ids)
        cs = VcdEdges(clk_sig, data)
        end = core.times(vcd, clk, a, cs).anchor if a.at else vcd.max_time()
    core.anchor_comment(clk, end, a)
    found = []
    for s in sigs:
        lc = last_change(s, data, end)
        if lc is not None:
            found.append((lc[0], s.name, lc[1]))
    found.sort()
    rel = core.Rel(clk, a, end, cs, found[0][0] if found else end, end)
    emit(
        ["signal"] + rel.cols("last_change") + ["value"],
        ([n] + rel.tcells(t) + [fmt_val(v, a.radix)] for t, n, v in found),
        a.max,
    )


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
}


def prog_name():
    return os.environ.get("VCDQ_PROG") or "vcdq"


def _run(argv):
    a = parse_argv(argv)
    if not getattr(a, "cmd", None):
        build_parser().print_help()
        return 1
    path = os.path.join(_cwd(), a.vcd)
    if not os.path.isfile(path):
        raise QError(EXIT_USAGE, "no such VCD: %s" % path)
    vcd = VcdFile(path)
    clk = Clock(vcd.timescale)
    CMDS[a.cmd](vcd, clk, a)
    return 0


def main(argv):
    return core.run_main(argv, _run, "vcdq", USAGE, prog_name(), "VCDQ_DEBUG")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
