#!/usr/bin/env python3
"""objq -- SystemVerilog class object fields from an FSDB, no license needed.

The objects a simulation dumped ($fsdbDumpClassObjectByFile, UVM COMPWAVE)
are read by fsdbobj, a small FsdbReader program built on first use (g++ and
Verdi's FsdbReader; no license). One fsdbobj process serves a whole command.
Always run through the `objq` wrapper, which picks the Python.

Names: my_sb@1.match_cnt (class and creation index), pa::item@1.v when two
packages hold an item@1, or the UVM path uvm_test_top.env.sb.match_cnt;
inherited fields with or without super.; value follows handle fields
(my_sb@1.last.addr). RTL signals are fsdbq's: a name starting at an RTL top
scope exits 1 with the fsdbq command. The one RTL name objq reads is --clk,
a 1-bit clock (tb_top.clk) whose rising edges fsdbobj counts: sample rows,
cyc terms (@T+2cyc, -b -5cyc) and the rel column.

Output and times as in fsdbq: TSV with a header row, every time with its
unit (25000ps), every value with its width (32'h00000002), '-' for an empty
cell, '(none)' or '(none in <b>..<e>)' for no rows, '# note:' lines before
the header. Time arguments need a unit (only 0 may be bare); @T stands
anywhere. Exit codes: 0 ok (also when nothing matched), 1 the command is
written wrong (stderr says how to fix it; a try: line is the corrected
command), 2 a name is not in the FSDB, 3 fsdbobj cannot be built or run,
4 the FSDB cannot be opened, or an internal error (OBJQ_DEBUG=1: details).
"""

import argparse
import bisect
import collections
import difflib
import os
import re
import signal
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:  # loaded by path (the MCP server), not run as a script
    sys.path.insert(0, HERE)
from fsdbobj_client import FsdbOpenError, Helper, ObjUnavailable  # puts fsdbq_core on the path

import fsdbq_core as core  # noqa: E402
from fsdbq_core import EXIT_ENV, EXIT_NO_DEP, EXIT_NOT_FOUND, EXIT_USAGE, QError, emit  # noqa: E402

# ---------------------------------------------------------------- command line

USAGE = {
    "info": "objq info FSDB",
    "list": "objq list FSDB [--class TEXT] [--grep TEXT] [-b T] [-e T] [--clk C] [--bin] [--max N]",
    "fields": "objq fields FSDB OBJ @T [--clk C] [--bin] [--max N]",
    "value": "objq value FSDB NAME... @T [--clk C] [--bin] [--max N]",
    "changes": "objq changes FSDB NAME... [@T] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "find": "objq find FSDB NAME (--eq V | --x) [@T] [--all] [-b T] [-e T] [--clk C] "
    "[--rel cyc|time|none] [--bin] [--max N]",
    "sample": "objq sample FSDB --clk C NAME... [@T] [--post] [--when EXPR] [-b T] [-e T] "
    "[--rel cyc|time|none] [--bin] [--max N]",
    "writers": "objq writers FSDB NAME [--kdb DIR] [--max N]",
}

EXAMPLES = {  # what -h ends with; test_objq_unit parses each
    "info": ["objq info F"],
    "list": ["objq list F --class my_item", "objq list F --grep env.sb"],
    "fields": ["objq fields F my_sb@1 @25000ps", "objq fields F uvm_test_top.env.sb @25000ps"],
    "value": [
        "objq value F my_sb@1.match_cnt uvm_test_top.env.sb.m_name @25000ps",
        "objq value F my_sb@1.last.addr @25000ps",
    ],
    "changes": [
        "objq changes F my_sb@1.match_cnt -b 10ns -e 40ns",
        "objq changes F my_sb@1.match_cnt @25000ps -b -2cyc -e +2cyc --clk tb_top.clk",
    ],
    "find": ["objq find F my_sb@1.match_cnt --eq 3", "objq find F my_item@3.data --eq \"32'h66\" --all"],
    "sample": [
        "objq sample F --clk tb_top.clk my_sb@1.match_cnt -e 40ns",
        "objq sample F --clk tb_top.clk --when 'my_sb@1.match_cnt == 3' my_item@3.data",
    ],
    "writers": ["objq writers F my_sb@1.match_cnt", "objq writers F uvm_test_top.env.sb.match_cnt"],
}

# Every column (or key) each command can print.
COLS = {
    "info": ["file", "unit", "begin", "end", "top"],
    "list": ["object", "class", "uvm_path", "born", "fields"],
    "fields": ["field", "width", "value"],
    "value": ["signal", "value"],
    "changes": ["time", "rel", "signal", "value"],
    "find": ["time", "rel", "value"],
    "sample": ["edge", "time", "rel"],
    "writers": ["class", "method", "file:line", "statement"],
}

