"""Parse the runtime's [CHK:] failure lines and [CHK_STAT:] statistics lines, and merge several seeds.

The failure line is the same under report=display and report=uvm (the latter embeds it in a UVM_ERROR line),
so one regex searches anywhere in the line."""
import re

FAIL_RE = re.compile(r"\[CHK:(CHK_[A-Z]+_\d{3})\] @(\d+) (.*)")
STAT_RE = re.compile(r"\[CHK_STAT:(CHK_[A-Z]+_\d{3})\] act=(\d+) fail=(\d+)")


def parse_log(text, known=None):
    """-> (fails, stats, unknown). fails: [{id,time,msg}] in log order; stats: {id: {act, fail}};
    unknown: ids that appear in the log but not in `known` (empty when known is None)."""
    fails, stats = [], {}
    for line in text.splitlines():
        m = FAIL_RE.search(line)
        if m:
            fails.append({"id": m.group(1), "time": int(m.group(2)), "msg": m.group(3).strip()})
        m = STAT_RE.search(line)
        if m:
            stats[m.group(1)] = {"act": int(m.group(2)), "fail": int(m.group(3))}
    seen = {f["id"] for f in fails} | set(stats)
    unknown = set() if known is None else {i for i in seen if i not in known}
    return fails, stats, unknown


def has_stat(text):
    return "[CHK_STAT:" in text


def merge(per_seed):
    """per_seed: {seed: (fails, stats[, unknown])} -> (failures, activation).
    failures: {id: {first_time, first_seed, count, msg}}, first_time the minimum over seeds;
    activation: {id: {act, fail}} summed over seeds."""
    failures, activation = {}, {}
    for seed in sorted(per_seed):
        fails, stats = per_seed[seed][0], per_seed[seed][1]
        by_id = {}
        for f in fails:
            by_id.setdefault(f["id"], []).append(f)
        for cid, fs in by_id.items():
            first = min(fs, key=lambda f: f["time"])
            n = max(len(fs), stats.get(cid, {}).get("fail", 0))
            cur = failures.get(cid)
            if cur is None:
                failures[cid] = {"first_time": first["time"], "first_seed": seed, "count": n, "msg": first["msg"]}
            else:
                cur["count"] += n
                if first["time"] < cur["first_time"]:
                    cur.update(first_time=first["time"], first_seed=seed, msg=first["msg"])
        for cid, s in stats.items():
            a = activation.setdefault(cid, {"act": 0, "fail": 0})
            a["act"] += s["act"]
            a["fail"] += s["fail"]
        for cid, fs in by_id.items():  # a failure line without a stat line still counts
            if cid not in stats:
                a = activation.setdefault(cid, {"act": 0, "fail": 0})
                a["fail"] += len(fs)
    return failures, activation
