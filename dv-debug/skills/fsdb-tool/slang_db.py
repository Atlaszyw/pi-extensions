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
# Bump when index_from_ast changes what it records: cached indexes of an older
# format are rebuilt.
FORMAT = 13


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
        with open(path, encoding="utf-8", errors="replace") as fh:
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
        with open(os.path.join(daidir, ".elabcomCmd"), encoding="utf-8", errors="replace") as fh:
            for ln in fh:
                if ln.startswith("cd "):
                    return ln[3:].strip()
    except (IOError, OSError):
        pass
    return os.path.dirname(os.path.abspath(daidir))


_KEEP_ARG = ("-f", "-F", "-y", "-v", "-top")       # kept with the word after them
_KEEP_PREFIX = ("+incdir+", "+define+", "+libext+", "-timescale=")
_SRC_EXT = (".v", ".sv", ".svh", ".vh", ".vp", ".svp", ".vg", ".svi", ".sva", ".vo", ".vlib", ".verilog", ".vlog")


def _compat_rules(compat):
    """{token: words it consumes} from the --cmd-ignore lines of vcs-compat.f."""
    rules = {}
    try:
        with open(compat, encoding="utf-8", errors="replace") as fh:
            for ln in fh:
                parts = ln.split()
                if len(parts) == 2 and parts[0] == "--cmd-ignore" and "," in parts[1]:
                    tok, n = parts[1].rsplit(",", 1)
                    if n.isdigit():
                        rules[tok] = int(n)
    except (IOError, OSError):
        pass
    return rules


# options that change what is elaborated but slang cannot take from a VCS/xrun command line
_DESIGN_OPTS = ("-pvalue", "-parameters", "-defparam", "-gpg", "-gfile", "+defparam")
_XRUN_ARG = {"-incdir": "+incdir+", "-define": "+define+"}


def _filter_vcs(args, compat, dropped=None):
    """The vcs arguments slang needs: source files, -f/-F lists, -y/-v
    libraries, +incdir+, +define+, +libext+, -timescale=, -top (xrun's
    -incdir D and -define X too). Every other option is dropped with the
    words it takes (vcs-compat.f's counts, else none); a stray word that is
    not an HDL file is dropped too. dropped: a list that gets the dropped
    options that change the elaborated design (-pvalue+..., -parameters ...)."""
    rules = _compat_rules(compat)
    out, i = [], 0
    while i < len(args):
        w = args[i]
        if w.lower() in _XRUN_ARG and i + 1 < len(args):
            out.append(_XRUN_ARG[w.lower()] + args[i + 1])
            i += 2
            continue
        if dropped is not None and w.startswith(_DESIGN_OPTS):
            dropped.append(w if "+" in w[1:] or "=" in w or i + 1 >= len(args) else "%s %s" % (w, args[i + 1]))
        if w in _KEEP_ARG and i + 1 < len(args):
            out += [w, args[i + 1]]
            i += 2
        elif w.startswith(_KEEP_PREFIX):
            out.append(w)
            i += 1
        elif w[:1] in ("-", "+"):
            n = rules.get(w)
            if n is None:
                n = rules.get(w.split("=", 1)[0] if w[0] == "-" else "+" + w[1:].split("+", 1)[0], 0)
            i += 1 + n
        else:
            if w.lower().endswith(_SRC_EXT):
                out.append(w)
            i += 1
    return out


def build_command(daidir, tops, json_out, slang, compat, uvm=None, deps_out=None):
    """(argv, cwd) of the slang run that dumps the design compiled into
    daidir, scoped to the FSDB's top scopes; deps_out: also list every file
    read (includes too) there."""
    vcs = _vcs_args(daidir)
    argv = [slang, "-f", compat]
    if uvm and "-ntb_opts" in vcs:
        argv += ["+incdir+" + uvm, os.path.join(uvm, "uvm_pkg.sv")]
    argv += _filter_vcs(vcs, compat)
    return argv + _slang_flags(json_out, tops, deps_out), compile_dir(daidir)


def _slang_flags(json_out, scopes, deps_out):
    argv = [
        "--single-unit", "--compat", "vcs", "-Wno-unknown-sys-name",
        "--ignore-unknown-modules", "--disable-instance-caching",
        "--error-limit", "0",
        "--ast-json", json_out, "--ast-json-source-info",
    ]
    for t in scopes:
        argv += ["--ast-json-scope", t]
    if deps_out:
        argv += ["--Mall", deps_out]
    return argv


_UNIT_EXT = (".v", ".sv", ".vp", ".svp", ".vg", ".vo", ".verilog", ".vlog")
_HDR_EXT = (".svh", ".vh", ".svi", ".inc")


def _is_command(a, cwd):
    """A whole compile command line (vcs ..., xrun ..., /path/to/slang ...):
    several words, the first a program, not an option or an HDL file."""
    w = a.split()
    return len(w) > 1 and w[0][:1] not in ("-", "+") and not w[0].lower().endswith(_SRC_EXT)


def design_options(args, cwd):
    """The options of args that change the elaborated design but are dropped
    because slang cannot apply them (-pvalue+..., -parameters FILE, ...)."""
    dropped = []
    source_args(args, cwd, dropped)
    return dropped


def source_args(args, cwd, dropped=None):
    """The slang source arguments for args: HDL files, directories (every HDL
    file under one, sorted, symbolic links followed; each directory holding
    include files also an +incdir+), -f/-F lists, +incdir+, +define+, -y/-v,
    -timescale=, -top, or a whole compile command (its program and
    {placeholders} dropped). Every other option is filtered out as for
    vcs_rebuild (dropped: see design_options)."""
    words = []
    for a in args:
        if _is_command(a, cwd):
            words += [w for w in shlex.split(a)[1:] if not (w.startswith("{") and w.endswith("}"))]
        elif os.path.isdir(os.path.join(cwd, a)):
            units, incs, seen = [], [], set()
            for d, subs, files in os.walk(os.path.join(cwd, a), followlinks=True):
                if os.path.realpath(d) in seen:  # a link loop
                    subs[:] = []
                    continue
                seen.add(os.path.realpath(d))
                subs[:] = sorted(x for x in subs if not x.startswith("."))
                rel = os.path.relpath(d, cwd)
                if any(f.lower().endswith(_HDR_EXT) for f in files):
                    incs.append("+incdir+" + rel)
                units += [os.path.join(rel, f) for f in sorted(files) if f.lower().endswith(_UNIT_EXT)]
            words += incs + units
        elif a == "--top":
            words.append("-top")
        else:
            words.append(a)
    return _filter_vcs(words, COMPAT, dropped)


def _list_files(words, cwd, seen=None):
    """Every -f/-F command file words read, nested ones included (-f paths
    relative to cwd, -F ones to the list's directory)."""
    seen = seen if seen is not None else []
    for i, w in enumerate(words[:-1]):
        if w not in ("-f", "-F"):
            continue
        p = os.path.normpath(os.path.join(cwd, words[i + 1]))
        if p in seen:
            continue
        seen.append(p)
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                inner = shlex.split(fh.read(), comments=False)
        except (IOError, OSError, ValueError):
            continue
        inner = [x for x in inner if not x.startswith("//")]
        _list_files(inner, cwd if w == "-f" else os.path.dirname(p), seen)
    return seen


def sources_command(args, cwd, scopes, json_out, slang, compat, uvm=None, deps_out=None):
    """(argv, cwd) of the slang run that dumps the design args name."""
    argv = [slang, "-f", compat]
    if uvm and any("-ntb_opts" in a for a in args):
        argv += ["+incdir+" + uvm, os.path.join(uvm, "uvm_pkg.sv")]
    return argv + source_args(args, cwd) + _slang_flags(json_out, scopes, deps_out), cwd


# ---------------------------------------------------------------- index

