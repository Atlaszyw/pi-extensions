#!/usr/bin/env python3
"""slang_db -- the RTL connectivity fsdbq's tracing commands need (driver and
load statements, port connections), from slang instead of the Verdi KDB.

The slang command comes from the simv.daidir next to the FSDB: its vcs_rebuild
holds the exact vcs command line (files, -f lists, +define+, +incdir+), run in
the compile directory. slang dumps the elaborated design as JSON
(--ast-json); index_from_ast() keeps only what the tracing commands read, and
load() caches that index per daidir. Standard library only, Python 3.6+; no
pynpi, no license.
"""
import os
import re
import shlex
import shutil


class SlangUnavailable(Exception):
    """slang cannot give this design: str() is the reason, for a note or an
    exit-3 message."""


def _here(name):
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), name)


COMPAT = _here("vcs-compat.f")


def find_slang():
    """FSDBQ_SLANG, else slang on PATH, else ~/.local/bin/slang; None when
    none of them exists."""
    env = os.environ.get("FSDBQ_SLANG")
    if env:
        return env
    for d in os.environ.get("PATH", "").split(os.pathsep):
        p = os.path.join(d, "slang")
        if d and os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    p = os.path.expanduser("~/.local/bin/slang")
    if os.path.isfile(p) and os.access(p, os.X_OK):
        return p
    return None


def _vcs_args(daidir):
    """The vcs arguments from daidir/vcs_rebuild (without 'vcs' and 2>&1)."""
    path = os.path.join(daidir, "vcs_rebuild")
    try:
        with open(path) as fh:
            lines = fh.read().splitlines()
    except (IOError, OSError):
        raise SlangUnavailable("no vcs_rebuild in %s" % daidir)
    for ln in lines:
        if ln.startswith("vcs "):
            words = shlex.split(ln)
            return [w for w in words[1:] if w not in ("2>&1",)]
    raise SlangUnavailable("no vcs command in %s" % path)


def compile_dir(daidir):
    """Where vcs ran: the first 'cd' of daidir/.elabcomCmd, else the daidir's
    parent directory."""
    try:
        with open(os.path.join(daidir, ".elabcomCmd")) as fh:
            for ln in fh:
                if ln.startswith("cd "):
                    return ln[3:].strip()
    except (IOError, OSError):
        pass
    return os.path.dirname(os.path.abspath(daidir))


def build_command(daidir, tops, json_out, slang, compat, uvm=None):
    """(argv, cwd) of the slang run that dumps the design compiled into
    daidir, scoped to the FSDB's top scopes."""
    vcs = _vcs_args(daidir)
    argv = [slang, "-f", compat]
    if uvm and "-ntb_opts" in vcs:
        argv += ["+incdir+" + uvm, os.path.join(uvm, "uvm_pkg.sv")]
    argv += vcs
    argv += [
        "--single-unit", "--compat", "vcs", "-Wno-unknown-sys-name",
        "--ignore-unknown-modules", "--disable-instance-caching",
        "--error-limit", "0",
        "--ast-json", json_out, "--ast-json-source-info", "--ast-json-detailed-types",
    ]
    for t in tops:
        argv += ["--ast-json-scope", t]
    return argv, compile_dir(daidir)


# ---------------------------------------------------------------- index

_SCOPES = ("Instance", "GenerateBlock", "InstanceArray", "GenerateBlockArray")
_SIGNALS = ("Variable", "Net")
# symbols whose variables are locals, not instance-level signals
_LOCAL = ("StatementBlock", "Subroutine", "ProceduralBlock", "ClassType", "Package",
          "GenericClassDef", "CovergroupType", "Checker")
_SEL = ("ElementSelect", "RangeSelect")
_INC = ("Preincrement", "Postincrement", "Predecrement", "Postdecrement")


def base(name):
    """'a.g[3].mem[rd[1:0]]' -> 'a.g[3].mem': the trailing selects off."""
    while name.endswith("]"):
        depth = 0
        for i in range(len(name) - 1, -1, -1):
            if name[i] == "]":
                depth += 1
            elif name[i] == "[":
                depth -= 1
                if depth == 0:
                    break
        if i <= 0:
            break
        name = name[:i]
    return name


