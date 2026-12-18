#!/usr/bin/env python3
"""A stand-in for `fsdbobj serve FSDB [--sig NAME]...` for unit tests: it answers the
same line protocol from the JSON file $FAKE_OBJ_DATA instead of an FSDB:

  {"info": [[field, ...], ...], "sig": [[name, idcode, kind, width], ...],
   "objects": [[object, class, nfields, born], ...], "index": {"<object>": [[...], ...]},
   "uvm": [[object, class, path], ...], "vc": {"<idcode>": [[t, "value"], ...]},
   "enums": {"<idcode>": [[bits, literal], ...]},
   "edges": {"<idcode>": [rising edge time, ...]}, "raw": {"<request>": [[field, ...], ...]}}

Rows are written as given (fields joined by TAB), values verbatim: they must already be
escaped. vc, edge and rising are computed from "vc" and "edges" as the helper does, unless
"raw" holds the rows to reply to that request with.
$FAKE_OBJ_LOG: each start appends "start", each request its name. $FAKE_OBJ_SLEEP: on an
objects request, before replying, write the pid to $FAKE_OBJ_PID and sleep that many seconds. FSDB
/nonexist.fsdb: cannot open, exit 1."""
import json
import os
import sys
import time


class Bad(Exception):
    pass


def out(rows):
    sys.stdout.write("".join("\t".join(str(f) for f in r) + "\n" for r in rows))


def to_int(s):
    try:
        return int(s)
    except ValueError:
        raise Bad("bad time: %s" % s)


def vc(d, t0, t1, ids):
    t0, t1 = to_int(t0), to_int(t1)
    if t0 > t1:
        raise Bad("window begin %d is after its end %d" % (t0, t1))
    rows = []
    for i in ids:
        if i not in d["vc"]:
            raise Bad("no idcode %s" % i)
        ch = d["vc"][i]
        cur = [c for c in ch if c[0] <= t0]
        if cur:
            rows.append([i, cur[-1][0], cur[-1][1]])
        rows += [[i, t, v] for t, v in ch if t0 < t <= t1]
    return rows


def edges(d, i):
    if i not in d["edges"]:
        raise Bad("idcode %s is not a 1-bit signal" % i)
    return d["edges"][i]


def request(d, sigs, req):
    f = req.split("\t")
    cmd = f[0]
    if cmd in d.get("raw", {}):
        out(d["raw"][cmd])
    elif cmd == "info":
        out(d["info"])
    elif cmd == "sig":
        by = {r[0]: r for r in d["sig"]}
        out([by.get(s, [s, "-"]) for s in sigs])
    elif cmd == "objects":
        rows = [r for r in d["objects"] if f[1] == "-" or f[1] in r[1]]
        out([r if f[2] == "1" else r[:3] + ["-"] for r in rows])
    elif cmd == "index":
        out([r for o in f[1:] for r in d["index"].get(o, [])])
    elif cmd == "enums":
        out([[i, bits, name] for i in f[1:] for bits, name in d.get("enums", {}).get(i, [])])
    elif cmd == "uvm":
        out(d["uvm"])
    elif cmd == "vc":
        out(vc(d, f[1], f[2], f[3:]))
    elif cmd == "edge":
        x, n = to_int(f[2]), to_int(f[3])
        if n == 0:
            raise Bad("bad edge count: 0")
        ts = edges(d, f[1])
        ts = [t for t in ts if t > x] if n > 0 else [t for t in ts if t < x][::-1]
        if len(ts) >= abs(n):
            out([[ts[abs(n) - 1]]])
        else:
            out([["short", len(ts)]])
    elif cmd == "rising":
        b, e = to_int(f[2]), to_int(f[3])
        out([[t] for t in edges(d, f[1]) if b <= t <= e])
    else:
        raise Bad("unknown request: %s" % cmd)


def log(line):
    if os.environ.get("FAKE_OBJ_LOG"):
        with open(os.environ["FAKE_OBJ_LOG"], "a") as fh:
            fh.write(line + "\n")


def serve(argv):
    if len(argv) < 1:
        sys.stderr.write("usage: fake_fsdbobj.py serve FSDB [--sig NAME]...\n")
        return 2
    if argv[0] == "/nonexist.fsdb":
        sys.stderr.write("fsdbobj: cannot open %s\n" % argv[0])
        return 1
    sigs = [argv[i + 1] for i, a in enumerate(argv) if a == "--sig" and i + 1 < len(argv)]
    try:
        with open(os.environ["FAKE_OBJ_DATA"]) as fh:
            d = json.load(fh)
    except (OSError, ValueError) as ex:
        sys.stderr.write("fake_fsdbobj: %s\n" % ex)
        return 3
    for k, v in (("info", []), ("sig", []), ("objects", []), ("index", {}), ("enums", {}),
                 ("uvm", []), ("vc", {}), ("edges", {})):
        d.setdefault(k, v)
    log("start")
    for line in sys.stdin:
        req = line.rstrip("\n")
        log(req.split("\t")[0])
        if req.startswith("objects") and os.environ.get("FAKE_OBJ_SLEEP"):
            with open(os.environ["FAKE_OBJ_PID"], "w") as fh:
                fh.write("%d\n" % os.getpid())
            time.sleep(float(os.environ["FAKE_OBJ_SLEEP"]))
        try:
            request(d, sigs, req)
        except Bad as ex:
            sys.stdout.write("!\t%s\n" % ex)
        sys.stdout.write(".\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] != "serve":
        sys.stderr.write("usage: fake_fsdbobj.py serve FSDB [--sig NAME]...\n")
        sys.exit(2)
    sys.exit(serve(sys.argv[2:]))
