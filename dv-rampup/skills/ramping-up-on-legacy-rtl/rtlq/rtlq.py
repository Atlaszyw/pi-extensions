#!/usr/bin/env python3
"""rtlq - questions about RTL answered by slang, with no simulation.

    rtlq <command> [args] <sources...> [--top M] [--scope S] [--cwd D] [--max N]
    rtlq <command> [args] --cmd '<compile command>' [--cwd D] [--scope S]

Sources: HDL files, directories (every HDL file under them), -f/-F lists,
+incdir+, +define+, -y/-v, -timescale=, or a whole compile command (--cmd).
Output: a header line and tab-separated rows ('-' for an empty cell,
'(none)' when there is no row), '# note:' lines first. Exit 0 ok, 1 usage,
2 a name not in the design, 3 slang unavailable or no AST. See rtlq.md.

Python 3.6 compatible, standard library only. The same file is copied into
dv-vp and dv-rampup (dv-debug/scripts/sync-rtlq.sh): edit it here only.
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import slang_db as S  # noqa: E402

COLS = {
    "tree": ["instance", "module", "file:line"],
    "ports": ["port", "dir", "width", "type", "connected", "file:line"],
    "params": ["param", "value", "kind", "file:line"],
    "signals": ["signal", "kind", "width", "writer", "file:line"],
    "procs": ["process", "kind", "clock", "reset", "writes"],
    "drivers": ["signal", "kind", "file:line", "statement", "reads"],
    "loads": ["signal", "kind", "file:line", "statement", "drives"],
    "depends": ["step", "signal", "file:line", "statement"],
    "fsm": ["register", "states", "reset", "transitions", "closed", "file:line"],
    "fsm-reg": ["from", "to", "cond", "file:line"],
    "clocks": ["clock", "edge", "registers", "resets", "file:line"],
    "cdc": ["signal", "from_clock", "to_clock", "read_at", "sync"],
    "uninit": ["register", "clock", "reset", "status", "file:line"],
}

USAGE = {
    "tree": "rtlq tree [INST] [--depth N] SOURCES",
    "ports": "rtlq ports INST SOURCES",
    "params": "rtlq params [INST] SOURCES",
    "signals": "rtlq signals INST [--match RE] SOURCES",
    "procs": "rtlq procs INST SOURCES",
    "drivers": "rtlq drivers SIG SOURCES",
    "loads": "rtlq loads SIG SOURCES",
    "depends": "rtlq depends SIG FROM [--through-regs] SOURCES",
    "fsm": "rtlq fsm [INST|REG] SOURCES",
    "clocks": "rtlq clocks [INST] SOURCES",
    "cdc": "rtlq cdc [INST] SOURCES",
    "uninit": "rtlq uninit [INST] SOURCES",
}

# (least, most) positional arguments of each command
_ARITY = {"tree": (0, 1), "ports": (1, 1), "params": (0, 1), "signals": (1, 1), "procs": (1, 1),
          "drivers": (1, 1), "loads": (1, 1), "depends": (2, 2), "fsm": (0, 1), "clocks": (0, 1),
          "cdc": (0, 1), "uninit": (0, 1)}

_SRC_ARG = ("-f", "-F", "-y", "-v", "-top", "--top")
_SRC_PREFIX = ("+incdir+", "+define+", "+libext+", "-timescale=")
_HDL = (".v", ".sv", ".vp", ".svp", ".vg", ".vo", ".verilog", ".vlog", ".svh", ".vh")


class Usage(Exception):
    pass


class NotFound(Exception):
    def __init__(self, msg, candidates=()):
        Exception.__init__(self, msg)
        self.candidates = list(candidates)


# ---------------------------------------------------------------- names

def resolve(ix, name, kinds=("signal", "instance")):
    """The full name name stands for: itself, a top + '.' + name, or the one
    indexed name ending in '.' + name. Raises NotFound with same-leaf
    candidates when there is none or more than one."""
    insts = ix.instances()
    gens = ix.scopes()

    def hit(n):
        if "instance" in kinds and (n in insts or n in gens):
            return n
        if "signal" in kinds:
            return ix.known(n) if n in ix.names or ix.known(n) else None
        return None

    h = hit(name)
    if h:
        return h
    hits = sorted(set(x for x in (hit(t + "." + name) for t in ix.tops()) if x))
    if not hits:
        pool = (list(ix.names) if "signal" in kinds else []) + (list(insts) + list(gens) if "instance" in kinds else [])
        hits = sorted(n for n in pool if n.endswith("." + name))
    if len(hits) == 1:
        return hits[0]
    leaf = S.base(name).rsplit(".", 1)[-1]
    pool = (list(ix.names) if "signal" in kinds else []) + (list(insts) if "instance" in kinds else [])
    same = sorted(n for n in pool if n.rsplit(".", 1)[-1] == leaf)
    if hits:
        raise NotFound("%s is ambiguous: %d names end with it" % (name, len(hits)), hits)
    raise NotFound("%s is not in the design" % name, same)


def short(name, inst):
    """name relative to inst when it is inside inst."""
    if name and inst and name.startswith(inst + "."):
        return name[len(inst) + 1:]
    return name


def _type_text(t):
    t = re.sub(r"^\d+ ", "", t or "")
    if t.startswith(("struct", "union")):
        return t.split("{", 1)[0]
    return t.split("$", 1)[0]


def _width_text(d):
    return "%s%s" % ("?" if d["width"] is None else d["width"], d["unpacked"])


def _loc_key(loc):
    f, _, ln = (loc or "").rpartition(":")
    return (f, int(ln) if ln.isdigit() else 0)


# ---------------------------------------------------------------- rows

def rows_tree(ix, inst=None, depth=0):
    """[(instance, module, file:line)] under inst (all when None), depth
    counted in instance hops from inst (or from the tops); 0 = unlimited."""
    insts = ix.instances()

    def hops(n):
        parts = n.split(".")
        return sum(1 for i in range(1, len(parts) + 1) if ".".join(parts[:i]) in insts)

    base_hops = hops(inst) if inst else 1
    out = []
    for n in sorted(insts):
        if inst and not (n == inst or n.startswith(inst + ".")):
            continue
        if depth and hops(n) - base_hops > depth:
            continue
        out.append((n, insts[n][0], insts[n][1]))
    return out


def rows_ports(ix, inst):
    out = []
    for n in ix.declared(inst):
        d = ix.decl(n)
        if d["kind"] not in ("in", "out", "inout", "ref"):
            continue
        if d["kind"] == "out":
            other = [r[3] for r in ix.own_loads(n) if r[0] == "port"]
        else:
            other = [r[3] for r in ix.own_drivers(n) if r[0] == "port"]
        conn = ",".join(sorted(set(x for x in other if x)))
        if not conn and ix.tied(n) is not None:
            conn = ix.tied(n)
        out.append((short(n, inst), d["kind"], _width_text(d), _type_text(d["type"]), conn, d["loc"]))
    return out


def rows_params(ix, inst=None):
    if inst:
        return [tuple(p) for p in ix.params_of(inst)]
    out = []
    for i in sorted(ix.instances()):
        out += [("%s.%s" % (i, p[0]),) + tuple(p[1:]) for p in ix.params_of(i)]
    return out


def writer(ix, n, inst):
    """How the signal n is written: ff@<edge> <clock>, ff, comb, latch,
    assign, init, task, port (only through a port), multi (by more than one
    process), ? (wired to a module that is not in the sources, which may
    drive it), '-' (never written)."""
    rows = ix.own_drivers(n)
    procs = []
    for r in rows:
        if r[0] == "data":
            p = ix.proc(r[1])
            if p and p not in procs:
                procs.append(p)
    if len(set(p[1] for p in procs)) > 1:
        return "multi"
    if not procs:
        if n in ix.unknown_connected():
            return "?"
        return "port" if any(r[0] == "port" for r in rows) else "-"
    k = procs[0][0]
    c = ix.clock(n)
    if c:
        return "ff@%s %s" % (c[0], short(c[1], inst))
    return {"always_ff": "ff", "always_comb": "comb", "always": "comb", "always_latch": "latch",
            "assign": "assign", "initial": "init", "init": "init", "subroutine": "task"}.get(k, k)


def rows_signals(ix, inst, match=None):
    rx = re.compile(match) if match else None
    out = []
    for n in ix.declared(inst):
        leaf = short(n, inst)
        if rx and not rx.search(leaf):
            continue
        d = ix.decl(n)
        out.append((leaf, d["kind"], _width_text(d), writer(ix, n, inst), d["loc"]))
    return out


def rows_procs(ix, inst):
    """[(process file:line, kind, clock, reset, written signals)] of the
    processes that write the signals of inst."""
    procs = {}
    for n in ix.declared(inst):
        for r in ix.own_drivers(n):
            p = ix.proc(r[1]) if r[0] == "data" else None
            if not p:
                continue
            e = procs.setdefault(p[1], [p[0], [], set()])
            e[1] += [x for x in ix.writer_scopes(n) if x not in e[1]]
            e[2].add(short(n, inst))
    out = []
    for pid in sorted(procs, key=_loc_key):
        kind, scopes, writes = procs[pid]
        c = rst = None
        for sc in scopes:
            c = c or ix.proc_clock(sc, pid)
            rst = rst or ix.proc_reset(sc, pid)
        out.append((pid, kind, "%s %s" % (c[0], short(c[1], inst)) if c else None,
                    short(rst, inst) if rst else None, ",".join(sorted(writes))))
    return out


def _stmt_rows(ix, rows, name):
    out = []
    for r in rows:
        out.append((name, r[0], r[1], r[2], r[3]))  # a port row's statement is the port name, as in fsdbq
    return out


def rows_drivers(ix, sig):
    return _stmt_rows(ix, ix.drivers(sig), sig)


def rows_loads(ix, sig):
    return _stmt_rows(ix, ix.loads(sig), sig)


def rows_depends(ix, sig, frm, through_regs=False):
    """The shortest chain of driver statements by which sig reads frm:
    [(step, signal, file:line, statement)], sig first; [] when sig does not
    depend on frm. Only combinational statements (assign, always_comb,
    ports) are followed unless through_regs: a register's value in a cycle
    does not depend on what it reads in that cycle."""
    from collections import deque

    prev = {sig: None}
    q = deque([sig])
    while q:
        n = q.popleft()
        if n == frm:
            break
        clocked = ix.clock(n) is not None
        for r in ix.own_drivers(n):
            if r[0] == "port":
                reads = [r[3]] if r[3] else []
            else:
                p = ix.proc(r[1])
                kind = p[0] if p else ""
                if kind in ("initial", "init"):
                    continue
                if not through_regs and (clocked or kind == "always_ff"):
                    continue
                reads = [x for x in r[3].split(",") if x]
            for x in reads:
                x = S.base(x)
                if x not in prev:
                    prev[x] = (n, r)
                    q.append(x)
    if frm not in prev or frm == sig:
        return []
    chain, x = [], frm
    while prev[x]:
        n, r = prev[x]
        chain.append((n, r))
        x = n
    chain.reverse()
    return [(i + 1, n, r[1], r[2] if r[0] != "port" else ".%s(%s)" % (r[2], r[3]))
            for i, (n, r) in enumerate(chain)]


# ---------------------------------------------------------------- analyses

def _under(n, inst):
    return not inst or n == inst or n.startswith(inst + ".")


def clock_source(ix, sig):
    """The net a clock comes from: up through ports and plain assigns
    (assign c = clk;) until something else drives it."""
    seen, n = set(), sig
    while n not in seen:
        seen.add(n)
        rows = ix.own_drivers(n)
        data = [r for r in rows if r[0] == "data"]
        ports = [r for r in rows if r[0] == "port" and r[3]]
        if not data and len(ports) == 1:
            n = S.base(ports[0][3])
        elif len(data) == 1 and not ports and (ix.proc(data[0][1]) or ("",))[0] in ("assign", "always_comb", "always"):
            reads = [S.base(x) for x in data[0][3].split(",") if x]
            # a buffer (assign c = clk;) or a gate (clk & en, an ICG's clk & en_latched): the one
            # read named like a clock is the source; anything else ends the trace
            clk = [x for x in reads if len(reads) == 1 or _CLOCKISH.search(x.rsplit(".", 1)[-1])]
            if len(clk) != 1:
                return n
            n = clk[0]
        else:
            return n
    return n


_CLOCKISH = re.compile(r"clk|clock", re.I)


def registers(ix, inst=None):
    """Signals under inst written by a clocked process, sorted."""
    return sorted(n for n in ix.names if _under(n, inst) and ix.clock(n))


def rows_fsm(ix, inst=None):
    out = []
    for reg in ix.fsms():
        if not _under(reg, inst):
            continue
        f = ix.fsm(reg)
        d = ix.decl(reg)
        out.append((reg, ",".join(f["states"]), f["reset"], len(f["trans"]),
                    "yes" if ix.fsm_closed(reg) else "no", d["loc"] if d else None))
    return out


def rows_fsm_reg(ix, reg):
    return [(t[0], t[1], t[2], t[3]) for t in ix.fsm(reg)["trans"]]


def rows_clocks(ix, inst=None):
    """[(clock source, edges, registers, reset sources, first process)]."""
    dom = {}
    for n in registers(ix, inst):
        edge, clk = ix.clock(n)
        e = dom.setdefault(clock_source(ix, clk), [set(), 0, set(), []])
        e[0].add(edge)
        e[1] += 1
        rst = ix.reset(n)
        if rst:
            e[2].add(clock_source(ix, rst))
        e[3] += [r[1] for r in ix.own_drivers(n) if r[0] == "data"]
    out = []
    for c in sorted(dom):
        edges, cnt, rsts, locs = dom[c]
        first = sorted((ix.proc(l) or (None, l))[1] for l in locs)
        out.append((c, ",".join(sorted(edges)), cnt, ",".join(sorted(rsts)),
                    sorted(first, key=_loc_key)[0] if first else None))
    return out


def _copy_of(ix, reg, src):
    """Every data write of reg copies src unchanged (r <= src;), constants aside."""
    leaf = src.rsplit(".", 1)[-1]
    rows = [r for r in ix.own_drivers(reg) if r[0] == "data"]
    copies = 0
    for r in rows:
        reads = [S.base(x) for x in r[3].split(",") if x]
        if not reads:
            continue
        rhs = re.split(r"<=|(?<![=!<>])=(?!=)", r[2], maxsplit=1)[-1].strip().rstrip(";").strip()
        if reads != [src] or rhs != leaf:
            return False
        copies += 1
    return copies > 0


def _synchronizer(ix, r1, src, dom):
    """r1 <= src; and r1 is read only by registers of domain dom that copy it."""
    if not _copy_of(ix, r1, src):
        return False
    nxt = [r for r in ix.own_loads(r1) if r[0] in ("data", "ctrl")]
    stages = set(t for r in nxt for t in r[3].split(",") if t)
    return bool(stages) and all(ix.clock(t) and clock_source(ix, ix.clock(t)[1]) == dom
                                and _copy_of(ix, t, r1) for t in stages)


def rows_cdc(ix, inst=None):
    """Reads in one clock domain of what a register of another domain wrote,
    directly or through combinational logic and ports:
    [(signal read, from clock, to clock, read file:line, 2-flop|-)]."""
    out, seen = [], set()
    for src in registers(ix):
        a = clock_source(ix, ix.clock(src)[1])
        todo, visited = [src], set([src])
        while todo:
            n = todo.pop()
            for r in ix.own_loads(n):
                for t in [S.base(x) for x in r[3].split(",") if x]:
                    c = ix.clock(t)
                    if c is None:
                        if r[0] in ("data", "port", "ctrl") and t not in visited:
                            visited.add(t)
                            todo.append(t)
                        continue
                    if n in (c[1], ix.reset(t)):
                        continue  # the clock or the reset of t: an event, not data
                    b = clock_source(ix, c[1])
                    if b == a or not (_under(t, inst) or _under(n, inst)):
                        continue
                    key = (n, r[1], b)
                    if key in seen:
                        continue
                    seen.add(key)
                    sync = "2-flop" if r[0] == "data" and _synchronizer(ix, t, n, b) else None
                    out.append((n, a, b, r[1], sync))
    return sorted(out, key=lambda x: (x[0], _loc_key(x[3])))


def _split_top(c, op):
    """c split at op ('||' or '&&') outside parentheses."""
    parts, depth, cur, i = [], 0, "", 0
    while i < len(c):
        ch = c[i]
        depth += (ch == "(") - (ch == ")")
        if depth == 0 and c.startswith(op, i):
            parts.append(cur)
            cur, i = "", i + len(op)
            continue
        cur += ch
        i += 1
    return parts + [cur]


def _wrapped(c):
    """The inside of c when one pair of parentheses encloses all of it, else None."""
    if not (c.startswith("(") and c.endswith(")")):
        return None
    depth = 0
    for i, ch in enumerate(c):
        depth += (ch == "(") - (ch == ")")
        if depth == 0 and i < len(c) - 1:
            return None
    return c[1:-1].strip()


def _holds(cond, leaf, active):
    """Whether cond is true when the reset leaf is at its active level
    (0 or 1): forms x, !x, ~x, x == C, x != C, !( ... ), and || / && of
    them (other terms unknown); None when it cannot be told."""
    c = cond.strip()
    while _wrapped(c) is not None:
        c = _wrapped(c)
    for op, anyv in (("||", True), ("&&", False)):
        parts = _split_top(c, op)
        if len(parts) > 1:
            vs = [_holds(x, leaf, active) for x in parts]
            if anyv in vs:
                return anyv
            return (not anyv) if all(v == (not anyv) for v in vs) else None
    if c[:1] in ("!", "~") and _wrapped(c[1:].strip()) is not None:
        v = _holds(c[1:].strip(), leaf, active)
        return None if v is None else not v
    if c == leaf:
        return active == 1
    if re.match(r"^[!~]\s*%s$" % re.escape(leaf), c):
        return active == 0
    m = re.match(r"^%s\s*(==|!=)\s*(?:\d*'[bBdDhH])?([01])$" % re.escape(leaf), c)
    if m:
        eq = int(m.group(2)) == active
        return eq if m.group(1) == "==" else not eq
    return None


def rows_uninit(ix, inst=None):
    """Registers never given a value in their process's reset branch
    (not-reset), written by a clocked process with no reset event
    (no-reset), or whose reset branch could not be told (unknown: the
    reset test is a form it does not evaluate): [(register, clock, reset,
    status, first write)]."""
    out = []
    for n in registers(ix, inst):
        rows = [r for r in ix.own_drivers(n) if r[0] == "data"]
        edge, clk = ix.clock(n)
        rst = ix.reset(n)
        first = sorted((r[1] for r in rows), key=_loc_key)[0] if rows else None
        if not rst:
            out.append((n, clk, None, "no-reset", first))
            continue
        active = 0 if ix.reset_edge(n) == "negedge" else 1
        leaf = rst.rsplit(".", 1)[-1]
        verdicts = []
        for r in rows:
            conds = ix.stmt_conditions(r[1], r[2])
            verdicts.append(_holds(conds[0], leaf, active) if conds else False)
        if True in verdicts:
            continue
        out.append((n, clk, rst, "unknown" if None in verdicts else "not-reset", first))
    return out


# ---------------------------------------------------------------- command line

def _rel(loc, cwd):
    if not loc or ":" not in loc:
        return loc
    f, _, ln = loc.rpartition(":")
    root = os.path.realpath(cwd)
    if f.startswith(root + os.sep):
        f = os.path.relpath(f, root)
    return "%s:%s" % (f, ln)


def _is_source(w, cwd):
    p = os.path.join(cwd, w)
    return os.path.isdir(p) or (w.lower().endswith(_HDL) and os.path.exists(p))


_VALUE_OPTS = ("--max", "--depth", "--match", "--scope", "--cwd", "--cmd", "--top")


def parse(argv):
    """(command, positional args, options, source args). --opt=value is
    --opt value (the MCP server writes options that way)."""
    words = []
    for w in argv:
        name, eq, val = w.partition("=")
        words += [name, val] if eq and name in _VALUE_OPTS else [w]
    argv = words
    opt = {"max": 200, "depth": 0, "match": None, "through": False, "scope": [], "cwd": None}
    if "--cwd" in argv[:-1]:
        opt["cwd"] = argv[argv.index("--cwd") + 1]
    cwd = opt["cwd"] or os.getcwd()
    src, pos, i = [], [], 0
    while i < len(argv):
        w = argv[i]
        val = argv[i + 1] if i + 1 < len(argv) else None
        if w in ("--max", "--depth", "--match", "--scope", "--cwd", "--cmd") + _SRC_ARG:
            if val is None:
                raise Usage("%s needs a value" % w)
            if w in ("--max", "--depth"):
                if not val.isdigit():
                    raise Usage("%s takes a number" % w)
                opt[w[2:]] = int(val)
            elif w == "--match":
                opt["match"] = val
            elif w == "--scope":
                opt["scope"].append(val)
            elif w == "--cmd":
                src.append(val)
            elif w in _SRC_ARG:
                src += ["-top" if w == "--top" else w, val]
            i += 2
            continue
        if w == "--through-regs":
            opt["through"] = True
        elif w in ("-h", "--help"):
            raise Usage("")
        elif w.startswith(_SRC_PREFIX) or _is_source(w, cwd):
            src.append(w)
        elif w.startswith("-") and len(w) > 1:
            raise Usage("unknown option %s" % w)
        else:
            pos.append(w)
        i += 1
    if not pos:
        raise Usage("no command")
    cmd, args = pos[0], pos[1:]
    if cmd not in _ARITY:
        raise Usage("unknown command %s" % cmd)
    lo, hi = _ARITY[cmd]
    if not lo <= len(args) <= hi:
        raise Usage("%s takes %s" % (cmd, USAGE[cmd]))
    if not src:
        raise Usage("no sources (HDL files, a directory, -f LIST or --cmd '<compile command>')")
    return cmd, args, opt, src


_POS = {"tree": [("instance", "?", "the instance to list below (default: every top)")],
        "ports": [("instance", None, "the instance")],
        "params": [("instance", "?", "the instance (default: every instance)")],
        "signals": [("instance", None, "the instance or one of its generate blocks")],
        "procs": [("instance", None, "the instance or one of its generate blocks")],
        "drivers": [("signal", None, "the signal (full hierarchical name; a unique short name works)")],
        "loads": [("signal", None, "the signal (full hierarchical name; a unique short name works)")],
        "depends": [("signal", None, "the signal that may depend"), ("from_signal", None, "the signal it may read")],
        "fsm": [("name", "?", "an instance to list the state machines under, or a state register for its transitions")],
        "clocks": [("instance", "?", "the instance (default: the whole design)")],
        "cdc": [("instance", "?", "the instance (default: the whole design)")],
        "uninit": [("instance", "?", "the instance (default: the whole design)")]}


def build_parser():
    """The commands and their arguments as argparse, for tools that describe
    rtlq's interface (the MCP server); main() parses with parse()."""
    import argparse
    p = argparse.ArgumentParser(prog="rtlq", description="RTL questions answered by slang, no simulation")
    sub = p.add_subparsers(dest="command")
    for cmd in COLS:
        if cmd not in _ARITY:
            continue
        sp = sub.add_parser(cmd, help=USAGE[cmd])
        for name, nargs, hlp in _POS[cmd]:
            sp.add_argument(name, nargs=nargs, help=hlp)
        sp.add_argument("sources", nargs="*",
                        help="what to compile: RTL files, directories (every .v/.sv under them), -f lists, "
                             "+incdir+DIR, +define+X (or give cmd)")
        sp.add_argument("--cmd", help="a whole compile command (vcs/xrun/slang ...): its sources and options are used")
        sp.add_argument("--top", action="append", help="top module(s), when slang should not pick them")
        sp.add_argument("--scope", action="append", help="index only this hierarchy path (faster on a big testbench)")
        sp.add_argument("--max", type=int, default=200, help="rows to print (0: all)")
        if cmd == "tree":
            sp.add_argument("--depth", type=int, help="instance levels below the instance (0: all)")
        if cmd == "signals":
            sp.add_argument("--match", help="only signals whose name matches this regular expression")
        if cmd == "depends":
            sp.add_argument("--through-regs", action="store_true", help="also follow registers (a multi-cycle dependency)")
    return p


