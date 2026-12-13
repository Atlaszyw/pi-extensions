#!/usr/bin/env python3
"""slang-vs-KDB parity of the tracing data (THU, Verdi's Python with pynpi):
  source verdi_env.sh && $py test_slang_parity.py [DAIDIR:TOP ...]
(run_tests.sh runs it with PARITY=1, FSDBQ_UVM set: without an unencrypted
UVM, statements in testbench code that use UVM macros are not indexed, and
their loads show up here as unexplained). For every instance-level signal of each
design, the KDB's driver and load statements must all be in slang's index:
slang may list more (that is where the KDB is blind), never less. Prints one
line per design, examples of anything unexplained, then PARITY OK or
PARITY FAIL <n>.

Set aside, each for a stated reason:
- KDB rows whose statement is '(null)': case labels and SVA properties, not
  drivers or loads;
- KDB rows at a line slang pruned: a branch under a constant-false condition
  (if (LAT == 3) where LAT is 2) can never run in that instance;
- KDB load rows writing a loop variable declared in a for header
  (unnamed$$ scopes): locals, not signals;
- KDB reads that are not signals (enum literals, parameters).
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fsdb_tool as T  # noqa: E402  (pynpi, stdout set up for C noise)
import slang_db  # noqa: E402

P = os.path.expanduser("~/Projects")
DEFAULT = [
    P + "/fsdb_debug_lab/fixture/simv.daidir:fixture",
    P + "/verdi_uvm_dump/simv.daidir:tb_top",
    P + "/fsdb_debug_lab/cases/case_f06/simv.daidir:tb_top",
    P + "/fsdb_debug_lab/cases/case_5c7/simv.daidir:tb_top",
    P + "/fsdb_debug_lab/cases/case_2d8/simv.daidir:tb_top",
    P + "/fsdb_debug_lab/cases/case_c19/simv.daidir:tb_top",
    P + "/chkgen_ctxsw_hub/build/chk.simv.daidir:tb_top",
    P + "/chkgen_green13/build/chk.simv.daidir:tb_top",
]
IDENT = re.compile(r"[A-Za-z_]\w*")


def kdb_reads(rows, scope, names):
    """KDB read texts -> (full names, leaf names it printed unqualified).
    An unqualified name no signal of the design ends with is a constant."""
    full, leaf = set(), set()
    leaves = set(n.rsplit(".", 1)[-1] for n in names)
    for r in rows:
        for x in [t for t in r[3].split(",") if t]:
            b = slang_db.base(x)
            if "." not in b and scope + "." + b not in names:
                if b in leaves:
                    leaf.add(b)
                continue
            b = b if "." in b else scope + "." + b
            if b in names:
                full.add(b)
    return full, leaf


def compare(ix, name, L):
    """Unexplained differences of one signal: [(what, detail)]."""
    out = []
    if not L.handle_by_name(name, None):
        return [("name not in the KDB", name)]
    scope = name.rsplit(".", 1)[0]

    def keep(r, loads):
        if r[2] == "(null)" or r[1] in ix.pruned:
            return False
        return not (loads and "unnamed$$" in r[3])

    kd = [r for r in T.stmt_rows(T.lang.trace_driver2(name)) if keep(r, False)]
    kl = [r for r in T.stmt_rows(T.lang.trace_load2(name)) if keep(r, True)]
    sd, sl = ix.drivers(name), ix.loads(name)
    for kind in ("data", "ctrl"):
        miss = set(r[1] for r in kd if r[0] == kind) - set(r[1] for r in sd if r[0] == kind)
        if miss:
            out.append(("driver %s line" % kind, sorted(miss)))
    if sum(r[0] == "port" for r in kd) > sum(r[0] == "port" for r in sd):
        out.append(("driver port", "kdb %d slang %d" % (sum(r[0] == "port" for r in kd),
                                                        sum(r[0] == "port" for r in sd))))
    sreads = set(slang_db.base(x) for r in sd if r[0] != "port" for x in r[3].split(",") if x)
    full, leaf = kdb_reads([r for r in kd if r[0] == "data"], scope, ix.names)
    miss = (full - sreads) | (leaf - set(x.rsplit(".", 1)[-1] for x in sreads))
    if miss:
        out.append(("driver read", sorted(miss)))
    miss = set(r[1] for r in kl if r[0] != "port") - set(r[1] for r in sl if r[0] != "port")
    if miss:
        out.append(("load line", sorted(miss)))
    return out


def main(args):
    designs = args or DEFAULT
    if not T.npisys.init([sys.argv[0]]):
        print("npisys.init failed (license?)")
        return 4
    bad = 0
    try:
        for spec in designs:
            daidir, top = spec.rsplit(":", 1)
            ix = slang_db.load(daidir, [top])
            T.npisys.load_design([sys.argv[0], "-dbdir", daidir])
            L = T.lang.lang_l0
            n_match = n_super = 0
            unexp = []
            for name in sorted(ix.names):
                u = compare(ix, name, L)
                if u:
                    unexp.append((name, u))
                    continue
                same = len(T.stmt_rows(T.lang.trace_driver2(name))) == len(ix.drivers(name))
                n_match += same
                n_super += not same
            bad += len(unexp)
            print("%-60s sigs %5d  match %5d  superset %5d  unexplained %d"
                  % (os.path.relpath(daidir, P), len(ix.names), n_match, n_super, len(unexp)))
            for name, u in unexp[:6]:
                print("    %s: %s" % (name, "; ".join("%s %s" % x for x in u)))
    finally:
        T.npisys.end()
    print("PARITY OK" if bad == 0 else "PARITY FAIL %d" % bad)
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