# Options fsdbq has too: defaults and help as in fsdbq_core.build_parser (--clk's help
# without fsdbq's default from the design).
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
        prog="objq",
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
        sp.add_argument("fsdb", help="FSDB file")
        for o in opts:
            kw = dict(_OPTS[o])
            if o in required:
                kw["required"] = True
            sp.add_argument(o, **kw)
        return sp

    add("info", "time unit, begin, end, RTL tops", [])
    sp = add("list", "class objects: object, class, uvm_path, born, fields",
             ["-b", "-e", "--clk", "--max", "--bin"])
    sp.add_argument("--class", dest="cls", help="substring of the class scope")
    sp.add_argument("--grep", help="substring of the object name or UVM path")
    sp = add("fields", "one object's fields at @T", ["--at", "--clk", "--max", "--bin"])
    sp.add_argument("obj", metavar="OBJ", help="class object name or UVM path")
    sp = add("value", "field values at one time: NAME... @T", ["--at", "--clk", "--max", "--bin"])
    sp.add_argument("sigs", nargs="+", metavar="NAME")
    wopts = ["-b", "-e", "--at", "--clk", "--rel", "--max", "--bin"]
    sp = add("changes", "changes of one or more fields", wopts)
    sp.add_argument("sigs", nargs="+", metavar="NAME")
    sp = add("find", "first (or --all) time NAME == V or has X", wopts)
    sp.add_argument("sig", metavar="NAME")
    sp.add_argument("--eq", help="hex value (5a), enum literal (RUN), or a value as printed")
    sp.add_argument("--x", action="store_true", help="value contains x/z")
    sp.add_argument("--all", action="store_true")
    sp = add("sample", "per-rising-edge table (value just BEFORE the edge)", wopts, **{"--clk": True})
    sp.add_argument("--post", action="store_true", help="value just after the edge")
    sp.add_argument("--when", help="keep edges where expr holds, e.g. 'a.valid && a.ready'")
    sp.add_argument("sigs", nargs="+", metavar="NAME")
    sp = add("writers", "class-method statements that write a field, along the base classes (from slang)", ["--max"])
    sp.add_argument("sig", metavar="NAME", help="field of an object")
    sp.add_argument("--kdb", help="simv.daidir of the compile (default: next to the FSDB)")
    return p


def parse_argv(argv):
    """argv (without the program name) -> Namespace with .cmd; QError (exit 1)."""
    return core.parse_argv(argv, description=__doc__, build=build_parser)


# ---------------------------------------------------------------- class objects
#
# An object's canonical name is its FSDB name (my_sb@1), or <pkg>::<name> when
# that name occurs in more than one package (pa::item@1, pb::item@1); <pkg> is
# the first part of the class scope ($unit, pa, uvm_pkg). Should that still
# clash (pa.item and pa.outer.item), a longer scope prefix is used.

Obj = collections.namedtuple("Obj", "name cls pkg nfields")  # name as in the FSDB
Field = collections.namedtuple("Field", "idcode kind width enums")  # kind: vec/string/handle/real


def _obj_forms(name, cls):
    """Canonical-name candidates for object name of class scope cls,
    shortest first: item@1, the class's enclosing scopes (pa::item@1,
    pa::outer::item@1), then the full class scope (pa::outer::item::item@1),
    which no other object shares."""
    parts = cls.split(".")
    forms = [name, "::".join(parts[:-1] + [name]), "::".join(parts + [name])]
    return list(collections.OrderedDict.fromkeys(forms))