def _range_lower(r):
    """'[1:0]' -> 0, '[0:3]' -> 0, '[4]' -> 0."""
    nums = [int(x) for x in re.findall(r"-?\d+", r or "")]
    if len(nums) == 2:
        return min(nums)
    return 0


class Index(object):
    """Driver and load statements of every instance-level signal, port
    connections, from one slang AST. Rows are [kind, 'file:line',
    statement, reads] (kind data/ctrl/port; reads comma-joined), the shape
    fsdb_tool's stmt_rows gives for the KDB."""

    def __init__(self):
        self.names = set()
        self.pruned = set()
        self.files = set()
        self.notes = []
        self.errors = []
        self._drv = {}
        self._lds = {}
        self._ports = {}
        self._nb = set()

    # -- queries
    def _through(self, tab, name, seen):
        rows = []
        for r in tab.get(name, ()):
            if r not in rows:
                rows.append(r)
            if r[0] == "port":
                o = base(r[3])
                if o and o not in seen:
                    seen.add(o)
                    rows += [x for x in self._through(tab, o, seen) if x not in rows]
        return rows

    def drivers(self, name):
        n = base(name)
        return [list(r) for r in self._through(self._drv, n, set([n]))]

    def loads(self, name):
        n = base(name)
        return [list(r) for r in self._through(self._lds, n, set([n]))]

    def ports(self, inst):
        return dict(self._ports.get(inst, {}))

    def nonblocking(self, loc):
        return loc in self._nb

    # -- building
    def _add(self, tab, name, row):
        lst = tab.setdefault(name, [])
        row = tuple(row)
        if row not in lst:
            lst.append(row)

    def to_json(self):
        return {"version": 1, "names": sorted(self.names), "pruned": sorted(self.pruned),
                "files": sorted(self.files), "nb": sorted(self._nb),
                "drv": {k: [list(r) for r in v] for k, v in self._drv.items()},
                "lds": {k: [list(r) for r in v] for k, v in self._lds.items()},
                "ports": self._ports}

    @classmethod
    def from_json(cls, d):
        ix = cls()
        ix.names = set(d["names"])
        ix.pruned = set(d["pruned"])
        ix.files = set(d["files"])
        ix._nb = set(d["nb"])
        ix._drv = {k: [tuple(r) for r in v] for k, v in d["drv"].items()}
        ix._lds = {k: [tuple(r) for r in v] for k, v in d["lds"].items()}
        ix._ports = d["ports"]
        return ix