_SCOPES = ("Instance", "GenerateBlock", "InstanceArray", "GenerateBlockArray")
_SIGNALS = ("Variable", "Net")
# symbols whose variables are locals, not instance-level signals
_SUB = ("Subroutine", "ClassType", "Package", "GenericClassDef", "CovergroupType", "Checker")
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
        self._have = {}  # (table, name) -> rows already added (building only)
        self._proc = {}       # statement file:line -> (process kind, process file:line)
        self._clk = {}        # "instance|process file:line" -> (edge, clock)
        self._rst = {}        # "instance|process file:line" -> reset signal
        self._wscope = {}     # signal -> the instances (scopes) of the processes that write it
        self._rstedge = {}    # "instance|process file:line" -> edge of its reset event
        self._dims = {}       # signal -> [(lo, hi)] unpacked dimensions
        self._params = {}     # instance-level parameter -> value text
        self._pruned_in = set()  # (instance, file:line) under a constant-false condition
        self._const = {}      # signal -> {file:line: constant it is driven with there}
        self._conds = {}      # statement file:line -> enclosing conditions, outermost first
        self._asserts = []    # labeled concurrent assertions (dicts, see assertion())
        self._cps = {}        # "file:line|name" -> coverpoint dict
        self._fsm = {}        # state register -> {"reset", "states", "trans"}
        self._idx = set()     # signals used inside a select: as an array index or a slice bound
        self._cond_at = {}    # if/case/while file:line -> [enclosing conditions, its own condition, oks]
        self._conds_ok = {}   # statement file:line -> per enclosing condition: it reads only signals
                              # of the instance (no function argument, no block local)
        self._amb = set()     # file:line holding statements under different conditions
        self._opaque = set()  # "inner|file:line": input port connected through an expression
        self._callargs = set()  # signals passed to a task/function call (it may write them)
        self._decl = {}       # signal -> [type text, width or None, unpacked ("x8"), decl file:line, kind]
        self._inst = {}       # instance -> [module, instantiation file:line]
        self._tops = []       # top instances (a deep scope counts as one)
        self._plist = {}      # instance -> [[parameter, value, parameter|localparam, file:line]]
        self._enum = {}       # enum literal -> its value
        self._gen = set()     # generate blocks (top.u_core.g_lane[0]): scopes, not instances
        self._unknown = []    # [instance, module, file:line] of modules slang did not have
        self._unkconn = set() # signals connected to a port of such an instance
        self._cstmt = {}      # "file:line|statement" -> its enclosing conditions

    # -- queries
    def _through(self, tab, name, seen, rows, have):
        for r in tab.get(name, ()):
            if r not in have:
                have.add(r)
                rows.append(r)
            if r[0] == "port":
                o = base(r[3])
                if o and o not in seen:
                    seen.add(o)
                    self._through(tab, o, seen, rows, have)
        return rows

    def known(self, name):
        """The indexed signal a query name stands for: itself without selects
        (top.mem[1] -> top.mem), else its nearest indexed prefix (a struct
        member, top.pr.hi -> top.pr); None when slang has no such signal."""
        n = base(name)
        while n:
            if n in self.names:
                return n
            if "." not in n:
                return None
            n = base(n.rsplit(".", 1)[0])
        return None

    def drivers(self, name):
        n = self.known(name) or base(name)
        return [list(r) for r in self._through(self._drv, n, set([n]), [], set())]

    def loads(self, name):
        n = self.known(name) or base(name)
        return [list(r) for r in self._through(self._lds, n, set([n]), [], set())]

    def own_drivers(self, name):
        """drivers() without following ports: the rows of name's own module."""
        return [list(r) for r in self._drv.get(self.known(name) or base(name), ())]

    def ports(self, inst):
        return dict(self._ports.get(inst, {}))

    def nonblocking(self, loc):
        return loc in self._nb

    def proc(self, loc):
        """(kind, process file:line) of the statement at loc: kind is
        always_ff always_comb always_latch always initial assign init port
        subroutine; None when loc holds no indexed statement."""
        v = self._proc.get(loc)
        return tuple(v) if v else None

    def _proc_of(self, name, table):
        n = self.known(name) or base(name)
        for r in self._drv.get(n, ()):
            if r[0] == "data":
                p = self._proc.get(r[1])
                for sc in (self._wscope.get(n) or [""]) if p else ():
                    key = "%s|%s" % (sc, p[1])
                    if key in table:
                        return table[key]
        return None

    def proc_clock(self, scope, pid):
        """(edge, clock) of the process starting at pid, as run in scope
        (one source process is one process per instance of its module)."""
        v = self._clk.get("%s|%s" % (scope, pid))
        return tuple(v) if v else None

    def proc_reset(self, scope, pid):
        return self._rst.get("%s|%s" % (scope, pid))

    def reset_edge(self, name):
        """posedge / negedge of the reset event of the process that writes
        name (negedge: active low), or None."""
        return self._proc_of(name, self._rstedge)

    def fsms(self):
        """The state registers fsm() knows, sorted."""
        return sorted(self._fsm)

    def writer_scopes(self, name):
        """The instances (or generate/named blocks) whose processes write name."""
        return list(self._wscope.get(self.known(name) or base(name)) or [])

    def clock(self, name):
        """(edge, clock) of the process that writes name; None for logic
        without a clock event (assign, always_comb, initial)."""
        v = self._proc_of(name, self._clk)
        return tuple(v) if v else None

    def reset(self, name):
        """The reset of the process that writes name (an event signal its
        first if tests), or None."""
        return self._proc_of(name, self._rst)

    def decl(self, name):
        """{type, width, unpacked, loc, kind, elem} of a signal: width in bits
        of its packed part (None when the type cannot be sized), unpacked
        "x8" / "x2x4" style or "" ("x?" for a dynamic size), kind
        in/out/inout/ref/var/net, elem the bits one index of the packed part
        selects (sig[i]: 8 for byte_t [3:0], 1 for logic [7:0]); None when
        name is not an indexed signal."""
        v = self._decl.get(self.known(name) or base(name))
        return dict(zip(("type", "width", "unpacked", "loc", "kind", "elem"), v)) if v else None

    def scopes(self):
        """Generate blocks: signals and processes in them belong to the enclosing instance."""
        return set(self._gen)

    def unknown_modules(self):
        """[(instance, module, file:line)] of instances of modules not in the sources."""
        return [tuple(u) for u in self._unknown]

    def unknown_connected(self):
        """Signals wired to a port of an instance of an unknown module (it may drive them)."""
        return set(self._unkconn)

    def stmt_conditions(self, loc, text):
        """The enclosing conditions of the statement text at loc (exact even on a
        line holding statements under different conditions); falls back to
        conditions(loc)."""
        v = self._cstmt.get("%s|%s" % (loc, text))
        return list(v) if v is not None else self.conditions(loc)

    def instances(self):
        """{instance: (module, file:line of the instantiation)}."""
        return dict((k, tuple(v)) for k, v in self._inst.items())

    def tops(self):
        return list(self._tops)

    def params_of(self, inst):
        """[(name, value, parameter|localparam, file:line)] of the instance."""
        return [tuple(p) for p in self._plist.get(inst, [])]

    def declared(self, inst):
        """The signals of inst in declaration order (ports first, as
        declared), those of its generate blocks included (not those of its
        child instances); inst may be a generate block itself."""
        out = []
        for n in self._decl:
            p = n.rsplit(".", 1)[0]
            while p != inst and p in self._gen:
                p = p.rsplit(".", 1)[0]
            if p == inst:
                out.append(n)
        return out

    def own_loads(self, name):
        """loads() without following ports: the rows of name's own module."""
        return [list(r) for r in self._lds.get(self.known(name) or base(name), ())]

    def signals_of(self, inst):
        """The signals declared in the instance itself (not in its children;
        named blocks and generate blocks of it are children too)."""
        return sorted(n for n in self._decl if n.rsplit(".", 1)[0] == inst)

    def enum_value(self, lit):
        return self._enum.get(lit)

    def dims(self, name):
        return [tuple(x) for x in self._dims.get(self.known(name) or base(name), [])]

    def param(self, name):
        return self._params.get(name)

    def pruned_at(self, instance, loc):
        return (instance, loc) in self._pruned_in

    def tied(self, name, _seen=None):
        """The constant name is always driven with (assign x = 1'b0, a port
        tied off, through ports), or None."""
        n = self.known(name) or base(name)
        rows = self._drv.get(n, ())
        if not rows:
            return None
        if n in self._callargs:
            return None  # a task may write it through an output argument
        seen = _seen or set([n])
        vals = set()
        for r in rows:
            if r[0] == "ctrl":
                return None  # a condition or a delay decides when: not a tie
            if (self.proc(r[1]) or ("",))[0] in ("initial", "init"):
                return None  # an initial value: the testbench may change it unseen (vif, plusargs)
            if r[0] == "port" and "%s|%s" % (n, r[1]) in self._opaque:
                return None  # connected through an expression (~x, {a,b}, x[0])
            if r[0] == "data" or (r[0] == "port" and not r[3]):
                c = self._const.get(n, {}).get(r[1])
            else:
                o = base(r[3])
                if o in seen:
                    return None
                seen.add(o)
                c = self.tied(o, seen)
            if c is None:
                return None
            vals.add(c)
        return vals.pop() if len(vals) == 1 else None

    def assertions(self):
        return [dict(a) for a in self._asserts]

    def assertion(self, name):
        """A labeled concurrent assertion by full name (top.u.a_req) or by a
        unique suffix (a_req, u.a_req): {name, kind, loc, clock (edge, sig) or
        None, disable, disable_reads, property, reads}; None when unknown or
        ambiguous."""
        hit = [a for a in self._asserts if a["name"] == name]
        if not hit:
            hit = [a for a in self._asserts if a["name"].endswith("." + name)]
        return dict(hit[0]) if len(hit) == 1 else None

    def coverpoint(self, loc, name):
        """{name, expr, iff, event, bins: {bin: values}} of the coverpoint
        declared at loc, or None."""
        c = self._cps.get("%s|%s" % (loc, name))
        return dict(c) if c else None

    def fsm(self, name):
        """A register a case statement selects on and assigns in its items:
        {reset, states, trans: [(from, to, condition, file:line)]}, or None."""
        f = self._fsm.get(self.known(name) or base(name))
        return {"reset": f["reset"], "states": list(f["states"]),
                "trans": [tuple(t) for t in f["trans"]]} if f else None

    def condition_at(self, loc):
        """(enclosing conditions, the condition) of the if/case/while that
        starts at loc, or None."""
        v = self._cond_at.get(loc)
        return (list(v[0]), v[1]) if v else None

    def _oks(self, loc):
        return [] if loc in self._amb else list(self._conds_ok.get(loc, []))

    def cond_value(self, instance, cond):
        """True/False when cond (one of the texts conditions() gives) only
        tests signals tied to constants in instance: 'x', '!x', '!(x)',
        'x == C', 'x != C'; else None."""
        c, neg = cond.strip(), False
        m = re.match(r"^!\((.*)\)$", c)
        if m:
            c, neg = m.group(1).strip(), True
        m = re.match(r"^(!\s*)?([A-Za-z_]\w*)$", c)
        if m:
            v = self.tied("%s.%s" % (instance, m.group(2)))
            if v is None or not _CONST.match(v):
                return None
            return (not _is_zero(v)) != (bool(m.group(1)) != neg)
        m = re.match(r"^([A-Za-z_]\w*)\s*(==|!=)\s*(\S+)$", c)
        if m:
            v = self.tied("%s.%s" % (instance, m.group(1)))
            a, b = _const_int({"constant": v}), _const_int({"constant": m.group(3)})
            if a is None or b is None:
                return None
            return ((a == b) == (m.group(2) == "==")) != neg
        return None

    def unreachable(self, instance, loc, enclosing_only=False):
        """Why the statement at loc can never run in instance: a constant
        condition (slang folded it), or an enclosing condition that only tests
        tied signals and is false; None when it may run. enclosing_only: for
        the if/case starting at loc, only the conditions around it (a branch
        item, whose arm is unknown)."""
        if self.pruned_at(instance, loc):
            return "under a condition that is constant in this instance"
        conds, oks = self.conditions(loc), self._oks(loc)
        at = self._cond_at.get(loc)
        if at and (enclosing_only or not conds):  # an if/case line: what encloses it, not its own condition
            conds, oks = list(at[0]), list(at[2])
        for c, ok in zip(conds, oks):
            if ok and self.cond_value(instance, c) is False:
                sig = re.findall(r"[A-Za-z_]\w*", c)[0]
                return "%s is false here: %s.%s is tied to %s" % (c, instance, sig, self.tied("%s.%s" % (instance, sig)))
        return None

    def fsm_closed(self, name):
        """The state machine of name can be judged for reachability: every
        write of it outside initial blocks is a case transition or the reset,
        and every target and the reset value is one of the case labels."""
        f = self._fsm.get(self.known(name) or base(name))
        if not f or f.get("via"):
            return False
        labels = set(t[0] for t in f["trans"] if t[0] != "default")
        if f["reset"] not in labels or any(t[1] not in labels for t in f["trans"]):
            return False
        locs = set(t[3] for t in f["trans"]) | set([f.get("reset_loc")])
        for r in self._drv.get(self.known(name) or base(name), ()):
            if r[0] == "data" and (self.proc(r[1]) or ("",))[0] not in ("initial", "init") and r[1] not in locs:
                return False
        return True

    def state_kind(self, name):
        """fsm (a case selects on it and sets it, or its next state), pointer
        (a counter used as an index), counter (a clocked register that adds to
        or subtracts from itself), or None."""
        n = self.known(name) or base(name)
        if n in self._fsm:
            return "fsm"
        if not self.clock(n):
            return None
        leaf = re.escape(n.rsplit(".", 1)[-1])
        for r in self._drv.get(n, ()):
            if r[0] != "data" or n not in [base(x) for x in r[3].split(",") if x]:
                continue
            text = r[2]
            rhs = re.split(r"<=|(?<![=!<>])=(?!=)", text, maxsplit=1)[-1]
            if (re.search(r"\b%s\b(\s*\[[^\]]*\])*\s*[-+](?![-+=])" % leaf, rhs)
                    or re.search(r"\b%s\b\s*(\+\+|--|[-+]=)" % leaf, text)):
                return "pointer" if self.is_index(n) else "counter"
        return None

    def is_index(self, name):
        """name is used inside a select somewhere (mem[wp], arr[rd_ptr[1:0]])."""
        return (self.known(name) or base(name)) in self._idx

    def conditions(self, loc):
        """What must hold for the statement at loc to run: the enclosing
        conditions, outermost first ('!(c)' in an else, 'sel == L' in a case
        item, 'sel: default')."""
        return [] if loc in self._amb else list(self._conds.get(loc, []))

    # -- building
    def _add(self, tab, name, row):
        row = tuple(row)
        key = (id(tab), name)
        have = self._have.setdefault(key, set())
        if row not in have:
            have.add(row)
            tab.setdefault(name, []).append(row)

    def to_json(self):
        return {"version": 1, "names": sorted(self.names), "pruned": sorted(self.pruned),
                "files": sorted(self.files), "nb": sorted(self._nb),
                "drv": {k: [list(r) for r in v] for k, v in self._drv.items()},
                "lds": {k: [list(r) for r in v] for k, v in self._lds.items()},
                "ports": self._ports, "proc": self._proc, "clk": self._clk, "rst": self._rst,
                "dims": self._dims, "params": self._params,
                "pruned_in": sorted(list(x) for x in self._pruned_in),
                "const": self._const, "conds": self._conds,
                "asserts": self._asserts, "cps": self._cps, "fsm": self._fsm, "idx": sorted(self._idx),
                "cond_at": self._cond_at, "conds_ok": self._conds_ok, "amb": sorted(self._amb),
                "opaque": sorted(self._opaque), "callargs": sorted(self._callargs),
                "decl": self._decl, "inst": self._inst, "tops": self._tops, "plist": self._plist,
                "enum": self._enum, "wscope": self._wscope, "rstedge": self._rstedge,
                "gen": sorted(self._gen), "unknown": self._unknown, "unkconn": sorted(self._unkconn),
                "cstmt": self._cstmt}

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
        ix._proc = {k: tuple(v) for k, v in d["proc"].items()}
        ix._clk = {k: tuple(v) for k, v in d["clk"].items()}
        ix._rst = d["rst"]
        ix._dims = d["dims"]
        ix._params = d["params"]
        ix._pruned_in = set(tuple(x) for x in d["pruned_in"])
        ix._const = d["const"]
        ix._conds = d["conds"]
        ix._asserts = [dict(a, clock=tuple(a["clock"]) if a["clock"] else None) for a in d["asserts"]]
        ix._cps = d["cps"]
        ix._fsm = d["fsm"]
        ix._idx = set(d["idx"])
        ix._cond_at = d["cond_at"]
        ix._conds_ok = d["conds_ok"]
        ix._amb = set(d["amb"])
        ix._opaque = set(d["opaque"])
        ix._callargs = set(d["callargs"])
        ix._decl = d["decl"]
        ix._inst = d["inst"]
        ix._tops = d["tops"]
        ix._plist = d["plist"]
        ix._enum = d["enum"]
        ix._wscope = d["wscope"]
        ix._rstedge = d["rstedge"]
        ix._gen = set(d["gen"])
        ix._unknown = d["unknown"]
        ix._unkconn = set(d["unkconn"])
        ix._cstmt = d["cstmt"]
        return ix