def emit(out, header, rows, max_rows, cwd, empty="(none)"):
    out.write("\t".join(header) + "\n")
    n = 0
    for r in rows:
        if max_rows and n >= max_rows:
            out.write("... %d more (narrow the query or raise --max)\n" % (len(rows) - n))
            return
        cells = []
        for h, c in zip(header, r):
            c = _rel(c, cwd) if h in ("file:line", "process", "read_at") and c else c
            cells.append("-" if c is None or c == "" else str(c).replace("\t", " ").replace("\n", " "))
        out.write("\t".join(cells) + "\n")
        n += 1
    if not n:
        out.write(empty + "\n")


def run(cmd, args, opt, ix, out, dropped=()):
    notes = []
    if ix.errors:
        notes.append("%d slang error(s) (first: %s): what uses a name slang could not resolve "
                     "(a missing package, include or macro) is missing or partial"
                     % (len(ix.errors), ix.errors[0]))
    unk = ix.unknown_modules()
    if unk:
        notes.append("%d instance(s) of modules not in the sources (first: %s, module %s, %s): "
                     "nothing inside them is indexed; signals wired to them show writer ?"
                     % (len(unk), unk[0][0], unk[0][1], _rel(unk[0][2], opt["cwd"] or os.getcwd())))
    if dropped:
        notes.append("slang cannot apply %s: parameter values and what depends on them may differ "
                     "from the simulation" % ", ".join(dropped))
    notes += ix.notes
    names = []
    for a in args:
        kinds = (("instance",) if cmd in ("tree", "ports", "params", "signals", "procs", "clocks", "cdc", "uninit")
                 else ("instance", "signal") if cmd == "fsm" else ("signal",))
        r = resolve(ix, a, kinds)
        if r != a and r != S.base(a):
            notes.append("%s is %s" % (a, r))
        names.append(r)
    if cmd == "tree":
        rows = rows_tree(ix, names[0] if names else None, opt["depth"])
    elif cmd == "ports":
        rows = rows_ports(ix, names[0])
    elif cmd == "params":
        rows = rows_params(ix, names[0] if names else None)
    elif cmd == "signals":
        rows = rows_signals(ix, names[0], opt["match"])
    elif cmd == "procs":
        rows = rows_procs(ix, names[0])
    elif cmd == "drivers":
        rows = rows_drivers(ix, names[0])
    elif cmd == "loads":
        rows = rows_loads(ix, names[0])
    elif cmd == "depends":
        rows = rows_depends(ix, names[0], names[1], opt["through"])
        if not rows:
            notes.append("%s does not depend on %s%s" % (
                names[0], names[1], "" if opt["through"] else
                " combinationally (--through-regs also follows registers)"))
    elif cmd == "fsm":
        if names and names[0] in ix.fsms():
            cmd, rows = "fsm-reg", rows_fsm_reg(ix, names[0])
        elif names and names[0] not in ix.instances():
            raise NotFound("%s is not a state machine register (rtlq fsm lists them)" % names[0])
        else:
            rows = rows_fsm(ix, names[0] if names else None)
    elif cmd == "clocks":
        rows = rows_clocks(ix, names[0] if names else None)
    elif cmd == "cdc":
        rows = rows_cdc(ix, names[0] if names else None)
    elif cmd == "uninit":
        rows = rows_uninit(ix, names[0] if names else None)
    for n in notes:
        out.write(("# note: " + n).replace("\t", " ").replace("\n", " ") + "\n")
    emit(out, COLS[cmd], rows, opt["max"], opt["cwd"] or os.getcwd())


def main(argv):
    try:
        cmd, args, opt, src = parse(argv)
    except Usage as e:
        if str(e):
            sys.stderr.write("rtlq: %s\n" % e)
        sys.stderr.write("usage:\n" + "".join("  %s\n" % USAGE[c] for c in sorted(USAGE)))
        return 1
    if opt["match"]:
        try:
            re.compile(opt["match"])
        except re.error as e:
            sys.stderr.write("rtlq: --match: %s\n" % e)
            return 1
    cwd = opt["cwd"] or os.getcwd()
    try:
        ix = S.load_sources(src, cwd, opt["scope"])
    except S.SlangUnavailable as e:
        sys.stderr.write("rtlq: %s\n" % e)
        return 3
    try:
        run(cmd, args, opt, ix, sys.stdout, S.design_options(src, cwd))
    except NotFound as e:
        sys.stderr.write("rtlq: %s\n" % e)
        if e.candidates:
            sys.stderr.write("candidates:\n" + "".join("  %s\n" % c for c in e.candidates[:10]))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
