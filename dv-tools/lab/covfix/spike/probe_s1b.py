#!/usr/bin/env python3
"""Spike S1 follow-ups (development only).
  probe_s1b.py VDB merged-group|merged-assert|urgdb"""
import os
import sys

_out = os.dup(1)
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
sys.stdout = os.fdopen(_out, "w", buffering=1, encoding="utf-8")
from pynpi import cov, npisys  # noqa: E402


def c(h, n, *a):
    try:
        return getattr(h, n)(*a)
    except Exception as ex:  # noqa: BLE001
        return "ERR(%s)" % type(ex).__name__


def kids(h):
    k = c(h, "child_handles")
    return k if isinstance(k, list) else []


def leaves(h):
    ks = kids(h)
    if not ks:
        yield h
    for k in ks:
        for x in leaves(k):
            yield x


npisys.init([sys.argv[0]])
db = cov.open(sys.argv[1])
mode = sys.argv[2]
tests = db.test_handles()
print("tests", [str(c(t, "name")).split("/")[-1] for t in tests])
if mode == "merged-assert":
    m = cov.merge_test(tests[0], tests[1])
    am = db.handle_by_name("covfix.u_dut").assert_metric_handle()
    for a in kids(am):
        print("ASSERT", c(a, "name"), [(c(b, "name"), c(b, "count", m)) for b in kids(a)])
elif mode == "merged-group":
    m = cov.merge_test(tests[0], tests[1])
    print("merged tb metric:", c(m, "testbench_metric_handle"))
    tbm = m.testbench_metric_handle()
    print("type", c(tbm, "type"))
    for b in leaves(tbm):
        print("MG", repr(c(b, "name")), c(b, "covered", m), c(b, "coverable", m), c(b, "count", m))
elif mode == "urgdb":
    t = tests[0]
    s = [x for x in leaves(db.handle_by_name("covfix.u_dut").line_metric_handle()) if c(x, "line_no") == 29]
    for x in s:
        cth = c(x, "covered_test_handles", t)
        print("LINE29", c(x, "name"), "cv", c(x, "covered", t), "cth", cth if isinstance(cth, str) else [str(c(y.test_handle(), "name")) for y in cth])
    tbm = t.testbench_metric_handle()
    for b in leaves(tbm):
        print("UG", repr(c(b, "name")), c(b, "covered", t), c(b, "coverable", t), c(b, "count", t))
    am = db.handle_by_name("covfix.u_dut").assert_metric_handle()
    for a in kids(am):
        print("ASSERT", c(a, "name"), [(c(b, "name"), c(b, "count", t)) for b in kids(a)])
db.close()
npisys.end()
print("END")