class _Builder(object):
    def __init__(self, cwd):
        self.cwd = cwd
        self.ix = Index()
        self.path = {}   # symbol addr -> full name
        self.src = {}

    # -- source text and locations
    def _file(self, f):
        p = os.path.realpath(os.path.join(self.cwd, f))
        self.ix.files.add(p)
        return p

    def loc(self, e):
        f = e.get("source_file_start", e.get("source_file"))
        ln = e.get("source_line_start", e.get("source_line"))
        return "%s:%s" % (self._file(f), ln) if f else ""

    def text(self, e):
        f = e.get("source_file_start") if isinstance(e, dict) else None
        if not f:
            return ""
        p = self._file(f)
        if p not in self.src:
            try:
                with open(p) as fh:
                    self.src[p] = fh.read().split("\n")
            except (IOError, OSError, UnicodeDecodeError):
                self.src[p] = []
        lines = self.src[p]
        l0, l1 = e["source_line_start"], e["source_line_end"]
        c0, c1 = e["source_column_start"], e["source_column_end"]
        if l0 > len(lines):
            return ""
        if l0 == l1:
            return lines[l0 - 1][c0 - 1:c1 - 1]
        return lines[l0 - 1][c0 - 1:].rstrip() + " ..."

    # -- pass 1: names
    def names(self, n, scope, local=False, parent=None, idx=None):
        if isinstance(n, list):
            for v in n:
                self.names(v, scope, local, parent)
            return
        if not isinstance(n, dict):
            return
        k = n.get("kind")
        if k == "GenerateBlock" and n.get("isUninstantiated"):
            return
        nm = n.get("name") or ""
        here = None
        if k in _SCOPES:
            if idx is not None:
                here = "%s[%s]" % (scope, idx)
            elif nm:
                here = scope + "." + nm if scope else nm
        if k in _LOCAL:
            local = True
        if "addr" in n and nm and (k in _SIGNALS or k in _SCOPES or k in ("Port", "Parameter")):
            full = here or (scope + "." + nm if scope else nm)
            if k not in ("Port", "Parameter"):
                self.path.setdefault(str(n["addr"]), full)
            if k in _SIGNALS and not local and scope:
                self.ix.names.add(full)
        sub = here if here is not None else scope
        if k == "InstanceArray":
            low = _range_lower(n.get("range"))
            for i, m in enumerate(x for x in n.get("members", []) if isinstance(x, dict) and x.get("kind") == "Instance"):
                self.names(m, sub, local, k, low + i)
            return
        if k == "GenerateBlockArray":
            var = (n.get("loopVariable") or " ").split(" ", 1)[1]
            pos = 0
            for m in n.get("members", []):
                if not (isinstance(m, dict) and m.get("kind") == "GenerateBlock"):
                    continue
                val = next((x.get("value") for x in m.get("members", [])
                            if x.get("kind") == "Parameter" and x.get("name") == var), None)
                self.names(m, sub, local, k, val if val is not None else m.get("constructIndex", pos))
                pos += 1
            return
        for key, v in n.items():
            if key in ("members", "body", "connections", "elements") or isinstance(v, (dict, list)):
                self.names(v, sub, local, k)

    # -- expressions
    def sym(self, e):
        a = (e.get("symbol") or "").split(" ", 1)[0]
        return self.path.get(a)

    def reads(self, e, out, side):
        """Signals e reads, as KDB writes them (selects keep their source
        text); signals inside select indexes go to side (loads only)."""
        if isinstance(e, list):
            for v in e:
                self.reads(v, out, side)
            return out
        if not isinstance(e, dict):
            return out
        k = e.get("kind")
        if k in ("NamedValue", "HierarchicalValue"):
            s = self.sym(e)
            if s and s not in out:
                out.append(s)
            return out
        if k in _SEL:
            b = e
            while isinstance(b, dict) and b.get("kind") in _SEL:
                self.reads([b.get("selector"), b.get("left"), b.get("right")], side, side)
                b = b.get("value")
            if isinstance(b, dict) and b.get("kind") in ("NamedValue", "HierarchicalValue") and self.sym(b):
                t = self.text(e)
                bt = self.text(b)
                r = self.sym(b) + (t[len(bt):] if t.startswith(bt) else "")
                if r not in out:
                    out.append(r)
                return out
            return self.reads(b, out, side)
        if k == "MemberAccess":
            return self.reads(e.get("value"), out, side)
        if k == "ConditionalOp":  # as the KDB lists them: both data arms, then the condition
            return self.reads([e.get("left"), e.get("right"), e.get("conditions")], out, side)
        for key, v in e.items():
            if isinstance(v, (dict, list)) and key != "type":
                self.reads(v, out, side)
        return out

    def targets(self, e, out, side):
        k = e.get("kind") if isinstance(e, dict) else None
        if k in ("NamedValue", "HierarchicalValue"):
            s = self.sym(e)
            if s and s not in out:
                out.append(s)
        elif k in _SEL:
            self.reads([e.get("selector"), e.get("left"), e.get("right")], side, side)
            self.targets(e.get("value"), out, side)
        elif k == "MemberAccess":
            self.targets(e.get("value"), out, side)
        elif k in ("Concatenation", "SimpleAssignmentPattern", "StructuredAssignmentPattern",
                   "ReplicatedAssignmentPattern"):
            for x in e.get("operands") or e.get("elements") or []:
                self.targets(x, out, side)
        return out

    # -- statements
    def assign(self, left, right, ctrl, ev, text, loc, nb=False, compound=False):
        lsel = []
        ts = self.targets(left, [], lsel)
        side = []
        rs = self.reads(right, [], side)
        if compound:
            rs = ts + [r for r in rs if r not in ts]
        if lsel:  # the written element's index: a control read of this write
            ctrl = ctrl + [("ctrl", loc, text, ",".join(lsel), tuple(lsel))]
        if nb:
            self.ix._nb.add(loc)
        csv = ",".join(rs)
        for t in ts:
            self.ix._add(self.ix._drv, t, ("data", loc, text, csv))
            for c in ctrl:
                self.ix._add(self.ix._drv, t, c)
        tcsv = ",".join(ts)
        for x in rs + [y for y in side if y not in rs]:
            self.ix._add(self.ix._lds, base(x), ("data", loc, text, tcsv))
        for c in ctrl:
            for x in c[4]:
                self.ix._add(self.ix._lds, base(x), ("ctrl", loc, text, tcsv))
        for x in ev:
            self.ix._add(self.ix._lds, base(x), ("ctrl", loc, text, tcsv))

    def cond_row(self, s, exprs, text):
        side = []
        cs = self.reads(exprs, [], side)
        loc = self.loc(s)
        for x in cs + [y for y in side if y not in cs]:
            self.ix._add(self.ix._lds, base(x), ("data", loc, text, ""))
        # rows carry their reads twice: as the csv field and as a list (for loads)
        return ("ctrl", loc, text, ",".join(cs), tuple(cs + [y for y in side if y not in cs]))

    def dead(self, s):
        """Record every statement under a constant-false branch as pruned."""
        if isinstance(s, list):
            for v in s:
                self.dead(v)
        elif isinstance(s, dict):
            if s.get("kind") == "ExpressionStatement":
                self.ix.pruned.add(self.loc(s))
            for v in s.values():
                if isinstance(v, (dict, list)):
                    self.dead(v)

    def stmt(self, s, ctrl, ev):
        if isinstance(s, list):
            for v in s:
                self.stmt(v, ctrl, ev)
            return
        if not isinstance(s, dict):
            return
        k = s.get("kind")
        if k == "ExpressionStatement":
            e = s.get("expr") or {}
            ek = e.get("kind")
            if ek == "Assignment":
                self.assign(e.get("left"), e.get("right"), ctrl, ev, self.text(s), self.loc(s),
                            nb=bool(e.get("isNonBlocking")), compound=bool(e.get("op")))
            elif ek == "UnaryOp" and e.get("op") in _INC:
                self.assign(e.get("operand"), e.get("operand"), ctrl, ev, self.text(s), self.loc(s))
            elif ek == "Call":
                side = []
                rs = self.reads(e.get("arguments"), [], side)
                for x in rs + side:
                    self.ix._add(self.ix._lds, base(x), ("data", self.loc(s), self.text(s), ""))
            return
        if k == "Conditional":
            conds = s.get("conditions") or []
            cv = [c.get("expr", {}).get("constant") for c in conds]
            if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                live, gone = (s.get("ifFalse"), s.get("ifTrue")) if _is_zero(cv[0]) else (s.get("ifTrue"), s.get("ifFalse"))
                self.dead(gone)
                self.ix.pruned.add(self.loc(s))  # the constant if controls nothing
                self.stmt(live, ctrl, ev)
                return
            row = self.cond_row(s, [c.get("expr") for c in conds],
                                "if (%s) ..." % ", ".join(self.text(c.get("expr")) for c in conds))
            self.stmt(s.get("ifTrue"), ctrl + [row], ev)
            self.stmt(s.get("ifFalse"), ctrl + [row], ev)
            return
        if k == "Case":
            items = s.get("items") or []
            row = self.cond_row(s, [s.get("expr")] + [it.get("expressions") for it in items],
                                "case (%s) ..." % self.text(s.get("expr")))
            for it in items:
                self.stmt(it.get("stmt"), ctrl + [row], ev)
            self.stmt(s.get("defaultCase"), ctrl + [row], ev)
            return
        if k in ("WhileLoop", "DoWhileLoop"):
            row = self.cond_row(s, s.get("cond"), "while (%s) ..." % self.text(s.get("cond")))
            self.stmt(s.get("body"), ctrl + [row], ev)
            return
        if k == "ForLoop":
            for e in s.get("initializers") or []:
                if isinstance(e, dict) and e.get("kind") == "Assignment":
                    self.assign(e.get("left"), e.get("right"), ctrl, ev, self.text(e), self.loc(e))
            self.stmt(s.get("body"), ctrl, ev)
            return
        if k == "Timed":
            tm = s.get("timing") or {}
            if tm.get("kind") in ("Delay", "Delay3", "CycleDelay"):
                self.stmt(s.get("stmt"), ctrl + [("ctrl", self.loc(tm), self.text(tm), "", ())], ev)
            else:
                evs = self.reads(tm, [], [])
                self.stmt(s.get("stmt"), ctrl, ev + [x for x in evs if x not in ev])
            return
        for key, v in s.items():
            if isinstance(v, (dict, list)):
                self.stmt(v, ctrl, ev)

    # -- pass 2: statements and ports
    def walk(self, n, scope=""):
        if isinstance(n, list):
            for v in n:
                self.walk(v, scope)
            return
        if not isinstance(n, dict):
            return
        k = n.get("kind")
        if k == "GenerateBlock" and n.get("isUninstantiated"):
            return
        if k in ("ClassType", "Package", "GenericClassDef", "CovergroupType"):
            return
        if k == "ContinuousAssign":
            a = n.get("assignment") or {}
            self.assign(a.get("left"), a.get("right"), [], [], "assign " + self.text(a), self.loc(a))
            return
        if k == "Net" and isinstance(n.get("initializer"), dict):  # wire w = e; (a variable's
            # initial value is not a driver: the KDB does not list it either)
            t = self.path.get(str(n.get("addr")))
            if t:
                self.assign({"kind": "NamedValue", "symbol": "%s %s" % (n["addr"], n["name"])},
                            n["initializer"], [], [],
                            "%s = %s" % (n["name"], self.text(n["initializer"])), self.loc(n))
        if k == "ProceduralBlock":
            if n.get("procedureKind") != "Final":
                self.stmt(n.get("body"), [], [])
            return
        if k == "Subroutine":
            self.stmt(n.get("body"), [], [])
            return
        if k == "Instance" and n.get("connections"):
            self.connections(n)
        for key, v in n.items():
            if isinstance(v, (dict, list)) and key != "connections":
                self.walk(v, scope)

    def connections(self, inst):
        pmap = None
        for c in inst["connections"]:
            p, e = c.get("port") or {}, c.get("expr")
            if not isinstance(e, dict) or "internalSymbol" not in p:
                continue
            inner = self.path.get(p["internalSymbol"].split(" ", 1)[0])
            if inner is None:
                continue
            if pmap is None:
                pmap = self.ix._ports.setdefault(base(inner).rsplit(".", 1)[0], {})
            loc, name, d = self.loc(e), p.get("name", ""), p.get("direction")
            if e.get("kind") == "Assignment":
                e = e.get("left") or {}
            if e.get("kind") in ("NamedValue", "HierarchicalValue") and self.sym(e):
                pmap[self.sym(e)] = inner
            if d == "Out":
                for o in self.targets(e, [], []):
                    self.ix._add(self.ix._drv, o, ("port", loc, name, inner))
                    self.ix._add(self.ix._lds, inner, ("port", loc, name, o))
            elif d == "In":
                side = []
                for x in self.reads(e, [], side) + side:
                    self.ix._add(self.ix._drv, inner, ("port", loc, name, x))
                    self.ix._add(self.ix._lds, base(x), ("port", loc, name, inner))