class _Builder(object):
    def __init__(self, cwd):
        self.cwd = cwd
        self.ix = Index()
        self.path = {}   # symbol addr -> full name
        self.alias = {}  # modport port addr -> the interface signal's addr
        self.src = {}
        self.inits = []  # (variable, initializer row): drivers only when nothing else drives it
        self.scope_of = {}  # id(scope node) -> its full name (pass 1), for pass 2
        self.scope = ""     # the instance pass 2 is in
        self.proc = None    # (kind, process file:line) of the statements being walked
        self.conds = []     # enclosing condition texts of the statement being walked
        self.fsm_ctx = []   # (selector register, item labels, conds depth) of enclosing case items
        self.fsm_cand = {}  # (selector, other target) -> transitions: a two-process next state
        self.conds_ok = []  # parallel to conds: the condition reads only signals of this instance
        self.defaults = {}  # instance -> {"clock": event, "disable": expr} (default clocking / disable iff)
        self.lit = {}       # signal -> {file:line: text} of writes that read nothing (FSM reset values)
        self.aliases = {}   # typedef / enum addr -> its target type text (enum: its base type)
        self.pdir = {}      # port's internal symbol addr -> direction
        self.unknown_ports = []  # UninstantiatedDef nodes: their port expressions, once names are known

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
                with open(p, "rb") as fh:
                    self.src[p] = fh.read().split(b"\n")
            except (IOError, OSError):
                self.src[p] = []
        lines = self.src[p]
        l0, l1 = e["source_line_start"], e["source_line_end"]
        c0, c1 = e["source_column_start"], e["source_column_end"]  # byte columns
        if l0 > len(lines):
            return ""
        if l0 == l1:
            b = lines[l0 - 1][c0 - 1:c1 - 1]
            more = ""
        else:
            b = lines[l0 - 1][c0 - 1:].rstrip()
            more = " ..."
        t = b.decode("utf-8", "replace").encode("ascii", "backslashreplace").decode("ascii")
        return t + more

    # -- pass 1: names
    def names(self, n, scope, local=False, parent=None, idx=None, sub=False):
        """Full names of every symbol (addr -> name) and the instance-level
        signals. local: inside a process outside any named block; sub: in a
        task, function, class or package. Variables of a named block are
        signals under the block's name (top.blk.tmp), as in the FSDB."""
        if isinstance(n, list):
            for v in n:
                self.names(v, scope, local, parent, None, sub)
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
        elif k == "StatementBlock":
            here = "%s.%s" % (scope, nm or "$unnamed")
            local = not nm
        elif k in _SUB:
            sub = True
            if nm:
                here = scope + "." + nm if scope else nm
        elif k == "ProceduralBlock":
            local = True
        if here is not None and k in _SCOPES:
            self.scope_of[id(n)] = here
            if k == "GenerateBlock":
                self.ix._gen.add(here)
        if k == "UninstantiatedDef" and nm and scope:
            self.ix._unknown.append([scope + "." + nm, n.get("definitionName") or "", self.loc(n)])
            self.unknown_ports.append(n)
        if k == "ClockingBlock" and n.get("isDefault") and isinstance(n.get("event"), dict):
            self.defaults.setdefault(scope, {})["clock"] = n["event"]
        if k == "defaultDisable" and isinstance(n.get("expr"), dict):
            self.defaults.setdefault(scope, {})["disable"] = n["expr"]
        if k == "Parameter" and nm and scope and not local and not sub and n.get("value") is not None:
            self.ix._params[scope + "." + nm] = n["value"]
            self.ix._plist.setdefault(scope, []).append(
                [nm, n["value"], "localparam" if n.get("isLocal") else "parameter", self.loc(n)])
        if k == "TypeAlias" and "addr" in n and n.get("target"):
            self.aliases[str(n["addr"])] = n["target"]
        if k == "EnumType" and "addr" in n:
            self.aliases[str(n["addr"])] = n.get("baseType")
        if k == "EnumValue" and nm and n.get("value") is not None:
            self.ix._enum.setdefault(nm, n["value"])
        if k == "Port" and n.get("internalSymbol") and n.get("direction"):
            self.pdir[n["internalSymbol"].split(" ", 1)[0]] = str(n["direction"]).lower()
        if k == "Instance" and here is not None:
            body = n.get("body") if isinstance(n.get("body"), dict) else {}
            mod = (body.get("definition") or "").split(" ", 1)[-1] or body.get("name") or nm
            self.ix._inst.setdefault(here, [mod, self.loc(n)])
        if k == "ModportPort" and "addr" in n and n.get("internalSymbol"):
            self.alias[str(n["addr"])] = n["internalSymbol"].split(" ", 1)[0]
        if "addr" in n and nm and (k in _SIGNALS or k in _SCOPES):
            full = here or (scope + "." + nm if scope else nm)
            self.path.setdefault(str(n["addr"]), full)
            if k in _SIGNALS and not local and not sub and scope:
                self.ix.names.add(full)
                dims = _unpacked(n.get("type"))
                if dims:
                    self.ix._dims[full] = dims
                if full not in self.ix._decl:
                    self.ix._decl[full] = [n.get("type") or "", None, "", self.loc(n),
                                           "net" if k == "Net" else "var", None, str(n["addr"])]
        nxt = here if here is not None else scope
        if k == "InstanceArray":
            low = _range_lower(n.get("range"))
            elems = [x for x in n.get("members", []) if isinstance(x, dict)
                     and x.get("kind") in ("Instance", "InstanceArray")]
            for i, m in enumerate(elems):
                self.names(m, nxt, local, k, low + i, sub)
            return
        if k == "GenerateBlockArray":
            var = (n.get("loopVariable") or " ").split(" ", 1)[1]
            pos = 0
            for m in n.get("members", []):
                if not (isinstance(m, dict) and m.get("kind") == "GenerateBlock"):
                    continue
                val = next((x.get("value") for x in m.get("members", [])
                            if x.get("kind") == "Parameter" and x.get("name") == var), None)
                self.names(m, nxt, local, k, val if val is not None else m.get("constructIndex", pos), sub)
                pos += 1
            return
        for key, v in n.items():
            if isinstance(v, (dict, list)):
                self.names(v, nxt, local, k, None, sub)

    # -- expressions
    def sym(self, e):
        a = (e.get("symbol") or "").split(" ", 1)[0]
        return self.path.get(self.alias.get(a, a))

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
                tmp = []
                self.reads([b.get("selector"), b.get("left"), b.get("right")], tmp, tmp)
                self.ix._idx.update(base(x) for x in tmp)
                side.extend(x for x in tmp if x not in side)
                b = b.get("value")
            if isinstance(b, dict) and b.get("kind") in ("NamedValue", "HierarchicalValue") and self.sym(b):
                r = self.sym(b) + self.selects(e)
                if r not in out:
                    out.append(r)
                return out
            return self.reads(b, out, side)
        if k == "MemberAccess":
            return self.reads(e.get("value"), out, side)
        if k == "ConditionalOp":
            cv = [c.get("expr", {}).get("constant") if isinstance(c, dict) else None
                  for c in e.get("conditions") or []]
            if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                # constant in this instance (k == 1 ? b : 1'b0): only the live arm is read
                return self.reads(e.get("right") if _is_zero(cv[0]) else e.get("left"), out, side)
            # as the KDB lists them: both data arms, then the condition
            return self.reads([e.get("left"), e.get("right"), e.get("conditions")], out, side)
        for key, v in e.items():
            if isinstance(v, (dict, list)) and key != "type":
                self.reads(v, out, side)
        return out

    def selects(self, e):
        """'[3:0]'/'[2]'/'[rd_ptr[1:0]]' of the selects on e, innermost first;
        constant bounds as numbers (x[W-1:0] -> [3:0]), the rest as written."""
        parts = []
        while isinstance(e, dict) and e.get("kind") in _SEL:
            if e.get("kind") == "ElementSelect":
                v = _const_int(e.get("selector"))
                parts.append("[%d]" % v if v is not None else "[%s]" % self.text(e.get("selector")))
            else:
                l, r = _const_int(e.get("left")), _const_int(e.get("right"))
                kind = e.get("selectionKind", "Simple")
                if l is not None and r is not None and kind in ("Simple", "IndexedUp", "IndexedDown"):
                    if kind == "IndexedUp":
                        l, r = l + r - 1, l
                    elif kind == "IndexedDown":
                        l, r = l, l - r + 1
                    parts.append("[%d:%d]" % (l, r))
                else:
                    op = {"IndexedUp": "+:", "IndexedDown": "-:"}.get(kind, ":")
                    parts.append("[%s%s%s]" % (self.text(e.get("left")), op, self.text(e.get("right"))))
            e = e.get("value")
        return "".join(reversed(parts))

    def targets(self, e, out, side):
        k = e.get("kind") if isinstance(e, dict) else None
        if k in ("NamedValue", "HierarchicalValue"):
            s = self.sym(e)
            if s and s not in out:
                out.append(s)
        elif k in _SEL:
            tmp = []
            self.reads([e.get("selector"), e.get("left"), e.get("right")], tmp, tmp)
            self.ix._idx.update(base(x) for x in tmp)
            side.extend(x for x in tmp if x not in side)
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
        if self.proc:
            self.ix._proc[loc] = self.proc
            for t in ts:
                sc = self.ix._wscope.setdefault(base(t), [])
                if self.scope not in sc:
                    sc.append(self.scope)
        self.ix._cstmt.setdefault("%s|%s" % (loc, text), list(self.conds))
        old = self.ix._conds.get(loc)
        if old is None and loc not in self.ix._amb:
            self.ix._conds[loc] = list(self.conds)
            self.ix._conds_ok[loc] = list(self.conds_ok)
        elif old is not None and old != self.conds:
            self.ix._amb.add(loc)
        if not rs and not lsel:
            for t in ts:
                self.lit.setdefault(t, {})[loc] = self.const_text(right)
        c = self.const_value(right) if not rs and not lsel else None
        if c is not None:
            for t in ts:
                self.ix._const.setdefault(t, {})[loc] = c
        for reg, labels, depth in self.fsm_ctx:
            to = self.const_text(right) if not rs else self.text(right)
            cond = " && ".join(self.conds[depth:])
            for t in ts:
                if t == reg:
                    f = self.ix._fsm.setdefault(reg, {"reset": None, "states": [], "trans": []})
                    trans = f["trans"]
                else:
                    trans = self.fsm_cand.setdefault((reg, t), [])
                for lab in labels:
                    trans.append([lab, to, cond, loc])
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

    def const_value(self, e):
        """The constant slang folded e to (or the live arm of a constant ?:),
        None when e is not a constant ($urandom, f(), a plain read)."""
        if isinstance(e, dict):
            if e.get("constant") is not None:
                return e["constant"]
            if e.get("kind") == "ConditionalOp":
                cv = [c.get("expr", {}).get("constant") if isinstance(c, dict) else None
                      for c in e.get("conditions") or []]
                if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                    return self.const_value(e.get("right") if _is_zero(cv[0]) else e.get("left"))
        return None

    def plain_ref(self, e):
        """e is a bare reference to one whole signal (through a constant ?:
        or an implicit conversion)."""
        while isinstance(e, dict):
            k = e.get("kind")
            if k in ("NamedValue", "HierarchicalValue"):
                return bool(self.sym(e))
            if k == "Conversion" and e.get("operand"):
                e = e["operand"]
                continue
            if k == "ConditionalOp":
                cv = [c.get("expr", {}).get("constant") if isinstance(c, dict) else None
                      for c in e.get("conditions") or []]
                if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                    e = e.get("right") if _is_zero(cv[0]) else e.get("left")
                    continue
            return False
        return False

    def const_text(self, e):
        """The constant an expression stands for: slang's value, the live arm
        of a constant ?:, else the source text."""
        if isinstance(e, dict):
            if e.get("constant") is not None:
                return e["constant"]
            if e.get("kind") == "ConditionalOp":
                cv = [c.get("expr", {}).get("constant") if isinstance(c, dict) else None
                      for c in e.get("conditions") or []]
                if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                    return self.const_text(e.get("right") if _is_zero(cv[0]) else e.get("left"))
        return self.text(e)

    def nested(self, s, ctrl, ev, cond, ok=False):
        """stmt(s) with cond on the enclosing-conditions stack; ok: cond reads
        only signals of the instance being walked."""
        self.conds.append(cond)
        self.conds_ok.append(ok)
        try:
            self.stmt(s, ctrl, ev)
        finally:
            self.conds.pop()
            self.conds_ok.pop()

    def plain_cond(self, exprs):
        """The condition reads only signals of this instance (not a function
        argument, a block local or another scope's signal)."""
        cs = self.reads(exprs, [], [])
        return bool(cs) and self.proc is not None and self.proc[0] != "subroutine" and all(
            base(x).rsplit(".", 1)[0] == self.scope for x in cs)

    def cond_row(self, s, exprs, text, plain=None):
        side = []
        cs = self.reads(exprs, [], side)
        loc = self.loc(s)
        if plain is not None:
            self.ix._cond_at.setdefault(loc, [list(self.conds), plain, list(self.conds_ok)])
        for x in cs + [y for y in side if y not in cs]:
            self.ix._add(self.ix._lds, base(x), ("data", loc, text, ""))
        # rows carry their reads twice: as the csv field and as a list (for loads)
        return ("ctrl", loc, text, ",".join(cs), tuple(cs + [y for y in side if y not in cs]))

    def assertion(self, a, label):
        site = a.get("propertySpec") or {}
        ps, clock, disable, dreads, named = site, None, "", [], False
        while isinstance(ps, dict):
            k = ps.get("kind")
            if k == "Simple" and isinstance(ps.get("expr"), dict):
                ps = ps["expr"]
            elif k == "AssertionInstance" and isinstance(ps.get("body"), dict):
                ps, named = ps["body"], True  # a named property: its clock and disable are in its body
            elif k == "Clocking" and clock is None:
                ev = ps.get("clocking") or {}
                x = self.reads(ev.get("expr"), [], []) if ev.get("kind") == "SignalEvent" else []
                if x:
                    clock = (_EDGE.get(ev.get("edge"), "edge"), base(x[0]))
                ps = ps.get("expr") or {}
            elif k == "DisableIff" and not disable:
                disable = self.text(ps.get("condition"))
                dreads = [base(x) for x in self.reads(ps.get("condition"), [], [])]
                ps = ps.get("expr") or {}
            else:
                break
        dflt = self.defaults.get(self.scope, {})
        if clock is None and isinstance(dflt.get("clock"), dict):
            ev = dflt["clock"]
            x = self.reads(ev.get("expr"), [], []) if ev.get("kind") == "SignalEvent" else []
            if x:
                clock = (_EDGE.get(ev.get("edge"), "edge"), base(x[0]))
        if not disable and isinstance(dflt.get("disable"), dict):
            disable = self.text(dflt["disable"])
            dreads = [base(x) for x in self.reads(dflt["disable"], [], [])]
        side = []
        reads = [base(x) for x in self.reads(ps, [], side) + side]
        if named:  # the body refers to the property's formals: the actuals are on the assertion's line
            for ident in re.findall(r"[A-Za-z_]\w*", self.text(site)):
                full = "%s.%s" % (self.scope, ident)
                if full in self.ix.names:
                    reads.append(full)
        prop = "%s = %s" % (self.text(site), self.text(ps)) if named else self.text(ps)
        self.ix._asserts.append({
            "name": "%s.%s" % (self.scope, label) if self.scope else label,
            "kind": str(a.get("assertionKind", "assert")).lower(), "loc": self.loc(a),
            "clock": clock, "disable": disable, "disable_reads": sorted(set(dreads)),
            "property": prop, "reads": sorted(set(reads))})

    def covergroup(self, cg):
        """The coverpoints of a covergroup type: expression (from the source
        line), iff, bins, the sampling event."""
        found, events = [], []

        def scan(n):
            if isinstance(n, list):
                for v in n:
                    scan(v)
            elif isinstance(n, dict):
                if n.get("kind") == "Coverpoint":
                    found.append(n)
                    return
                if isinstance(n.get("event"), dict):
                    events.append(n["event"])
                for key in ("members", "body"):
                    scan(n.get(key))
        scan(cg)
        event = self.text(events[0]) if events else ""
        for m in found:
            loc = self.loc(m)
            line = self.source_line(m)
            mm = re.search(r"\bcoverpoint\s+(.+?)(?:\s+iff\b|\s*\{|\s*;|$)", line)
            bins = {}
            for b in m.get("members") or []:
                if isinstance(b, dict) and b.get("kind") == "CoverageBin":
                    bins[b.get("name")] = ", ".join(self.text(v) for v in b.get("values") or [])
            self.ix._cps["%s|%s" % (loc, m.get("name"))] = {
                "name": m.get("name"), "expr": mm.group(1).strip() if mm else "",
                "iff": self.text(m.get("iff")) if isinstance(m.get("iff"), dict) else "",
                "event": event, "bins": bins}

    def source_line(self, sym):
        """The source line a symbol is declared on (ASCII-safe)."""
        f, ln = sym.get("source_file"), sym.get("source_line")
        if not f or not ln:
            return ""
        p = self._file(f)
        if p not in self.src:
            self.text({"source_file_start": f, "source_line_start": ln, "source_line_end": ln,
                       "source_column_start": 1, "source_column_end": 1})
        lines = self.src.get(p) or []
        if ln > len(lines):
            return ""
        return lines[ln - 1].decode("utf-8", "replace").encode("ascii", "backslashreplace").decode("ascii")

    def dead(self, s):
        """Record every statement under a constant-false branch as pruned."""
        if isinstance(s, list):
            for v in s:
                self.dead(v)
        elif isinstance(s, dict):
            if s.get("kind") == "ExpressionStatement":
                self.ix.pruned.add(self.loc(s))
                self.ix._pruned_in.add((self.scope, self.loc(s)))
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
                self.ix._callargs.update(base(x) for x in rs)  # an output argument writes it
                for x in rs + side:
                    self.ix._add(self.ix._lds, base(x), ("data", self.loc(s), self.text(s), ""))
            return
        if k == "Block" and (s.get("body") or {}).get("kind") == "ConcurrentAssertion" and s.get("block"):
            self.assertion(s["body"], s["block"].split(" ", 1)[-1])
            # and on: the action blocks (else `uvm_error(...)) read signals too
        if k == "ProceduralAssign":  # force x = e; / assign x = e; in a process
            a = s.get("assignment") or {}
            if a.get("kind") == "Assignment":
                self.assign(a.get("left"), a.get("right"), ctrl, ev, self.text(s), self.loc(s))
            return
        if k == "Conditional":
            conds = s.get("conditions") or []
            cv = [c.get("expr", {}).get("constant") for c in conds]
            if len(cv) == 1 and cv[0] is not None and _CONST.match(cv[0]):
                live, gone = (s.get("ifFalse"), s.get("ifTrue")) if _is_zero(cv[0]) else (s.get("ifTrue"), s.get("ifFalse"))
                self.dead(gone)
                self.ix.pruned.add(self.loc(s))  # the constant if controls nothing
                self.ix._pruned_in.add((self.scope, self.loc(s)))
                self.stmt(live, ctrl, ev)
                return
            ctext = ", ".join(self.text(c.get("expr")) for c in conds)
            row = self.cond_row(s, [c.get("expr") for c in conds], "if (%s) ..." % ctext, ctext)
            ok = self.plain_cond([c.get("expr") for c in conds])
            self.nested(s.get("ifTrue"), ctrl + [row], ev, ctext, ok)
            self.nested(s.get("ifFalse"), ctrl + [row], ev, "!(%s)" % ctext, ok)
            return
        if k == "Case":
            items = s.get("items") or []
            row = self.cond_row(s, [s.get("expr")] + [it.get("expressions") for it in items],
                                "case (%s) ..." % self.text(s.get("expr")), "case (%s)" % self.text(s.get("expr")))
            sel = self.text(s.get("expr"))
            reg = self.sym(s.get("expr")) if (s.get("expr") or {}).get("kind") == "NamedValue" else None
            ok = self.plain_cond(s.get("expr"))
            for it in items:
                labels = [self.text(x) for x in it.get("expressions") or []]
                cond = ("%s == %s" % (sel, labels[0]) if len(labels) == 1
                        else "%s in {%s}" % (sel, ", ".join(labels)))
                if reg:
                    self.fsm_ctx.append((reg, labels, len(self.conds) + 1))
                self.nested(it.get("stmt"), ctrl + [row], ev, cond, ok)
                if reg:
                    self.fsm_ctx.pop()
            if reg:
                self.fsm_ctx.append((reg, ["default"], len(self.conds) + 1))
            self.nested(s.get("defaultCase"), ctrl + [row], ev, "%s: default" % sel, ok)
            if reg:
                self.fsm_ctx.pop()
            return
        if k in ("WhileLoop", "DoWhileLoop"):
            row = self.cond_row(s, s.get("cond"), "while (%s) ..." % self.text(s.get("cond")), self.text(s.get("cond")))
            self.nested(s.get("body"), ctrl + [row], ev, self.text(s.get("cond")), self.plain_cond(s.get("cond")))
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
        if k in ("ClassType", "Package", "GenericClassDef"):
            return
        if k == "CovergroupType":
            self.covergroup(n)
            return
        scope = self.scope_of.get(id(n), scope)
        self.scope = scope
        if k == "ContinuousAssign":
            a = n.get("assignment") or {}
            self.proc = ("assign", self.loc(a))
            self.assign(a.get("left"), a.get("right"), [], [], "assign " + self.text(a), self.loc(a))
            return
        if k in _SIGNALS and isinstance(n.get("initializer"), dict) and self.path.get(str(n.get("addr"))):
            args = ({"kind": "NamedValue", "symbol": "%s %s" % (n["addr"], n["name"])}, n["initializer"],
                    [], [], "%s = %s" % (n["name"], self.text(n["initializer"])), self.loc(n))
            if k == "Net":  # wire w = e; is a continuous assignment
                self.proc = ("assign", self.loc(n))
                self.assign(*args)
            else:  # logic v = e;: the initial value, a driver only when nothing else drives v
                self.inits.append((self.path[str(n["addr"])], args, ("init", self.loc(n))))
        if k == "ProceduralBlock":
            if n.get("procedureKind") != "Final":
                self.proc = (_PROC_KIND.get(n.get("procedureKind"), "always"), self.loc(n))
                self.events(n)
                self.stmt(n.get("body"), [], [])
            return
        if k == "Subroutine":
            self.proc = ("subroutine", self.loc(n))
            self.stmt(n.get("body"), [], [])
            return
        if k == "Instance" and n.get("connections"):
            self.connections(n)
        for key, v in n.items():
            if isinstance(v, (dict, list)) and key != "connections":
                self.walk(v, scope)

    def events(self, pb):
        """Clock and reset of a process: its event list; an event signal its
        first if tests is the reset, the first other one the clock."""
        body = pb.get("body") or {}
        if body.get("kind") != "Timed":
            return
        tm = body.get("timing") or {}
        evs = tm.get("events") if tm.get("kind") == "EventList" else [tm]
        sigs = []
        for e in evs or []:
            if not (isinstance(e, dict) and e.get("kind") == "SignalEvent"):
                return
            if e.get("edge") not in ("PosEdge", "NegEdge"):
                return  # level-sensitive (always @(a or b)): logic, no clock
            x = self.reads(e.get("expr"), [], [])
            if x:
                sigs.append((_EDGE[e["edge"]], base(x[0])))
        if not sigs:
            return
        first = body.get("stmt")
        while isinstance(first, dict) and first.get("kind") in ("Block", "List"):
            inner = first.get("body") if first.get("kind") == "Block" else (first.get("list") or [None])[0]
            first = inner
        tested = set()
        if isinstance(first, dict) and first.get("kind") == "Conditional":
            tested = set(base(x) for x in self.reads([c.get("expr") for c in first.get("conditions") or []], [], []))
        pid = "%s|%s" % (self.scope, self.proc[1])
        if len(sigs) > 1 and not tested & set(x[1] for x in sigs):
            return  # several edges and none tested first: which one is the clock is a guess
        for edge, sig in sigs:
            if sig in tested and len(sigs) > 1:
                self.ix._rst.setdefault(pid, sig)
                self.ix._rstedge.setdefault(pid, edge)
            elif pid not in self.ix._clk:
                self.ix._clk[pid] = (edge, sig)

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
            self.ix._proc[loc] = ("port", loc)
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
                xs = self.reads(e, [], side) + side
                if xs and not self.plain_ref(e):
                    self.ix._opaque.add("%s|%s" % (inner, loc))
                for x in xs:
                    self.ix._add(self.ix._drv, inner, ("port", loc, name, x))
                    self.ix._add(self.ix._lds, base(x), ("port", loc, name, inner))
                if not xs:  # tied to a constant: a port row with nothing behind it
                    self.ix._add(self.ix._drv, inner, ("port", loc, name, ""))
                    c = self.const_value(e)
                    if c is not None:
                        self.ix._const.setdefault(inner, {})[loc] = c


