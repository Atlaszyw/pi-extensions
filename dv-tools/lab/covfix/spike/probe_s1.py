#!/usr/bin/env python3
"""Spike S1 checks on the covfix vdb (development only): status polarity,
merge_test side effects, covered_test_handles, covergroup/cross bin names."""
import os
import sys

_out = os.dup(1)
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
sys.stdout = os.fdopen(_out, "w", buffering=1, encoding="utf-8")
from pynpi import cov, npisys  # noqa: E402

ST = ["covered", "excluded", "excluded_at_compile_time", "excluded_at_report_time",
      "unreachable", "illegal", "proven", "attempted", "partially_excluded", "partially_attempted"]


def c(h, n, *a):
    try:
        return getattr(h, n)(*a)
    except Exception as ex:  # noqa: BLE001
        return "ERR(%s)" % type(ex).__name__


def flags(h, t):
    return " ".join("%s=%s" % (k, c(h, "has_status_" + k, t)) for k in ST)


def tn(t):
    return str(c(t, "name")).split("/")[-1]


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
dut = db.handle_by_name("covfix.u_dut")
print("handle_by_name covfix.u_dut:", c(dut, "type"), c(dut, "full_name"))
lm = dut.line_metric_handle()
stmts = list(leaves(lm))
only_b = [s for s in stmts if c(s, "line_no") == 29 and c(s, "covered", ta) == 0]
cov_s = [s for s in stmts if c(s, "covered", ta) == 1][0]
unc_s = [s for s in stmts if c(s, "line_no") == 30 and c(s, "covered", ta) == 0 and c(s, "coverable", ta) == 1][0]
print("ONLY_B stmts at 29 uncovered in t_a:", [(c(s, "name"), c(s, "covered", tb)) for s in only_b])
print("POLARITY covered stmt  :", c(cov_s, "name"), flags(cov_s, ta))
print("POLARITY uncovered stmt:", c(unc_s, "name"), flags(unc_s, ta))
print("status() values:", c(cov_s, "status", ta), c(unc_s, "status", ta))
for t in (ta, tb):
    tbm = t.testbench_metric_handle()
    for b in leaves(tbm):
        print("GROUP", tn(t), repr(c(b, "name")), "size", c(b, "size", t), "cat", c(b, "category", t), "status", c(b, "status", t),
              "cv", c(b, "covered", t), "/", c(b, "coverable", t), "#", c(b, "count", t), "scope", c(c(b, "scope_handle"), "full_name") if c(b, "scope_handle") else None)
    ign = [b for b in leaves(tbm) if c(b, "name") == "ign"]
    if ign:
        print("IGN flags", tn(t), flags(ign[0], t))
# covergroup scope
cg = kids(ta.testbench_metric_handle())[0]
print("covergroup scope_handle:", c(cg, "scope_handle"), c(c(cg, "scope_handle"), "full_name") if c(cg, "scope_handle") else None,
      "per_instance", c(cg, "per_instance", ta), "children types", [c(k, "type") for k in kids(cg)])
# merge_test
s = only_b[0]
print("before merge: t_a covered", c(s, "covered", ta), "t_b covered", c(s, "covered", tb))
m = cov.merge_test(ta, tb)
print("merge_test ->", c(m, "type"), c(m, "name"), "same object as t_a:", m is ta)
print("after merge: t_a covered", c(s, "covered", ta), "t_b", c(s, "covered", tb), "merged", c(s, "covered", m))
ta2 = db.test_by_name(c(ta, "name"))
print("test_by_name(t_a) again covered:", c(s, "covered", ta2))
cth = c(s, "covered_test_handles", m)
print("covered_test_handles(merged):", cth if isinstance(cth, str) else [tn(x.test_handle()) for x in cth])
cth2 = c(cov_s, "covered_test_handles", m)
print("covered_test_handles(merged) on stmt covered by both:", cth2 if isinstance(cth2, str) else [tn(x.test_handle()) for x in cth2])
for b in leaves(m.testbench_metric_handle()):
    print("MERGED GROUP", repr(c(b, "name")), "cv", c(b, "covered", m), "/", c(b, "coverable", m), "#", c(b, "count", m))
am = dut.assert_metric_handle()
for a in kids(am):
    print("ASSERT", c(a, "name"), "merged cv", c(a, "covered", m), "/", c(a, "coverable", m), [(c(b, "name"), c(b, "count", m)) for b in kids(a)])
db.close()
npisys.end()