_CONST = re.compile(r"^(\d*'[sS]?[bBdDhHoO])?[0-9a-fA-F_]+$")


def _is_zero(c):
    return set(re.sub(r"^\d*'[sS]?[bBdDhHoO]", "", c).replace("_", "")) <= set("0")


def _roots(ast):
    if isinstance(ast, dict) and "design" in ast:
        return ast["design"]
    return ast


def index_from_ast(ast, cwd):
    """Index of the slang --ast-json output ast (json.load'ed); file names in
    it are relative to cwd, where slang ran."""
    b = _Builder(cwd)
    b.names(_roots(ast), "")
    b.walk(_roots(ast))
    # ctrl rows carried their read list as a 5th field while building
    for tab in (b.ix._drv, b.ix._lds):
        for k, rows in tab.items():
            out = []
            for r in rows:
                r = tuple(r[:4])
                if r not in out:
                    out.append(r)
            tab[k] = out
    return b.ix


# ---------------------------------------------------------------- run + cache

def _cache_dir():
    return os.path.join(os.path.expanduser(os.environ.get("FSDBQ_CACHE", "~/.cache/fsdbq")), "slang")


def _mtime(p):
    try:
        return os.path.getmtime(p)
    except OSError:
        return None


def _slang_id(slang):
    real = os.path.realpath(slang)
    try:
        st = os.stat(real)
    except OSError:
        return None
    return [real, st.st_mtime, st.st_size]