class ObjIndex(object):
    """The class objects of the FSDB (one `objects` request, on first use) and
    the fields of the objects named so far (`index`, cached)."""

    def __init__(self, helper):
        self.helper = helper
        self._objects = None
        self._alias = None  # spelling -> [canonical names]
        self._canon = None  # (FSDB name, class) -> canonical name
        self._fields = {}  # canonical name -> OrderedDict field -> Field
        self._uvm = None

    @property
    def objects(self):
        """OrderedDict canonical name -> Obj, in FSDB order."""
        self._load()
        return self._objects

    def _load(self):
        if self._objects is not None:
            return
        found = collections.OrderedDict()  # (FSDB name, class) -> nfields
        for r in self.helper.objects():
            found.setdefault((r.name, r.cls), r.nfields)
        classes = collections.defaultdict(list)  # FSDB name -> class scopes
        for name, cls in found:
            classes[name].append(cls)
        self._objects = collections.OrderedDict()
        self._alias = collections.defaultdict(list)
        self._canon = {}
        for (name, cls), n in found.items():
            forms = _obj_forms(name, cls)
            taken = set(x for c in classes[name] if c != cls for x in _obj_forms(name, c))
            canon = next((x for x in forms if x not in taken), forms[-1])
            pkg = cls.split(".", 1)[0]
            self._objects[canon] = Obj(name, cls, pkg, n)
            self._canon[(name, cls)] = canon
            for x in collections.OrderedDict.fromkeys(forms + ["%s::%s" % (pkg, name)]):
                self._alias[x].append(canon)

    def canon_of(self, name, cls):
        """Canonical name of the object FSDB name, class scope cls, or None."""
        self._load()
        return self._canon.get((name, cls))

    def lookup(self, text):
        """Object name in any spelling (_obj_forms) -> canonical name, or
        None. A spelling shared by several objects (a bare name held in two
        packages) is an error (EXIT_NOT_FOUND)."""
        if text in self.objects:
            return text
        hits = self._alias.get(text, [])
        if len(hits) > 1:
            raise QError(EXIT_NOT_FOUND, "ambiguous object %s: %s" % (text, " ".join(hits)), near=hits)
        return hits[0] if hits else None

    def canon(self, handle):
        """Handle value ($unit::my_item@2, uvm_pkg.uvm_domain@2; null or
        empty) -> canonical name."""
        if handle in ("", "null"):
            return "null"
        self._load()
        hits = self._alias.get(handle, [])
        if not hits and "." in handle:  # <pkg>.<name>: as <pkg>::<name>
            hits = self._alias.get(handle.replace(".", "::", 1), [])
        return hits[0] if len(hits) == 1 else handle

    def load(self, canons):
        """Read the fields of the objects canons that are not cached yet, with
        one index request."""
        need = [c for c in collections.OrderedDict.fromkeys(canons) if c not in self._fields]
        if not need:
            return
        names = collections.OrderedDict.fromkeys(self.objects[c].name for c in need)
        got = collections.OrderedDict()  # canonical name -> fields
        for r in self.helper.index(list(names)):
            c = self.canon_of(r.obj, r.cls)
            if c is None:
                continue
            fields = got.setdefault(c, collections.OrderedDict())
            if r.field not in fields:
                fields[r.field] = Field(r.idcode, r.kind, r.width, {})
        ids = list(collections.OrderedDict.fromkeys(
            f.idcode for fields in got.values() for f in fields.values()))
        enum_map = self.helper.enums(ids) if ids else {}
        for fields in got.values():
            for name, fld in list(fields.items()):
                if fld.idcode in enum_map:
                    fields[name] = fld._replace(enums=enum_map[fld.idcode])
        for c in need:
            got.setdefault(c, collections.OrderedDict())
        for c, fields in got.items():
            self._fields.setdefault(c, fields)

    def fields(self, canon):
        """OrderedDict field name -> Field of object canon, in index order."""
        self.load([canon])
        return self._fields[canon]

    def field(self, canon, name):
        """Field of object canon named name, else the one named
        super.[super. ...]name with the fewest super. prefixes; None if
        there is none."""
        fields = self.fields(canon)
        fld = fields.get(name)
        if fld is not None:
            return fld
        best = None
        for key, fld in fields.items():
            depth = 0
            while key.startswith("super."):
                key, depth = key[6:], depth + 1
            if key == name and (best is None or depth < best[0]):
                best = (depth, fld)
        return best[1] if best else None

    def uvm_paths(self):
        """UVM path -> canonical name, for objects with m_name and m_parent
        fields (uvm_component): in UVM 1.2 the last m_name is the full path."""
        if self._uvm is None:
            self._uvm = {}
            for u in self.helper.uvm():
                c = self.canon_of(u.obj, u.cls)
                if c is not None:
                    self._uvm.setdefault(u.path, c)
        return self._uvm


class Ctx(object):
    """What a command works with: the helper, its FSDB's Info, the time unit
    (core.Clock) and the ObjIndex. min_time/max_time make it the FSDB that
    core.times takes."""

    def __init__(self, helper, info, clk, idx):
        self.helper = helper
        self.info = info
        self.clk = clk
        self.idx = idx

    def min_time(self):
        return self.info.begin

    def max_time(self):
        return self.info.end


class HelperEdges(object):
    """Rising edges (0 -> 1; x -> 1 is none) of the --clk signal, counted by
    fsdbobj: the edges object core.times and core.Rel take."""

    def __init__(self, helper, idcode):
        self.helper = helper
        self.idcode = idcode

    def edge(self, x, n):
        """The nth rising edge strictly after tick x (n > 0), or the |n|th
        strictly before it (n < 0); core.EdgeShort when there are fewer."""
        return self.helper.edge(self.idcode, x, n)

    def rising(self, b, e):
        """The rising edges in [b, e]."""
        return self.helper.rising(self.idcode, b, e)