_CONST = re.compile(r"^(\d*'[sS]?[bBdDhHoO])?[0-9a-fA-F_]+$")
_PROC_KIND = {"AlwaysFF": "always_ff", "AlwaysComb": "always_comb", "AlwaysLatch": "always_latch",
              "Always": "always", "Initial": "initial"}
_EDGE = {"PosEdge": "posedge", "NegEdge": "negedge", "BothEdges": "edge", "None": "edge"}


_BASE_W = {"logic": 1, "reg": 1, "bit": 1, "wire": 1, "tri": 1, "wand": 1, "wor": 1, "uwire": 1,
           "byte": 8, "shortint": 16, "int": 32, "integer": 32, "longint": 64, "time": 64}
_PACKED = re.compile(r"^([A-Za-z_]\w*)(?: (?:signed|unsigned))?((?:\[-?\d+:-?\d+\])*)$")


def _members(body):
    """The member declarations of a struct body text (split on ';' outside braces)."""
    out, depth, cur = [], 0, ""
    for ch in body:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        if ch == ";" and depth == 0:
            if cur.strip():
                out.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def _drop_invalid(n):
    """n with every {"kind": "Invalid", "child": X} replaced by X: slang wraps
    a statement or expression it could not fully compile (a name from a
    missing package) that way, and the statement itself is still there."""
    if isinstance(n, list):
        return [_drop_invalid(v) for v in n]
    if isinstance(n, dict):
        while n.get("kind") == "Invalid" and isinstance(n.get("child"), dict):
            n = n["child"]
        for k, v in n.items():
            if isinstance(v, (dict, list)):
                n[k] = _drop_invalid(v)
    return n


