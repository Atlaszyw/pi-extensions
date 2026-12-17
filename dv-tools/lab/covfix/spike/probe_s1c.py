#!/usr/bin/env python3
"""Spike S1: per-metric leaf aggregation (plan Task 5 rules) and hits per metric.
  probe_s1c.py VDB TESTS(comma, or 'all')   (development only)"""
import os
import sys
import time

_out = os.dup(1)
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
sys.stdout = os.fdopen(_out, "w", buffering=1, encoding="utf-8")
from pynpi import cov, npisys  # noqa: E402

GET = [("line", "line_metric_handle"), ("cond", "condition_metric_handle"), ("branch", "branch_metric_handle"),
       ("fsm", "fsm_metric_handle"), ("tgl", "toggle_metric_handle"), ("assert", "assert_metric_handle")]
ASSERT_T = ("npiCovAssert", "npiCovCoverProperty", "npiCovCoverSequence")


def c(h, n, *a):
    try:
        return getattr(h, n)(*a)
    except Exception as ex:  # noqa: BLE001
        return "ERR(%s)" % type(ex).__name__


def kids(h):
    k = c(h, "child_handles")
    return k if isinstance(k, list) else []


def leaves(h):
    if c(h, "type") in ASSERT_T:
        yield h
        return
    ks = kids(h)
    if not ks:
        yield h
    for k in ks:
        for x in leaves(k):
            yield x


def state(h, t):
    if c(h, "has_status_excluded", t) == 1:
        return "excluded"
    if c(h, "has_status_illegal", t) == 1:
        return "illegal"
    if c(h, "type") in ASSERT_T:
        succ = [c(b, "count", t) for b in kids(h) if c(b, "type") == "npiCovSuccessBin"]
        return "covered" if succ and succ[0] > 0 else "uncovered"
    if c(h, "coverable", t) in (0, -1):
        return "uncoverable"
    return "covered" if c(h, "covered", t) > 0 else "uncovered"


npisys.init([sys.argv[0]])
db = cov.open(sys.argv[1])
allt = db.test_handles()
want = sys.argv[2]
sel = allt if want == "all" else [t for t in allt if str(t.name()).split("/")[-1] in want.split(",")]
t0 = time.time()
t = sel[0]
for o in sel[1:]:
    t = cov.merge_test(t, o)
print("merge %.2fs over %d tests" % (time.time() - t0, len(sel)))
agg = {}
samples = {}


def inst_walk(p):
    for inst in c(p, "instance_handles") or []:
        for m, g in GET:
            mh = c(inst, g)
            if not mh or str(mh).startswith("ERR"):
                continue
            for lf in leaves(mh):
                s = state(lf, t)
                a = agg.setdefault(m, {})
                a[s] = a.get(s, 0) + 1
                if s == "covered" and m not in samples:
                    samples[m] = lf
        inst_walk(inst)


inst_walk(db)
tbm = t.testbench_metric_handle()
for lf in leaves(tbm):
    s = state(lf, t)
    a = agg.setdefault("group", {})
    a[s] = a.get(s, 0) + 1
    if s == "covered" and "group" not in samples and c(lf, "name") == "one":
        samples["group"] = lf
for m in ["line", "cond", "branch", "fsm", "tgl", "assert", "group"]:
    a = agg.get(m, {})
    cv, un = a.get("covered", 0), a.get("uncovered", 0)
    print("AGG\t%s\t%d\t%d\t%s" % (m, cv, cv + un, dict(a)))
if len(sel) > 1:
    for m, lf in sorted(samples.items()):
        cth = c(lf, "covered_test_handles", t)
        print("HITS", m, c(lf, "name"), cth if isinstance(cth, str) else [str(x.test_handle().name()).split("/")[-1] for x in cth])
db.close()
npisys.end()