def clock_edges(ctx, a):
    """HelperEdges of --clk, None without it. --clk is a 1-bit RTL signal
    (fsdbobj knows it from the start: _run passes it as --sig): a class
    object field, a wider signal or a real or string variable exits 1, a
    name not in the FSDB 2."""
    name = getattr(a, "clk", None)
    if not name:
        return None
    if re.search(r"@\d+\.", name):
        raise QError(EXIT_USAGE, "--clk must be an RTL clock, not a class object field: %s" % name)
    sig = ctx.helper.sig(name)
    if sig is None:
        raise QError(EXIT_NOT_FOUND, "signal not found: %s" % name)
    if sig.kind != "vec" or sig.width != 1:
        what = "%d bits" % sig.width if sig.kind == "vec" else "a %s variable" % sig.kind
        raise QError(EXIT_USAGE, "--clk must be a 1-bit signal: %s is %s" % (name, what))
    return HelperEdges(ctx.helper, sig.idcode)


def _times(ctx, a, window):
    """core.times for a's @T (and -b/-e when window); cyc terms count the
    rising edges of --clk."""
    return core.times(ctx, ctx.clk, a, clock_edges(ctx, a), window=window)


def dumpoff_note(ctx, b=None, e=None, t=None):
    """# note: for each dump-off range covering t, or overlapping [b, e]."""
    for db, de in getattr(ctx.helper, "dumpoff", []):
        if t is not None:
            hit = db <= t < de
        else:
            hit = db <= e and de >= b
        if hit:
            core.note("dump off %s..%s: values are not recorded there"
                      % (ctx.clk.fmt(db), ctx.clk.fmt(de)))


def _window(ctx, a):
    """(edges, b, e, rel) of a window command: the clock_edges, the -b/-e
    window (relative to @T when signed) and the rel column; '# at' (and the
    note that @T only sets rel) when @T is given."""
    edges = clock_edges(ctx, a)
    anchor, b, e = core.times(ctx, ctx.clk, a, edges, window=True)
    dumpoff_note(ctx, b, e)
    return edges, b, e, core.window_rel(ctx.clk, a, anchor, edges, b, e)


def _shown(ctx, fld, v):
    """A value fsdbobj sent for field fld, as objq compares and prints it:
    bits (vec), canonical object name (handle), repr of the float (real, so
    it never reads as hex), or the text with fsdbobj's escapes kept (string:
    \\t, \\n and \\\\ keep a value on one TSV line). None stays None."""
    if v is not None and fld.kind == "handle":
        return ctx.idx.canon(v)
    if v is not None and fld.kind == "real":
        try:
            return repr(float(v))
        except ValueError:
            pass
    return v


def histories(ctx, flds, t0, t1):
    """idcode -> [(time, value)] of each field of flds over [t0, t1], read
    with one vc request: the value in effect at t0 (written at t0 or before),
    then each change; values as _shown. A field with no value by t0 (an
    object born later) starts at its first one, and has [] when it has none
    by t1."""
    ids = list(collections.OrderedDict.fromkeys(f.idcode for f in flds))
    hist = ctx.helper.vc(ids, t0, t1) if ids else {}
    kind = dict((f.idcode, f) for f in flds if f.kind in ("handle", "real"))
    for i, fld in kind.items():  # in place: a long history is held once
        h = hist.get(i, [])
        for k, (t, v) in enumerate(h):
            h[k] = (t, _shown(ctx, fld, v))
    return dict((f.idcode, hist.get(f.idcode, [])) for f in flds)


def values_at(ctx, flds, t):
    """idcode -> the value (as _shown) each field of flds holds at t (one vc
    request), or None before it has one (an object not born yet)."""
    return dict((i, h[-1][1] if h else None) for i, h in histories(ctx, flds, t, t).items())


def changes_from(hist, b):
    """(time, value) of each change in hist, a history read from b: the
    value in effect at b first, at b (an object born later: its first value,
    when it was written); writing the same value again is no change. A
    generator: a long history is not copied."""
    last = None
    for k, (t, v) in enumerate(hist):
        if not k or v != last:
            yield (max(t, b), v)
            last = v


def enum_name(fld, v):
    """The enum literal of vector value v, or None."""
    if not fld.enums or v is None or core.has_x(v):
        return None
    return fld.enums.get(str(v).lower())


def cell(fld, v, radix):
    """A value as printed: a vec with its width and radix (and enum literal),
    anything else as is."""
    if v is None:
        return ""
    if fld.kind != "vec":
        return v
    out = core.fmt_val(v, radix)
    name = enum_name(fld, v)
    return "%s(%s)" % (out, name) if name else out


# ---------------------------------------------------------------- names


def prog_name():
    """How the caller ran objq (try: lines start with it)."""
    return os.environ.get("OBJQ_PROG") or "objq"


def fsdbq_prog():
    """fsdbq as the caller would type it: beside objq in a flat tool
    directory (install-tools.sh), else ../fsdb-tool/fsdbq (the skills)."""
    d = os.path.dirname(prog_name())
    if not d:
        return "fsdbq"
    if os.path.isfile(os.path.join(HERE, "fsdbq")):
        return os.path.join(d, "fsdbq")
    return os.path.normpath(os.path.join(d, "..", "fsdb-tool", "fsdbq"))