_DIMS = re.compile(r"\[(-?\d+):(-?\d+)\]")


def _sizes(text):
    return [abs(int(h) - int(l)) + 1 for l, h in _DIMS.findall(text)]


def type_info(t, aliases, _depth=0):
    """(width, elem, unpacked) of a slang type text: width the bits of the
    packed part, elem the bits one index of the packed part selects,
    unpacked the sizes of the unpacked dimensions outermost first (None for
    a dynamic one); typedefs and enums resolved through aliases (addr ->
    target). (None, None, []) parts that cannot be told."""
    if not t or _depth > 16:
        return None, None, []
    t = t.strip()
    unp = []
    cut = t.find("$[")
    if cut >= 0:
        unp = [None if not re.match(r"^\[-?\d+:-?\d+\]$", x) else _sizes(x)[0]
               for x in re.findall(r"\[[^\]]*\]", t[cut + 1:])]
        t = t[:cut]
    if t.startswith(("struct packed{", "union packed{")):
        w = width_of(t, aliases, _depth)
        return w, (1 if w else None), unp
    m = re.match(r"^(\d+) [^\[\s]+((?:\[-?\d+:-?\d+\])*)$", t)  # a typedef or enum by address, maybe [n:m]...
    if m:
        aw, ae, aunp = type_info(aliases.get(m.group(1)), aliases, _depth + 1)
        dims = _sizes(m.group(2))
        if not dims:
            return aw, ae, unp + aunp
        if aw is None:
            return None, None, unp + aunp
        w = aw
        for x in dims:
            w *= x
        return w, w // dims[0], unp + aunp
    m = _PACKED.match(t)
    if not m or m.group(1) not in _BASE_W:
        return None, None, unp
    w = _BASE_W[m.group(1)]
    dims = _sizes(m.group(2))
    for x in dims:
        w *= x
    return w, (w // dims[0] if dims else 1), unp


def width_of(t, aliases, _depth=0):
    """Bits in a slang type text (packed part only; the unpacked $[..]
    dimensions are apart): logic[7:0] 8, logic[2:0][3:0] 12, int 32, a
    typedef or enum by its target, a packed struct the sum of its members, a
    packed union the widest; None when it cannot be told."""
    if not t or _depth > 16:
        return None
    t = t.strip()
    for kw, agg in (("struct packed{", sum), ("union packed{", max)):
        if t.startswith(kw):
            depth, end = 0, None
            for i, ch in enumerate(t):
                depth += (ch == "{") - (ch == "}")
                if ch == "}" and depth == 0:
                    end = i
                    break
            if end is None:
                return None
            ws = [width_of(m.rsplit(" ", 1)[0] if " " in m else None, aliases, _depth + 1)
                  for m in _members(t[len(kw):end])]
            return agg(ws) if ws and None not in ws else None
    if t.find("$[") >= 0:
        t = t[:t.find("$[")]
    if re.match(r"^\d+ ", t):  # a typedef or enum, by address
        return type_info(t, aliases, _depth)[0]
    m = _PACKED.match(t)
    if not m or m.group(1) not in _BASE_W:
        return None
    w = _BASE_W[m.group(1)]
    for lo, hi in re.findall(r"\[(-?\d+):(-?\d+)\]", m.group(2)):
        w *= abs(int(hi) - int(lo)) + 1
    return w


def _unpacked(t):
    """'logic[3:0]$[0:1][2]' -> [(0, 1), (0, 1)]: the unpacked dimensions."""
    if not isinstance(t, str) or "$" not in t:
        return []
    out = []
    for m in re.finditer(r"\[(-?\d+)(?::(-?\d+))?\]", t.split("$", 1)[1]):
        a, b = int(m.group(1)), m.group(2)
        out.append((min(a, int(b)), max(a, int(b))) if b is not None else (0, a - 1))
    return out
_INT = re.compile(r"^(?:\d*'[sS]?([bBdDhHoO]))?([0-9a-fA-F_]+)$")


def _const_int(e):
    """The integer value slang computed for expression e, or None."""
    c = e.get("constant") if isinstance(e, dict) else None
    m = _INT.match(c or "")
    if not m:
        return None
    radix = {"b": 2, "o": 8, "d": 10, "h": 16}.get((m.group(1) or "d").lower(), 10)
    try:
        return int(m.group(2).replace("_", ""), radix)
    except ValueError:
        return None


def _is_zero(c):
    return set(re.sub(r"^\d*'[sS]?[bBdDhHoO]", "", c).replace("_", "")) <= set("0")


def _load_json_stream(path):
    """slang --ast-json with several --ast-json-scope writes one JSON value per
    scope, separated by commas and no enclosing [ ]: every value, in order."""
    import json
    with open(path, encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    dec, out, i, n = json.JSONDecoder(), [], 0, len(text)
    while True:
        while i < n and (text[i].isspace() or text[i] == ","):
            i += 1
        if i >= n:
            return out
        obj, i = dec.raw_decode(text, i)
        out.append(obj)


def _roots(ast):
    if isinstance(ast, dict) and "design" in ast:
        return ast["design"]
    return ast


def index_from_ast(ast, cwd, scopes=()):
    """Index of the slang --ast-json output ast (json.load'ed); file names in
    it are relative to cwd, where slang ran. scopes: the --ast-json-scope
    values, in order: a deep one (top.u_core) names its root instance by the
    whole path, as slang names it by its last part."""
    b = _Builder(cwd)
    vals = _drop_invalid(ast if isinstance(ast, list) else [ast])
    roots = []
    for i, v in enumerate(vals):
        parent = scopes[i].rsplit(".", 1)[0] if i < len(scopes) and "." in scopes[i] else ""
        if isinstance(v, dict) and "design" in v:
            v = v["design"]
        roots.append((parent, v))
        b.names(v, parent)
    for parent, v in roots:
        b.walk(v, parent)
    for u in b.unknown_ports:
        for pc in u.get("ports") or []:
            b.ix._unkconn.update(base(x) for x in b.reads(pc.get("expr"), [], []))
    for d in b.ix._decl.values():
        w, elem, unp = type_info(d[0], b.aliases)
        d[1], d[2], d[5] = w, "".join("x%s" % (u if u is not None else "?") for u in unp), elem
        d[4] = b.pdir.get(d.pop(), d[4])
    deep = [t for t in scopes if "." in t]
    b.ix._tops = sorted(set([i for i in b.ix._inst if "." not in i] + [t for t in deep if t in b.ix._inst]))
    for t, args, proc in b.inits:
        if not any(r[0] == "data" for r in b.ix._drv.get(t, ())):
            b.proc, b.conds = proc, []
            b.assign(*args)
    for (reg, nxt), trans in b.fsm_cand.items():
        own = [r for r in b.ix._drv.get(reg, ()) if r[0] == "data"]
        if reg not in b.ix._fsm and own and all(r[3] == nxt for r in own):
            b.ix._fsm[reg] = {"reset": None, "states": [], "trans": trans, "via": nxt}
    for reg, f in b.ix._fsm.items():
        rst = b.ix.reset(reg)
        inside = set(t[3] for t in f["trans"])
        for loc, c in b.lit.get(reg, {}).items():
            if loc in inside:
                continue
            conds = b.ix._conds.get(loc, [])
            if f["reset"] is None and (not rst or any(rst.rsplit(".", 1)[-1] in x for x in conds)):
                f["reset"], f["reset_loc"] = c, loc
        states = []
        for x in [f["reset"]] + [t[0] for t in f["trans"]] + [t[1] for t in f["trans"]]:
            if x and x != "default" and x not in states:
                states.append(x)
        f["states"] = states
    # ctrl rows carried their read list as a 5th field while building
    for tab in (b.ix._drv, b.ix._lds):
        for k, rows in tab.items():
            out, have = [], set()
            for r in rows:
                r = tuple(r[:4])
                if r not in have:
                    have.add(r)
                    out.append(r)
            tab[k] = out
    b.ix._have = {}
    return b.ix


# ---------------------------------------------------------------- classes

_QUEUE_METHODS = ("push_back", "push_front", "pop_back", "pop_front", "insert", "delete",
                  "shuffle", "sort", "rsort", "reverse")


class ClassIndex(object):
    """Classes of a compile: base classes, fields, and the class-method
    statements that write each field (objq writers). Class names are
    'pkg.cls' ('$unit.cls' outside packages), as objq prints them."""

    def __init__(self):
        self.classes = set()
        self.files = set()
        self.notes = []
        self.errors = []
        self._base = {}    # class -> base class
        self._fields = {}  # class -> fields it declares
        self._writes = {}  # "declaring class.field" -> [[class, method, file:line, statement]]

    def base(self, cls):
        return self._base.get(cls)

    def _chain(self, cls):
        seen = set()
        while cls and cls not in seen:
            seen.add(cls)
            yield cls
            cls = self._base.get(cls)

    def has_field(self, cls, field):
        return any(field in self._fields.get(c, ()) for c in self._chain(cls))

    def writers(self, cls, field):
        """[(class, method, file:line, statement)] writing cls's field, from
        the nearest class up the base chain that declares it."""
        for c in self._chain(cls):
            if field in self._fields.get(c, ()):
                return [tuple(w) for w in self._writes.get(c + "." + field, [])]
        return []

    def to_json(self):
        return {"classes": sorted(self.classes), "files": sorted(self.files), "base": self._base,
                "fields": self._fields, "writes": self._writes}

    @classmethod
    def from_json(cls, d):
        ci = cls()
        ci.classes, ci.files = set(d["classes"]), set(d["files"])
        ci._base, ci._fields, ci._writes = d["base"], d["fields"], d["writes"]
        return ci


def classes_from_ast(ast, cwd):
    """ClassIndex of an unscoped slang --ast-json output."""
    b = _Builder(cwd)
    ci = ClassIndex()
    name_of, prop, subs = {}, {}, []

    def scan(n, ctx):
        if isinstance(n, list):
            for v in n:
                scan(v, ctx)
            return
        if not isinstance(n, dict):
            return
        k = n.get("kind")
        if k == "Package" and n.get("name"):
            ctx = n["name"]
        elif k == "CompilationUnit":
            ctx = "$unit"
        elif k in ("Instance", "Definition") and n.get("name") and ctx == "$unit":
            ctx = n["name"]
        if k == "ClassType" and n.get("name"):
            full = "%s.%s" % (ctx or "$unit", n["name"])
            name_of[str(n.get("addr"))] = full
            ci.classes.add(full)
            ci._fields.setdefault(full, [])
            if n.get("baseClass"):
                ci._base[full] = n["baseClass"]  # resolved below
            for m in n.get("members") or []:
                if isinstance(m, dict) and m.get("kind") == "ClassProperty" and m.get("name"):
                    prop[str(m.get("addr"))] = (full, m["name"])
                    ci._fields[full].append(m["name"])
                elif isinstance(m, dict) and m.get("kind") == "Subroutine":
                    subs.append((full, m))
                elif isinstance(m, dict) and m.get("kind") == "MethodPrototype" and isinstance(m.get("subroutine"), dict):
                    subs.append((full, m["subroutine"]))  # extern: the body defined outside the class
            return
        for v in n.values():
            if isinstance(v, (dict, list)):
                scan(v, ctx)

    scan(ast, None)
    for c, bref in list(ci._base.items()):
        a, _, nm = str(bref).partition(" ")
        ci._base[c] = name_of.get(a) or nm or None

    def owner(e):
        while isinstance(e, dict) and e.get("kind") in _SEL:
            e = e.get("value")
        if not isinstance(e, dict):
            return None
        ref = e.get("member") if e.get("kind") == "MemberAccess" else e.get("symbol")
        return prop.get(str(ref or "").split(" ", 1)[0])

    def walk(s, cls, meth):
        if isinstance(s, list):
            for v in s:
                walk(v, cls, meth)
            return
        if not isinstance(s, dict):
            return
        k = s.get("kind")
        hit = None
        if k == "ExpressionStatement":
            e = s.get("expr") or {}
            ek = e.get("kind")
            if ek == "Assignment":
                hit = owner(e.get("left"))
            elif ek == "UnaryOp" and e.get("op") in _INC:
                hit = owner(e.get("operand"))
            elif ek == "Call" and e.get("subroutine") in _QUEUE_METHODS and e.get("arguments"):
                hit = owner(e["arguments"][0])
        elif k == "ProceduralAssign":
            hit = owner((s.get("assignment") or {}).get("left"))
        if hit:
            ci._writes.setdefault("%s.%s" % hit, []).append([cls, meth, b.loc(s), b.text(s)])
            return
        for v in s.values():
            if isinstance(v, (dict, list)):
                walk(v, cls, meth)

    for cls, sub in subs:
        walk(sub.get("body"), cls, sub.get("name") or "")
    ci.files = b.ix.files
    return ci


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
    """One note naming how many sources changed after the compile."""
    changed = [f for f in sorted(ix.files) if (_mtime(f) or 0) > built]
    if not changed:
        return []
    return ["%d source(s) changed after the compile (first: %s): statements and file:line come "
            "from the edited sources and may not match the simulation" % (len(changed), changed[0])]


def load(daidir, tops):
    """The Index of the design compiled into daidir (scoped to tops), from
    the cache when vcs_rebuild, the sources and slang are unchanged, else
    from a new slang run. Raises SlangUnavailable with the reason."""
    return _load(daidir, tops, "design", Index, index_from_ast)


def load_classes(daidir):
    """The ClassIndex of the classes compiled into daidir: one slang run
    without --ast-json-scope (classes live in packages, which cannot be
    scoped), cached apart from the design index."""
    return _load(daidir, [], "classes", ClassIndex, classes_from_ast)


def load_sources(args, cwd, scopes=()):
    """The Index of the design args name (HDL files, directories, -f lists,
    or a compile command; see source_args), relative to cwd, scoped to
    scopes when given. Cached until a file slang read, a -f list, the
    expanded file list or slang changes. Raises SlangUnavailable."""
    import hashlib

    cwd = os.path.abspath(cwd)
    scopes = [t for t in scopes if not t.startswith("$")]
    slang = _find_slang_or_raise()
    words = source_args(args, cwd)
    lists = _list_files(words, cwd)
    key = hashlib.sha1("\0".join(["sources", cwd] + list(args) + ["|"] + list(scopes)
                                  + [os.path.realpath(slang)]).encode()).hexdigest()
    stamp = {"words": words, "lists": dict((f, _mtime(f)) for f in lists), "scopes": list(scopes)}

    def command(jpath, dpath):
        return sources_command(args, cwd, scopes, jpath, slang, COMPAT, os.environ.get("FSDBQ_UVM"), dpath)
    return _cached(key, stamp, slang, command, Index, lambda ast, c: index_from_ast(ast, c, scopes), None)


def _find_slang_or_raise():
    slang = find_slang()
    sid = _slang_id(slang) if slang else None
    if sid is None or not os.access(sid[0], os.X_OK):
        raise SlangUnavailable("slang not found%s" % (": %s" % slang if slang else
                                                       " (set FSDBQ_SLANG, or put slang on PATH)"))
    return slang


def _load(daidir, tops, kind, cls, build):
    import hashlib

    # $object_root, $unit, $root: no design scope, and slang stops on the first one it cannot parse
    tops = [t for t in tops if not t.startswith("$")]
    rebuild = os.path.join(daidir, "vcs_rebuild")
    built = _mtime(rebuild)
    if built is None:
        raise SlangUnavailable("no vcs_rebuild in %s" % daidir)
    slang = _find_slang_or_raise()
    key = hashlib.sha1("\0".join([kind, os.path.realpath(daidir)] + list(tops)
                                  + [os.path.realpath(slang)]).encode()).hexdigest()

    def command(jpath, dpath):
        return build_command(daidir, tops, jpath, slang, COMPAT, os.environ.get("FSDBQ_UVM"), dpath)
    return _cached(key, {"rebuild": built, "tops": list(tops)}, slang, command, cls, build, built)


def _cached(key, stamp, slang, command, cls, build, built):
    """cls from the cache record key when its stamp (stamp + format, slang,
    FSDBQ_UVM, vcs-compat.f) and every file slang read are unchanged, else
    build(ast, cwd) from a new run of command(json_out, deps_out) -> (argv,
    cwd). built: the compile's time, for the sources-changed notes (None:
    no compile to compare with)."""
    import json
    import subprocess
    import tempfile

    cdir = _cache_dir()
    cfile = os.path.join(cdir, key + ".json")
    stamp = dict(stamp, format=FORMAT, slang=_slang_id(slang), uvm=os.environ.get("FSDBQ_UVM", ""),
                 compat=_mtime(COMPAT))
    notes = (lambda ix: _changed_notes(ix, built)) if built is not None else (lambda ix: [])
    try:
        with open(cfile, encoding="utf-8") as fh:
            rec = json.load(fh)
        if rec.get("stamp") == stamp and all(_mtime(f) == t for f, t in rec["files"].items()):
            ix = cls.from_json(rec["index"])
            ix.errors = rec.get("errors", [])
            ix.notes = notes(ix)
            return ix
    except (IOError, OSError, ValueError, KeyError):
        pass

    try:
        if not os.path.isdir(cdir):
            os.makedirs(cdir)
    except OSError:
        pass  # another fsdbq made it, or the cache is unusable: then run uncached
    usable = os.path.isdir(cdir) and os.access(cdir, os.W_OK)
    fd, jpath = tempfile.mkstemp(prefix=key + ".", suffix=".ast", dir=cdir if usable else None)
    os.close(fd)
    dpath = jpath + ".deps"
    try:
        argv, cwd = command(jpath, dpath)
        if not os.path.isdir(cwd):
            raise SlangUnavailable("compile directory %s does not exist" % cwd)
        p = subprocess.run(argv, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           universal_newlines=True, errors="replace")
        out = p.stdout or ""
        if os.path.getsize(jpath) == 0:
            last = [ln for ln in out.splitlines() if ln.strip()][-1:] or [""]
            raise SlangUnavailable("slang produced no AST (exit %d): %s" % (p.returncode, last[0].strip()))
        ix = build(_load_json_stream(jpath), cwd)
        try:  # every file slang read, include files too: the stamp and the notes watch them
            with open(dpath, encoding="utf-8", errors="replace") as fh:
                ix.files.update(os.path.realpath(os.path.join(cwd, ln.strip())) for ln in fh if ln.strip())
        except (IOError, OSError):
            pass
    finally:
        for p in (jpath, dpath):
            if os.path.exists(p):
                os.remove(p)
    ix.errors = [ln.strip() for ln in out.splitlines() if ": error:" in ln]
    rec = {"stamp": stamp, "files": {f: _mtime(f) for f in ix.files},
           "errors": ix.errors, "index": ix.to_json()}
    if usable:
        try:
            fd, tmp = tempfile.mkstemp(prefix=key + ".", suffix=".tmp", dir=cdir)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(rec, fh)
            os.rename(tmp, cfile)
        except OSError:
            pass  # a full or read-only cache only costs the next run a rebuild
    ix.notes = notes(ix)
    return ix