def _changed_notes(ix, built):
    return ["%s changed after the compile; file:line may not match the simulation" % f
            for f in sorted(ix.files) if (_mtime(f) or 0) > built]


def load(daidir, tops):
    """The Index of the design compiled into daidir (scoped to tops), from
    the cache when vcs_rebuild, the sources and slang are unchanged, else
    from a new slang run. Raises SlangUnavailable with the reason."""
    import hashlib
    import json
    import subprocess
    import tempfile

    rebuild = os.path.join(daidir, "vcs_rebuild")
    built = _mtime(rebuild)
    if built is None:
        raise SlangUnavailable("no vcs_rebuild in %s" % daidir)
    slang = find_slang()
    sid = _slang_id(slang) if slang else None
    if sid is None or not os.access(sid[0], os.X_OK):
        raise SlangUnavailable("slang not found%s" % (": %s" % slang if slang else
                                                       " (set FSDBQ_SLANG, or put slang on PATH)"))
    key = hashlib.sha1("\0".join([os.path.realpath(daidir)] + list(tops) + [sid[0]]).encode()).hexdigest()
    cdir = _cache_dir()
    cfile = os.path.join(cdir, key + ".json")
    stamp = {"rebuild": built, "slang": sid, "tops": list(tops)}
    try:
        with open(cfile) as fh:
            rec = json.load(fh)
        if rec.get("stamp") == stamp and all(_mtime(f) == t for f, t in rec["files"].items()):
            ix = Index.from_json(rec["index"])
            ix.errors = rec.get("errors", [])
            ix.notes = _changed_notes(ix, built)
            return ix
    except (IOError, OSError, ValueError, KeyError):
        pass

    if not os.path.isdir(cdir):
        os.makedirs(cdir)
    fd, jpath = tempfile.mkstemp(prefix=key + ".", suffix=".ast", dir=cdir)
    os.close(fd)
    try:
        argv, cwd = build_command(daidir, tops, jpath, slang, COMPAT, os.environ.get("FSDBQ_UVM"))
        if not os.path.isdir(cwd):
            raise SlangUnavailable("compile directory %s does not exist" % cwd)
        p = subprocess.run(argv, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           universal_newlines=True, errors="replace")
        out = p.stdout or ""
        if os.path.getsize(jpath) == 0:
            last = [ln for ln in out.splitlines() if ln.strip()][-1:] or [""]
            raise SlangUnavailable("slang produced no AST (exit %d): %s" % (p.returncode, last[0].strip()))
        with open(jpath) as fh:
            ix = index_from_ast(json.load(fh), cwd)
    finally:
        os.remove(jpath)
    ix.errors = [ln.strip() for ln in out.splitlines() if ": error:" in ln]
    rec = {"stamp": stamp, "files": {f: _mtime(f) for f in ix.files},
           "errors": ix.errors, "index": ix.to_json()}
    fd, tmp = tempfile.mkstemp(prefix=key + ".", suffix=".tmp", dir=cdir)
    with os.fdopen(fd, "w") as fh:
        json.dump(rec, fh)
    os.rename(tmp, cfile)
    ix.notes = _changed_notes(ix, built)
    return ix
