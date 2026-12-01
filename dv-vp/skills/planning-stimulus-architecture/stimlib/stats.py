"""Statistics block for stage reports and DV MAS X.1 - paste it, never hand-count."""
from collections import Counter

from . import inputs, lint, schema, store


def render(d):
    ctx = lint.Ctx(d)
    plan = ctx.t["stim_plan"]
    act = ctx.active()
    st = Counter(r["Status"] for r in plan)
    ds = Counter(r["Driver_Side"] for r in act)
    digest = store.sha(b"".join(store.serialize(n, ctx.t[n]) for n in schema.TABLES))[:12]
    L = [f"<!-- stimplan stats digest={digest} -->", "", "| 指标 | 值 |", "|---|---|",
         f"| vPlan sim/emulation 行 | {sum(inputs.is_sim(v) for v in ctx.vplan.values())} |",
         f"| stim_plan 行 | {len(plan)} |"]
    L += [f"| Status={s} | {st[s]} |" for s in schema.STATUS]
    L.append(f"| 响应侧主导占比（RESP+MIXED / 活跃行） | {ds['RESP'] + ds['MIXED']}/{len(act)} |")
    ctl = Counter(r["Control"] for r in plan if r["Control"])
    L.append("| 可控性分布 | " + (", ".join(f"{k}={ctl[k]}" for k in schema.CONTROL if ctl[k]) or "-") + " |")

    m = Counter((e, s) for r in act for e in lint.entries(r) for s in lint.structs(r))
    ents = [e for e in schema.ENTRY if any(k[0] == e for k in m)]
    sts = [s for s in schema.STRUCTURE if any(k[1] == s for k in m)]
    if ents:
        L += ["", "入口 × 结构（活跃行计数）：", "",
              "| 入口 \\ 结构 | " + " | ".join(sts) + " |", "|---" * (len(sts) + 1) + "|"]
        L += [f"| {e} | " + " | ".join(str(m[(e, s)] or "") for s in sts) + " |" for e in ents]

    items = ctx.t["stim_items"]
    if items:
        L += ["", "| agent | item | 已有字段 | 扩展字段 | " + " | ".join(schema.ITEM_GROUPS) + " |",
              "|---" * (4 + len(schema.ITEM_GROUPS)) + "|"]
        for a, it in sorted({(r["Agent"], r["Item"]) for r in items}):
            rs = [r for r in items if r["Item"] == it]
            g = Counter(r["Group"] for r in rs)
            L.append(f"| {a} | {it} | {sum(r['Origin'] == 'agent' for r in rs)} | "
                     f"{sum(r['Origin'] == 'ext' for r in rs)} | "
                     + " | ".join(str(g[x]) for x in schema.ITEM_GROUPS) + " |")

    lib, used = ctx.t["stim_seqlib"], lint.used_by(ctx)
    lay = Counter(s["Layer"] for s in lib)
    l2 = [s for s in lib if s["Layer"] == "L2"]
    sc = ctx.t["stim_scenarios"]
    L += ["", "| 指标 | 值 |", "|---|---|"]
    L += [f"| seqlib {x} | {lay[x]} |" for x in schema.LAYERS]
    L.append(f"| L2 复用率（被 ≥2 个场景使用） | {sum(len(used.get(s['Seq_ID'], ())) >= 2 for s in l2)}/{len(l2)} |")
    L.append(f"| L3 场景 / profile | {len({r['Scenario'] for r in sc if r['Layer'] == 'L3'})} / "
             f"{sum(r['Layer'] == 'L3' for r in sc)} |")
    L.append(f"| L4 条目 | {sum(r['Layer'] == 'L4' for r in sc)} |")
    return "\n".join(L)