def reject_rtl(ctx, names, argv, fsdbq_same=True):
    """names (every name the command reads) that start at an RTL top scope
    are fsdbq's: exit 1. When all of them do and fsdbq has the same command,
    try: the same arguments with fsdbq; RTL names mixed with object fields
    need two commands, and commands fsdbq does not have (fields, writers)
    get no try: line."""
    tops = set(t for t in ctx.info.tops if not t.startswith("$"))
    rtl = [n for n in names if n.split(".", 1)[0] in tops]
    if not rtl:
        return
    if len(rtl) < len(names):
        raise QError(EXIT_USAGE, "read RTL signals with fsdbq and class object fields with objq: %s" % rtl[0])
    tries = []
    if fsdbq_same:
        tries = [" ".join([core.shell_quote(fsdbq_prog())] + [core.shell_quote(w) for w in argv])]
    raise QError(EXIT_USAGE, "objq reads class object fields only: %s" % rtl[0], tries=tries)


def _obj_part(name):
    """The object a field name starts with, as far as it can be told: up to
    <object>@<n>, else all but the last part (a UVM path)."""
    m = re.match(r"^(.*?@\d+)(?:\.|$)", name)
    if m:
        return m.group(1)
    return name.rsplit(".", 1)[0]


def _need_objects(idx, name):
    if not idx.objects:
        raise QError(EXIT_NOT_FOUND, "object not found: %s (no class objects)" % name)


def split_name(idx, name):
    """[<pkg>::]<object>@<n>.<rest> or <uvm_path>.<rest> -> (canonical
    object name, rest); of the UVM paths prefixing name, the longest is
    taken. A name of no object exits 2 with close object names."""
    _need_objects(idx, _obj_part(name))
    for m in re.finditer(r"@\d+\.", name):
        canon = idx.lookup(name[: m.end() - 1])
        if canon is not None:
            return canon, name[m.end() :]
    paths = idx.uvm_paths()
    cut = len(name)
    while True:
        cut = name.rfind(".", 0, cut)
        if cut <= 0:
            break
        canon = paths.get(name[:cut])
        if canon is not None:
            return canon, name[cut + 1 :]
    if idx.lookup(name) is not None or name in paths:
        raise QError(EXIT_USAGE, "%s is an object: name one of its fields (objq fields lists them)" % name)
    part = _obj_part(name)
    near = difflib.get_close_matches(part, list(idx.objects) + list(paths), n=5, cutoff=0.5)
    raise QError(EXIT_NOT_FOUND, "object not found: %s" % part, near=near)


def _no_field(idx, name, canon, rest):
    """QError for name, whose rest names no field of object canon."""
    pre = name[: len(name) - len(rest)]
    near = difflib.get_close_matches(name, [pre + f for f in idx.fields(canon)], n=5, cutoff=0.5)
    return QError(EXIT_NOT_FOUND, "field not found: %s" % name, near=near)


def fields_of(idx, names):
    """[(canonical object, rest, Field or None)] for names, the fields of
    their objects loaded with one index request; None when rest names no
    field of the object (a handle chain, or a typo)."""
    hits = [split_name(idx, n) for n in names]
    idx.load([c for c, _ in hits])
    return [(c, rest, idx.field(c, rest)) for c, rest in hits]


def window_fields(idx, names):
    """The Field of each of names, for a command that reads histories: a
    handle chain (my_sb@1.last.addr) exits 1, a name of no field 2."""
    flds = []
    for n, (c, rest, fld) in zip(names, fields_of(idx, names)):
        if fld is None:
            hop = _handle_hop(idx, c, rest)
            if hop is not None:
                handle = n[: len(n) - len(hop[1]) - 1]
                raise QError(
                    EXIT_USAGE,
                    "handle dereference works only in value: %s (value FSDB %s @T names the object it"
                    " points to)" % (n, handle),
                )
            raise _no_field(idx, n, c, rest)
        flds.append(fld)
    return flds


def _handle_hop(idx, canon, rest):
    """rest = <handle field>.<more> -> (handle Field, more), taking the
    shortest field name that is a handle (field names may hold dots:
    super.m_parent); None if rest starts with no handle field."""
    i = rest.find(".")
    while i > 0:
        fld = idx.field(canon, rest[:i])
        if fld is not None and fld.kind == "handle":
            return fld, rest[i + 1 :]
        i = rest.find(".", i + 1)
    return None


