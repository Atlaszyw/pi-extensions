"""stats matrix, status summary and report.md."""
import json
import os

from . import lint, schema, store


def _rows(d):
    return store.read_table(d, "checkers")


def _cats(rows):
    extra = sorted({r["Category"] for r in rows} - set(schema.CATEGORIES))
    return [c for c in schema.CATEGORIES + extra if any(r["Category"] == c for r in rows)]


def coverage(rows):
    """(categories having a non-pending row, standard categories without one)."""
    live = {r["Category"] for r in rows if r["Status"] != "pending"}
    return len(live), [c for c in schema.CATEGORIES if c not in live]


def stats_text(rows):
    sts = [s for s in schema.STATUS if any(r["Status"] == s for r in rows)]
    cols = ["Category"] + sts + ["Total"]
    lines = [[c] + [str(sum(1 for r in rows if r["Category"] == c and r["Status"] == s)) for s in sts]
             + [str(sum(1 for r in rows if r["Category"] == c))] for c in _cats(rows)]
    lines.append(["Total"] + [str(sum(1 for r in rows if r["Status"] == s)) for s in sts] + [str(len(rows))])
    w = [max(len(x[i]) for x in [cols] + lines) for i in range(len(cols))]
    fmt = lambda x: " | ".join(v.ljust(w[i]) for i, v in enumerate(x)).rstrip()  # noqa: E731
    n, _ = coverage(rows)
    return "\n".join([fmt(cols), "-+-".join("-" * k for k in w)] + [fmt(x) for x in lines]
                     + ["", f"覆盖类别数 = {n}"])


def status(d):
    meta = store.load_meta(d)
    rows = _rows(d)
    ids = lambda *st: [r["Chk_ID"] for r in rows if r["Status"] in st]  # noqa: E731
    by = {}
    for r in rows:
        by[r["Status"]] = by.get(r["Status"], 0) + 1
    rounds = meta.get("rounds") or []
    have = lambda *st: bool(ids(*st))  # noqa: E731
    errors = [f for f in lint.run(d, 4) if f.level == "ERROR"]
    codes = sorted({f.code for f in errors})
    pre = lambda *ps: [f.code for f in errors if f.code.startswith(ps)]  # noqa: E731
    s1, s2 = pre("s1/"), pre("s2/")
    s2_other = [c for c in s2 if c != "s2/env-unprobed"]
    missing = bool(rounds and rounds[-1].get("missing"))
    if pre("ext/", "schema/"):
        nxt = "blocked"
    elif not s1 and not any(r["Status"] != "pending" for r in rows):
        nxt = "done"
    elif have("reextract") or s1:
        nxt = "stage1"
    elif have("draft", "fix_map") or s2_other:
        nxt = "stage2"
    elif s2:
        nxt = "probe"
    elif have("mapped", "fix_code"):
        nxt = "stage3"
    elif have("generated"):
        nxt = "compile"
    elif have("compiled") or lint.stale_tables(meta) or missing:
        nxt = "smoke"
    elif have("failing", "mapping_review"):
        nxt = "triage"
    else:
        nxt = "done" if not errors else "blocked"
    return {"round": rounds[-1]["n"] if rounds else 0, "by_status": by, "next": nxt,
            "fix": {"stage1": ids("reextract"), "stage2": ids("fix_map"), "stage3": ids("fix_code")},
            "review": ids("mapping_review"), "lint_errors": codes}


def _items(d, rows, st, folder=None):
    out = []
    for r in rows:
        if r["Status"] != st:
            continue
        link = ""
        if folder and os.path.isfile(os.path.join(d, folder, r["Chk_ID"] + ".md")):
            link = f" — [{folder}/{r['Chk_ID']}.md]({folder}/{r['Chk_ID']}.md)"
        out.append(f"- {r['Chk_ID']} ({r['Spec_Ref']}) {r['Property']}{link}")
    return out or ["- (无)"]


def report(d):
    rows = _rows(d)
    n, missing = coverage(rows)
    parts = ["# 检查器总报告", "", "## 统计", "", "```", stats_text(rows), "```", ""]
    for title, st, folder in (("dut_bug 清单", "dut_bug", "bugs"), ("env_issue 清单", "env_issue", "env_issues"),
                              ("pending 清单", "pending", None), ("not_activated 清单", "not_activated", None),
                              ("stuck 清单", "stuck", None)):
        parts += [f"## {title}", ""] + _items(d, rows, st, folder) + [""]
    parts += ["## 覆盖类别数", "", f"覆盖类别数 = {n}", ""]
    if n < 15:
        parts += [f"缺少的类别（共 {len(missing)} 个）：{', '.join(missing)}", ""]
    path = os.path.join(d, "report.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(parts))
    return path
