#!/usr/bin/env python3
"""Spike S3: exclusion files with pynpi cov (development only).
  probe_s3.py VDB set OUT.el MODE ITEM...   ITEM = hi | line:<inst>:<stmt> ; MODE w|ws
  probe_s3.py VDB load IN.el [then-set OUT.el ITEM...]
  probe_s3.py VDB show ITEM..."""
import os
import sys

_out = os.dup(1)
os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
sys.stdout = os.fdopen(_out, "w", buffering=1, encoding="utf-8")
from pynpi import cov, npisys  # noqa: E402

ST = ["covered", "excluded", "excluded_at_compile_time", "excluded_at_report_time"]


def c(h, n, *a):
    try:
        return getattr(h, n)(*a)
    except Exception as ex:  # noqa: BLE001
        return "ERR(%s)" % type(ex).__name__


def kids(h):
    k = c(h, "child_handles")
    return k if isinstance(k, list) else []


def find(db, t, item):
    if item == "hi":
        cg = [k for k in kids(t.testbench_metric_handle()) if c(k, "name") == "covfix::cg"][0]
        cp = [k for k in kids(cg) if c(k, "name") == "cp_a"][0]
        return [b for b in kids(cp) if c(b, "name") == "hi"][0]
    _, inst, stmt = item.split(":")
    for blk in kids(db.handle_by_name(inst).line_metric_handle()):
        for s in kids(blk):
            if c(s, "name") == stmt:
                return s
    raise SystemExit("no item " + item)


def show(h, t, tag):
    print(tag, c(h, "name"), "cv/cb", c(h, "covered", t), c(h, "coverable", t), "count", c(h, "count", t),
          " ".join("%s=%s" % (k, c(h, "has_status_" + k, t)) for k in ST), "status", c(h, "status", t))


npisys.init([sys.argv[0]])
db = cov.open(sys.argv[1])
t = db.test_handles()[0]
print("test", str(t.name()).split("/")[-1])
op = sys.argv[2]
if op == "set":
    out, mode, items = sys.argv[3], sys.argv[4], sys.argv[5:]
    for it in items:
        h = find(db, t, it)
        show(h, t, "BEFORE")
        print("set_status_excluded ->", c(h, "set_status_excluded", t, 1))
        show(h, t, "AFTER ")
    print("save ->", c(t, "save_exclude_file", out, mode))
elif op == "load":
    print("load ->", c(t, "load_exclude_file", sys.argv[3]))
    for it in ("hi", "line:covfix.u_dut:38.1", "line:covfix.u_dut:30.1", "line:covfix.u_dut:18"):
        show(find(db, t, it), t, "LOADED")
    if len(sys.argv) > 4 and sys.argv[4] == "then-set":
        out, items = sys.argv[5], sys.argv[6:]
        for it in items:
            print("set", it, c(find(db, t, it), "set_status_excluded", t, 1))
        print("save ->", c(t, "save_exclude_file", out, "w"))
elif op == "show":
    for it in sys.argv[3:]:
        show(find(db, t, it), t, "SHOW")
db.close()
npisys.end()