def resolve_deref(ctx, name, canon, rest, t):
    """<object>.<handle>[.<handle>...].<field> at t -> (Field, label), each
    handle replaced by the object it points to at t. The label shows where
    name led: 'my_sb@1.last.addr (=my_item@2.addr)', or '... (=null)' with
    Field None when a handle is null. A handle to an object not in the FSDB,
    or a chain that ends in no field, exits 2."""
    idx = ctx.idx
    hops = 0
    while True:
        fld = idx.field(canon, rest) if hops else None
        if fld is not None:
            return fld, "%s (=%s.%s)" % (name, canon, rest)
        hop = _handle_hop(idx, canon, rest)
        if hop is None:
            raise _no_field(idx, name, canon, rest)
        hfld, rest = hop
        hops += 1
        target = values_at(ctx, [hfld], t)[hfld.idcode]
        if target in (None, "null"):
            return None, "%s (=null)" % name
        canon = idx.lookup(target)
        if canon is None:
            raise QError(
                EXIT_NOT_FOUND,
                "%s: object %s is not in the FSDB (dump with a higher +object_level)" % (name, target),
            )


def _find_obj(idx, text):
    """Object name (any spelling ObjIndex.lookup takes) or UVM path ->
    canonical name; not found exits EXIT_NOT_FOUND with near names."""
    canon = idx.lookup(text)
    if canon is None:
        canon = idx.uvm_paths().get(text)
    if canon is None:
        near = difflib.get_close_matches(text, list(idx.objects) + list(idx.uvm_paths()), n=5, cutoff=0.5)
        raise QError(EXIT_NOT_FOUND, "object not found: %s" % text, near=near)
    return canon


# ---------------------------------------------------------------- commands


def cmd_info(ctx, a):
    """File, time unit, begin, end and the RTL top scopes ($object_root and
    the like left out); no header, as fsdbq info."""
    clk = ctx.clk
    rows = [
        ["file", core.rel_path(os.path.join(os.getcwd(), a.fsdb), os.getcwd())],
        ["unit", clk.text],
        ["begin", clk.fmt(ctx.info.begin)],
        ["end", clk.fmt(ctx.info.end)],
    ]
    rows += [["top", t] for t in ctx.info.tops if not t.startswith("$")]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


def cmd_list(ctx, a):
    """The class objects (--class, --grep), or those born in -b/-e."""
    tw = _times(ctx, a, True)
    b = tw.b if a.b else None
    e = tw.e if a.e else None
    empty = core.none_in(tw.b, tw.e, ctx.clk) if a.b or a.e else "(none)"
    idx = ctx.idx
    if not idx.objects:
        core.note("no class objects in the FSDB: dump them with $fsdbDumpClassObjectByFile or UVM COMPWAVE")
        emit(COLS["list"], [], a.max, empty)
        return
    path_of = dict((c, p) for p, c in idx.uvm_paths().items())
    rows = []
    for o in ctx.helper.objects(a.cls, born=True):
        c = idx.canon_of(o.name, o.cls)
        if c is None:
            continue
        if a.grep is not None and a.grep not in c and a.grep not in path_of.get(c, ""):
            continue
        if (b is not None or e is not None) and (
            o.born is None or (b is not None and o.born < b) or (e is not None and o.born > e)
        ):
            continue
        born = ctx.clk.fmt(o.born) if o.born is not None else "-"
        rows.append([c, o.cls, path_of.get(c, "-"), born, o.nfields])
    if not rows and (a.cls or a.grep is not None or a.b or a.e):
        core.note("%d class objects in the FSDB, none matched" % len(idx.objects))
    emit(COLS["list"], rows, a.max, empty)


def _obj_fields(ctx, canon, t, radix):
    """[field, width, value at t] of one object: own fields first, then by
    the number of super. prefixes, index order within each level."""
    flds = ctx.idx.fields(canon)
    vals = values_at(ctx, list(flds.values()), t)
    rows = []
    for name, fld in flds.items():
        width = fld.width if fld.kind == "vec" else fld.kind
        rows.append([name, width, cell(fld, vals[fld.idcode], radix)])
    rows.sort(key=lambda r: len(re.match(r"(super\.)*", r[0]).group(0)))  # stable
    return rows


def cmd_fields(ctx, a):
    """One object's fields at @T."""
    reject_rtl(ctx, [a.obj], a.argv, False)
    core.need_at(a)
    _need_objects(ctx.idx, a.obj)
    t = _times(ctx, a, False).anchor
    dumpoff_note(ctx, t=t)
    core.anchor_comment(ctx.clk, t, a)
    canon = _find_obj(ctx.idx, a.obj)
    emit(COLS["fields"], _obj_fields(ctx, canon, t, a.radix), a.max)


