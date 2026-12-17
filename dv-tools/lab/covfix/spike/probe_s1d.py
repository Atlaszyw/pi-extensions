#!/usr/bin/env python3
"""Spike S1: excluded line items' flags; which call orders around merge_test crash.
  probe_s1d.py VDB flags|assert-then-merge|group-then-merge|bytename-after-merge   (development only)"""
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
ta, tb = db.test_handles()
mode = sys.argv[2]
dut = db.handle_by_name("covfix.u_dut")
if mode == "flags":
    for inst in ["covfix", "covfix.u_dut"]:
        lm = db.handle_by_name(inst).line_metric_handle()
        for blk in kids(lm):
            for s in kids(blk):
                if c(s, "has_status_excluded", ta) == 1:
                    print("EXCL", inst, c(blk, "name"), c(s, "name"), "cv/cb", c(s, "covered", ta), c(s, "coverable", ta),
                          "compile", c(s, "has_status_excluded_at_compile_time", ta), "report", c(s, "has_status_excluded_at_report_time", ta),
                          "status", c(s, "status", ta))
elif mode == "assert-then-merge":
    for t in (ta, tb):
        for a in kids(dut.assert_metric_handle()):
            print("PER", str(t.name()).split("/")[-1], c(a, "name"), [(c(b, "name"), c(b, "count", t)) for b in kids(a)])
    m = cov.merge_test(ta, tb)
    for a in kids(dut.assert_metric_handle()):
        print("MRG", c(a, "name"), [(c(b, "name"), c(b, "count", m)) for b in kids(a)])
    for b in leaves(m.testbench_metric_handle()):
        print("MG", c(b, "name"), c(b, "covered", m))
elif mode == "group-then-merge":
    for t in (ta, tb):
        for b in leaves(t.testbench_metric_handle()):
            pass
    print("per-test group traversed")
    m = cov.merge_test(ta, tb)
    print("merged")
    for b in leaves(m.testbench_metric_handle()):
        print("MG", c(b, "name"), c(b, "covered", m))
elif mode == "bytename-after-merge":
    m = cov.merge_test(ta, tb)
    x = db.test_by_name(str(ta.name()))
    print("test_by_name after merge ->", x)
    for b in leaves(m.testbench_metric_handle()):
        print("MG", c(b, "name"), c(b, "covered", m))
db.close()
npisys.end()
print("END")
