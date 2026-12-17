#!/usr/bin/env python3
"""Spike probe for pynpi cov (development only, not installed).

  probe_cov.py VDB [--tests a,b] [--metric line,tgl,...] [--status] [--max N]

Dumps every instance's metric trees (and the covergroups under each test's
testbench metric): depth, type, name, file:line, per test covered/coverable/
count (and the raw has_status_* values with --status), plus the candidate
key of each leaf (plan Task 5 make_key)."""
import argparse
import os
import sys
import time

_out = os.dup(1)
_null = os.open(os.devnull, os.O_WRONLY)
os.dup2(_null, 1)
sys.stdout = os.fdopen(_out, "w", buffering=1, encoding="utf-8")
from pynpi import cov, npisys  # noqa: E402  (cov before npisys.init)

GETTERS = [("line", "line_metric_handle"), ("cond", "condition_metric_handle"),
           ("branch", "branch_metric_handle"), ("fsm", "fsm_metric_handle"),
           ("tgl", "toggle_metric_handle"), ("assert", "assert_metric_handle")]
STATUS = ["covered", "excluded", "excluded_at_compile_time", "excluded_at_report_time",
          "unreachable", "illegal", "proven", "attempted"]


def call(h, name, *a):
    try:
        return getattr(h, name)(*a)
    except Exception as ex:  # noqa: BLE001 - a probe reports everything
        return "ERR(%s)" % type(ex).__name__


def props(h, tests, status):
    out = ["%s:%s" % (os.path.basename(str(call(h, "file_name"))), call(h, "line_no"))]
    for t in tests:
        s = "%s=%s/%s#%s" % (t.name(), call(h, "covered", t), call(h, "coverable", t), call(h, "count", t))
        if status:
            s += "{" + ",".join("%s:%s" % (k[:6], call(h, "has_status_" + k, t)) for k in STATUS) + "}"
        out.append(s)
    return " ".join(out)


def walk(h, depth, chain, metric, inst, tests, a, rows):
    kids = call(h, "child_handles")
    kids = kids if isinstance(kids, list) else []
    nm = str(call(h, "name"))
    line = "  " * depth + "%s %r %s" % (call(h, "type"), nm, props(h, tests, a.status))
    if not kids and depth > 0:
        line += "  KEY=%s|%s|%s|%s:%s" % (metric, inst, "/".join(chain), os.path.basename(str(call(h, "file_name"))), call(h, "line_no"))
    rows.append(line)
    for k in kids:
        walk(k, depth + 1, chain + [str(call(k, "name"))], metric, inst, tests, a, rows)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("vdb")
    p.add_argument("--tests", default="")
    p.add_argument("--metric", default="line,cond,branch,fsm,tgl,assert,group")
    p.add_argument("--status", action="store_true")
    p.add_argument("--max", type=int, default=0)
    p.add_argument("--count-only", action="store_true")
    a = p.parse_args()
    t0 = time.time()
    if npisys.init([sys.argv[0]]) != 1:
        sys.exit("npisys.init failed")
    t1 = time.time()
    db = cov.open(a.vdb)
    t2 = time.time()
    if not db:
        sys.exit("cov.open failed")
    alltests = db.test_handles() or []
    print("TESTS", [t.name() for t in alltests], "init %.2fs open %.2fs" % (t1 - t0, t2 - t1))
    want = [x for x in a.tests.split(",") if x]
    tests = [t for t in alltests if not want or t.name() in want or t.name().split("/")[-1] in want]
    metrics = a.metric.split(",")
    rows = []
    stats = {}

    def inst_walk(parent):
        for inst in call(parent, "instance_handles") or []:
            fn = str(call(inst, "full_name"))
            rows.append("INSTANCE %s type=%s" % (fn, call(inst, "type")))
            for m, g in GETTERS:
                if m not in metrics:
                    continue
                ts = time.time()
                mh = call(inst, g)
                if mh and not str(mh).startswith("ERR"):
                    n0 = len(rows)
                    walk(mh, 0, [], m, fn, tests, a, rows)
                    st = stats.setdefault(m, [0, 0.0])
                    st[0] += len(rows) - n0
                    st[1] += time.time() - ts
            inst_walk(inst)

    inst_walk(db)
    if "group" in metrics:
        for t in tests:
            tb = call(t, "testbench_metric_handle")
            rows.append("TESTBENCH of %s: %s" % (t.name(), call(tb, "type") if tb else None))
            if tb and not str(tb).startswith("ERR"):
                ts = time.time()
                n0 = len(rows)
                walk(tb, 0, [], "group", "-", [t], a, rows)
                st = stats.setdefault("group", [0, 0.0])
                st[0] += len(rows) - n0
                st[1] += time.time() - ts
    if not a.count_only:
        for r in rows[: a.max or None]:
            print(r)
    for m, (n, s) in sorted(stats.items()):
        print("STAT %s handles=%d %.2fs" % (m, n, s))
    db.close()
    npisys.end()


if __name__ == "__main__":
    main()