def cmd_value(ctx, a):
    """Names resolve first, so the fields among them load with one index and
    one vc request; then handle chains (my_sb@1.last.addr) are followed at t."""
    reject_rtl(ctx, a.sigs, a.argv)
    core.need_at(a)
    t = _times(ctx, a, False).anchor
    dumpoff_note(ctx, t=t)
    core.anchor_comment(ctx.clk, t, a)
    hits = fields_of(ctx.idx, a.sigs)
    vals = values_at(ctx, [f for _, _, f in hits if f is not None], t)
    rows = []
    for n, (c, rest, fld) in zip(a.sigs, hits):
        if fld is not None:
            rows.append([n, cell(fld, vals[fld.idcode], a.radix)])
            continue
        fld, label = resolve_deref(ctx, n, c, rest, t)
        v = values_at(ctx, [fld], t)[fld.idcode] if fld is not None else None
        rows.append([label, cell(fld, v, a.radix)])
    emit(COLS["value"], rows, a.max)


def cmd_changes(ctx, a):
    """The changes of one or more fields in -b/-e (one vc request), as
    fsdbq changes: the value in effect at -b first; several fields merge by
    time, in argument order within one time."""
    reject_rtl(ctx, a.sigs, a.argv)
    flds = window_fields(ctx.idx, a.sigs)
    _, b, e, rel = _window(ctx, a)
    hist = histories(ctx, flds, b, e)
    empty = core.none_in(b, e, ctx.clk)
    # rows are made as emit prints (or counts) them: a long window holds no copy of them
    if len(flds) == 1:
        fld = flds[0]
        rows = (rel.tcells(t) + [cell(fld, v, a.radix)] for t, v in changes_from(hist[fld.idcode], b))
        emit(rel.cols("time") + ["value"], rows, a.max, empty)
        return
    merged = sorted(  # stable: glitches within one time keep their order
        ((t, i, v) for i, fld in enumerate(flds) for t, v in changes_from(hist[fld.idcode], b)),
        key=lambda x: x[:2],
    )
    rows = (rel.tcells(t) + [a.sigs[i], cell(flds[i], v, a.radix)] for t, i, v in merged)
    emit(rel.cols("time") + ["signal", "value"], rows, a.max, empty)


def cmd_find(ctx, a):
    """The first time (--all: each time) in -b/-e the field equals --eq V or
    holds x/z (--x), as fsdbq find; the value in effect at -b counts, at -b.
    Only a vector field holds x/z or takes V as a number: other fields
    (string, handle, real) compare V with the value as printed."""
    if (a.eq is None) == (not a.x):
        raise QError(EXIT_USAGE, "give exactly one of --eq V or --x", usage=True)
    reject_rtl(ctx, [a.sig], a.argv)
    fld = window_fields(ctx.idx, [a.sig])[0]
    _, b, e, rel = _window(ctx, a)
    vec = fld.kind == "vec"
    num = core.parse_number(a.eq, "eq") if a.eq is not None and vec else None

    def hit(v):
        if a.x:
            return vec and core.has_x(v)
        if num is not None and core.to_int(v) == num:
            return True
        if vec and enum_name(fld, v) == a.eq:
            return True
        return a.eq in (cell(fld, v, "hex"), cell(fld, v, "bin"))  # a value as printed

    rows = []
    for t, v in changes_from(histories(ctx, [fld], b, e)[fld.idcode], b):
        if hit(v):
            rows.append(rel.tcells(t) + [cell(fld, v, a.radix)])
            if not a.all:
                break
    emit(rel.cols("time") + ["value"], rows, a.max, core.none_in(b, e, ctx.clk))


def cmd_sample(ctx, a):
    """One row per rising edge of --clk in -b/-e, as fsdbq sample: each
    field's value just before the edge (--post: at it), only the edges where
    --when holds. The fields and the --when names are read with one vc
    request over [b-1, e]."""
    when = core.When(a.when) if a.when else None  # a syntax error exits before any lookup
    wnames = when.names if when else []
    reject_rtl(ctx, a.sigs + wnames, a.argv)
    flds = window_fields(ctx.idx, a.sigs + wnames)
    out, wflds = flds[: len(a.sigs)], flds[len(a.sigs) :]
    edges, b, e, rel = _window(ctx, a)
    hist = histories(ctx, flds, max(b - 1, 0), e)
    times = dict((i, [t for t, _ in h]) for i, h in hist.items())

    def at(fld, t):
        i = bisect.bisect_right(times[fld.idcode], t) - 1
        return hist[fld.idcode][i][1] if i >= 0 else None

    # rel cyc has read the edges of a window holding [b, e] already
    ticks = rel.edges if rel.mode == "cyc" else edges.rising(b, e)

    def rows():  # made as emit prints (or counts) them
        for n, t in enumerate(x for x in ticks if b <= x <= e):
            ts = t if a.post else max(t - 1, 0)
            if when is not None and not when.eval(dict((w, at(f, ts)) for w, f in zip(wnames, wflds))):
                continue
            yield [n] + rel.tcells(t) + [cell(f, at(f, ts), a.radix) for f in out]

    emit(["edge"] + rel.cols("time") + a.sigs, rows(), a.max, core.none_in(b, e, ctx.clk))


