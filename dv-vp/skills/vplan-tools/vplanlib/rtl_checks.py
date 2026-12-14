"""scan-rtl's fsm, cdc and uninit-q analyses over rtlq's slang index (dv-tools).

rtlq only reads the design (instances, ports, signals, drivers and loads,
clocks); the checks that judge it for a verification plan live here, with
the scan that uses them. rq is the rtlq module (scan._rtlq()): its index
(rq.S.load_sources, whose fsms()/fsm() record the case statements that set
a register), registers() and clock_source(). Python 3.6 compatible, standard library only.
"""
import re


def _under(n, inst):
    return not inst or n == inst or n.startswith(inst + ".")


def _loc_key(loc):
    f, _, ln = (loc or "").rpartition(":")
    return (f, int(ln) if ln.isdigit() else 0)


def _copy_of(rq, ix, reg, src):
    """Every data write of reg copies src unchanged (r <= src;), constants aside."""
    leaf = src.rsplit(".", 1)[-1]
    rows = [r for r in ix.own_drivers(reg) if r[0] == "data"]
    copies = 0
    for r in rows:
        reads = [rq.S.base(x) for x in r[3].split(",") if x]
        if not reads:
            continue
        rhs = re.split(r"<=|(?<![=!<>])=(?!=)", r[2], maxsplit=1)[-1].strip().rstrip(";").strip()
        if reads != [src] or rhs != leaf:
            return False
        copies += 1
    return copies > 0


def _synchronizer(rq, ix, r1, src, dom):
    """r1 <= src; and r1 is read only by registers of domain dom that copy it."""
    if not _copy_of(rq, ix, r1, src):
        return False
    nxt = [r for r in ix.own_loads(r1) if r[0] in ("data", "ctrl")]
    stages = set(t for r in nxt for t in r[3].split(",") if t)
    return bool(stages) and all(ix.clock(t) and rq.clock_source(ix, ix.clock(t)[1]) == dom
                                and _copy_of(rq, ix, t, r1) for t in stages)


def rows_cdc(rq, ix, inst=None):
    """Reads in one clock domain of what a register of another domain wrote,
    directly or through combinational logic and ports:
    [(signal read, from clock, to clock, read file:line, 2-flop|-)]."""
    out, seen = [], set()
    for src in rq.registers(ix):
        a = rq.clock_source(ix, ix.clock(src)[1])
        todo, visited = [src], set([src])
        while todo:
            n = todo.pop()
            for r in ix.own_loads(n):
                for t in [rq.S.base(x) for x in r[3].split(",") if x]:
                    c = ix.clock(t)
                    if c is None:
                        if r[0] in ("data", "port", "ctrl") and t not in visited:
                            visited.add(t)
                            todo.append(t)
                        continue
                    if n in (c[1], ix.reset(t)):
                        continue  # the clock or the reset of t: an event, not data
                    b = rq.clock_source(ix, c[1])
                    if b == a or not (_under(t, inst) or _under(n, inst)):
                        continue
                    key = (n, r[1], b)
                    if key in seen:
                        continue
                    seen.add(key)
                    sync = "2-flop" if r[0] == "data" and _synchronizer(rq, ix, t, n, b) else None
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


def rows_uninit(rq, ix, inst=None):
    """Registers never given a value in their process's reset branch
    (not-reset), written by a clocked process with no reset event
    (no-reset), or whose reset branch could not be told (unknown: the
    reset test is a form it does not evaluate): [(register, clock, reset,
    status, first write)]."""
    out = []
    for n in rq.registers(ix, inst):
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


def rows_fsm(rq, ix, inst=None):
    """State registers (a case selects on the register or its next state and sets it):
    [(register, states, reset state, transition count, yes|no closed, file:line)]."""
    out = []
    for reg in ix.fsms():
        if not _under(reg, inst):
            continue
        f = ix.fsm(reg)
        d = ix.decl(reg)
        out.append((reg, ",".join(f["states"]), f["reset"], len(f["trans"]),
                    "yes" if ix.fsm_closed(reg) else "no", d["loc"] if d else None))
    return out


def rows_fsm_reg(rq, ix, reg):
    """One state register's transitions: [(from, to, condition, file:line)]."""
    return [(t[0], t[1], t[2], t[3]) for t in ix.fsm(reg)["trans"]]