def cmd_writers(ctx, a):
    """Where a field changes: every assignment, ++/+= and queue method on it
    in the class's (and its base classes') methods, from slang's class index
    (license-free: slang_db is pure Python)."""
    import slang_db

    reject_rtl(ctx, [a.sig], a.argv, False)
    canon, rest = split_name(ctx.idx, a.sig)
    field = re.sub(r"^(super\.)+", "", rest)
    if not field or "." in field:
        raise QError(EXIT_USAGE, "writers takes one field of an object, not a handle chain: %s" % a.sig)
    cls = ctx.idx.objects[canon].cls
    daidir = os.path.join(os.getcwd(), a.kdb or os.path.join(os.path.dirname(a.fsdb), "simv.daidir"))
    try:
        ci = slang_db.load_classes(daidir)
    except slang_db.SlangUnavailable as ex:
        raise QError(EXIT_NO_DEP, "writers needs slang's class index: %s" % ex)
    if not ci.has_field(cls, field):
        if ctx.idx.field(canon, rest) is None:
            raise _no_field(ctx.idx, a.sig, canon, rest)
        raise QError(EXIT_NO_DEP, "class %s is not in slang's class index (its source is not in the compile, "
                     "or it extends a class slang could not read: set FSDBQ_UVM for UVM)" % cls)
    rows = [[c, m, core.rel_loc(loc, os.getcwd()), text] for c, m, loc, text in ci.writers(cls, field)]
    emit(COLS["writers"], rows, a.max)


CMDS = {
    "info": cmd_info,
    "list": cmd_list,
    "fields": cmd_fields,
    "value": cmd_value,
    "changes": cmd_changes,
    "find": cmd_find,
    "sample": cmd_sample,
    "writers": cmd_writers,
}


# ---------------------------------------------------------------- main

_LIVE = {}  # "helper": the Helper of the running command, for _on_signal
_SIGNALS = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)


class _Cancelled(BaseException):
    """TERM/HUP/INT before fsdbobj runs (while it is built, say)."""


def _on_signal(signum, frame):
    """TERM/HUP/INT (the objq wrapper forwards them; a cancelled MCP call
    sends one): end fsdbobj at once, even in the middle of a reply, and exit
    143 with nothing on stdout. Before fsdbobj runs, _Cancelled unwinds
    instead, so that a build in progress is killed on the way out. The first
    signal is the only one: a signal sent to the whole process group reaches
    objq.py twice (directly and from the wrapper), and a second run of this
    handler would interrupt the first, or the build's cleanup."""
    for s in _SIGNALS:
        signal.signal(s, signal.SIG_IGN)
    h = _LIVE.get("helper")
    if h is not None:
        h.abort()
        os._exit(143)
    raise _Cancelled()


def obj_unavailable(ex):
    """QError (EXIT_NO_DEP) for ObjUnavailable ex: its last line (the remedy,
    or which request failed) is the error; OBJQ_DEBUG=1 also prints the full
    diagnosis (compiler or helper output) first."""
    text = ex.text
    if os.environ.get("OBJQ_DEBUG") == "1":
        sys.stderr.write(text)
        sys.stderr.flush()
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return QError(EXIT_NO_DEP, lines[-1] if lines else ex.short)


def main(argv):
    """Run one command; return its exit code (core.run_main: stdout only on
    success, errors on stderr, OBJQ_DEBUG=1 adds an internal error's
    traceback; SystemExit, argparse -h, keeps what was printed)."""
    return core.run_main(argv, _run, "objq", USAGE, prog_name(), "OBJQ_DEBUG")


def _run(argv):
    a = parse_argv(argv)
    if not getattr(a, "cmd", None):
        build_parser(__doc__).print_help()
        return 1
    fn = CMDS[a.cmd]
    a.argv = argv
    path = os.path.join(os.getcwd(), a.fsdb)
    if not os.path.isfile(path):
        raise QError(EXIT_USAGE, "no such FSDB: %s" % path)
    try:
        # the --clk name goes to fsdbobj at start: it reads the tree only once
        helper = Helper(path, [a.clk] if getattr(a, "clk", None) else [])
        _LIVE["helper"] = helper
        try:
            info = helper.info()
            fn(Ctx(helper, info, core.Clock(info.unit), ObjIndex(helper)), a)
        finally:
            helper.close()
            _LIVE.pop("helper", None)
    except FsdbOpenError:
        raise QError(EXIT_ENV, "cannot open FSDB: %s" % path)
    except ObjUnavailable as ex:
        raise obj_unavailable(ex)
    return 0


if __name__ == "__main__":
    for _sig in _SIGNALS:
        signal.signal(_sig, _on_signal)
    try:
        rc = main(sys.argv[1:])
        sys.stdout.flush()
        sys.stderr.flush()
    except _Cancelled:
        rc = 143
    os._exit(rc)
