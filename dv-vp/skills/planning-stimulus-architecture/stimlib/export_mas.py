"""DV MAS stimulus chapter tables (spec section 9). The orchestrator adds narrative from stage reports."""
from . import inputs, lint, schema, stats
from .util import base_name, tokens

NARR = "<!-- 叙述：由编排器根据{src}组装，不得重新做决策 -->"


def _tbl(headers, rows):
    rows = list(rows)
    if not rows:
        return ["（无）"]

    def esc(x):
        return str(x).replace("|", "\\|").replace("\n", " ")

    return (["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
            + ["| " + " | ".join(esc(x) for x in r) + " |" for r in rows])


def _step(c):
    return int(c["Step"]) if c["Step"].isdigit() else 0


def seqs_of(ctx, scenario, profile, seen=None):
    """Seq_IDs a Scenario:Profile reaches through compose steps, scenario references and Calls."""
    seen = set() if seen is None else seen
    if (scenario, profile) in seen:
        return set()
    seen.add((scenario, profile))
    seq, out = ctx.seq(), set()

    def walk(sid):
        if sid in out or sid not in seq:
            return
        out.add(sid)
        for c in tokens(seq[sid]["Calls"]):
            walk(c)

    for c in ctx.t["stim_compose"]:
        if (c["Scenario"], c["Profile"]) != (scenario, profile):
            continue
        if c["Seq_ID"].startswith("scn:"):
            prof = dict(lint.bindings(c["Bindings"])).get("profile", "")
            out |= seqs_of(ctx, c["Seq_ID"][4:], prof, seen)
        else:
            walk(c["Seq_ID"])
    return out


def render(d):
    ctx = lint.Ctx(d)
    t, scen, L = ctx.t, ctx.scenarios(), []

    def sec(title, src):
        L.extend(["", f"## {title}", "", NARR.format(src=src), ""])

    sec("X.1 激励需求概览", " stage1 报告")
    L.append(stats.render(d))
    absent = [c for c in inputs.OPTIONAL if c not in ctx.vcols]
    L += ["", "降级说明：" + ("vPlan 缺少可选列 " + "、".join(absent) if absent else "无"), ""]
    L += _tbl(["Feature_ID", "Status", "Notes"],
              [(r["Feature_ID"], r["Status"], r["Notes"]) for r in t["stim_plan"]
               if r["Status"] in ("nosim", "needs-input")])

    sec("X.2 事务层设计", " stage2 报告")
    order = {g: i for i, g in enumerate(schema.ITEM_GROUPS)}
    agents = set()
    for r in t["stim_items"]:
        agents |= {base_name(x) for x in tokens(r["Agent"])}
    for agent in sorted(agents):
        rows = [r for r in t["stim_items"] if agent in {base_name(x) for x in tokens(r["Agent"])}]
        L += [f"### {agent}", ""]
        for item in sorted({r["Item"] for r in rows}):
            ir = sorted((r for r in rows if r["Item"] == item),
                        key=lambda r: (r["Origin"], order.get(r["Group"], 99), r["Field"]))
            L += [f"#### {item}（扩展子类 `{item}_ext`，通过 factory override 生效）", ""]
            L += _tbl(["Field", "Origin", "Group", "Type", "Rand", "Range", "Legal_Constraint", "Default_Dist",
                       "Paired_Legal", "Source"],
                      [(r["Field"], r["Origin"], r["Group"], r["Type"], r["Rand"], r["Range"], r["Legal_Constraint"],
                        r["Default_Dist"], r["Paired_Legal"], r["Source"]) for r in ir])
            req = [(r["Field"], r["Driver_Req"]) for r in ir if r["Driver_Req"].strip() not in ("", "existing")]
            L += ["", "对 driver/monitor 的扩展需求：", ""] + _tbl(["Field", "需求"], req) + [""]
        l1 = [s for s in t["stim_seqlib"]
              if s["Layer"] == "L1" and agent in {base_name(x) for x in tokens(s["Agents"])}]
        L += ["L1 原子 seq：", ""]
        L += _tbl(["Seq_ID", "Item", "Role", "Knobs", "Intent"],
                  [(s["Seq_ID"], s["Item"], s["Role"], s["Knobs"], s["Intent"]) for s in l1]) + [""]

    sec("X.3 激励入口与基础设施", " stage3 报告")
    cols = ["Infra_ID", "Kind", "Entry", "Interfaces", "Policies", "Injection_Channels", "Consistency_Rules",
            "Uses_L1", "Preset_Of"]
    kind = {k: i for i, k in enumerate(schema.INFRA_KINDS)}
    L += _tbl(cols, [[i[c] for c in cols] for i in sorted(t["stim_infra"],
                                                            key=lambda i: (kind.get(i["Kind"], 99), i["Infra_ID"]))])

    sec("X.4 vseq 管理层级（本模块实例）", " stage4 报告")
    used, lorder = lint.used_by(ctx), {x: i for i, x in enumerate(schema.LAYERS)}
    L += _tbl(["Seq_ID", "Layer", "Agents", "Knobs", "Calls", "Pre→Post", "Contract", "Claims", "Reuse_Scope",
               "Used_By"],
              [(s["Seq_ID"], s["Layer"], s["Agents"], s["Knobs"], s["Calls"],
                f"{s['Pre']}→{s['Post']}" if s["Pre"] or s["Post"] else "", s["Contract"], s["Claims"],
                s["Reuse_Scope"], len(used.get(s["Seq_ID"], ())))
               for s in sorted(t["stim_seqlib"], key=lambda s: (lorder.get(s["Layer"], 9), s["Seq_ID"]))])

    sec("X.5 场景目录", " stage5 报告")
    for name in sorted({n for (n, _p), r in scen.items() if r["Layer"] == "L3"}):
        profs = sorted(p for (n, p) in scen if n == name)
        L += [f"### {name}", ""]
        L += _tbl(["Profile", "Intent", "Contract", "Claims", "Pre→Post", "目标 Feature_ID"],
                  [(p, scen[(name, p)]["Intent"], scen[(name, p)]["Contract"], scen[(name, p)]["Claims"],
                    f"{scen[(name, p)]['Pre']}→{scen[(name, p)]['Post']}",
                    ", ".join(r["Feature_ID"] for r in t["stim_plan"]
                              if r["Scenario"] == name and r["Profile"] == p)) for p in profs])
        for p in profs:
            steps = sorted((c for c in t["stim_compose"] if c["Scenario"] == name and c["Profile"] == p), key=_step)
            L += ["", f"组合 `{name}:{p}`：", ""]
            L += _tbl(["Step", "Op", "Seq_ID", "Bindings", "Anchor", "Offset"],
                      [(c["Step"], c["Op"], c["Seq_ID"], c["Bindings"], c["Anchor"], c["Offset"]) for c in steps])
        L.append("")

    sec("X.6 时延与顺序剧本", " stage5 报告")
    comp = sorted(t["stim_compose"], key=lambda c: (c["Scenario"], c["Profile"], _step(c)))
    L += ["策略切换（POLICY）：", ""]
    L += _tbl(["Scenario:Profile", "Step", "目标", "Bindings"],
              [(f"{c['Scenario']}:{c['Profile']}", c["Step"], c["Seq_ID"], c["Bindings"])
               for c in comp if c["Op"] == "POLICY"])
    L += ["", "事件对齐（ALIGN）：", ""]
    L += _tbl(["Scenario:Profile", "Step", "Seq_ID", "Anchor", "Offset"],
              [(f"{c['Scenario']}:{c['Profile']}", c["Step"], c["Seq_ID"], c["Anchor"], c["Offset"])
               for c in comp if c["Op"] == "ALIGN"])

    sec("X.7 战役与生命周期", " stage5 报告")
    L += _tbl(["Scenario:Profile", "Layer", "L4_Role", "Pair_With", "Contract", "Claims"],
              [(f"{n}:{p}", r["Layer"], r["L4_Role"], r["Pair_With"], r["Contract"], r["Claims"])
               for (n, p), r in sorted(scen.items()) if r["L4_Role"] != "none"])
    names = sorted({n for (n, _p), r in scen.items() if r["Layer"] == "L3"})
    agg = lint.scenario_claims(ctx)
    if 0 < len(names) <= 30:
        L += ["", "L3 场景兼容矩阵（✓ 可并发；✗ 资源占用冲突）：", ""]
        L += _tbl(["场景"] + names,
                  [[a] + ["—" if a == b else ("✗" if lint.clash(agg.get(a, {}), agg.get(b, {})) else "✓")
                         for b in names] for a in names])

    sec("X.8 回归组织", " stage5 报告")
    L += _tbl(["Scenario:Profile", "Layer", "Regression_Tier", "Weight"],
              [(f"{n}:{p}", r["Layer"], r["Regression_Tier"], r["Weight"]) for (n, p), r in sorted(scen.items())])

    sec("X.9 追溯矩阵", "各阶段产物")
    cov = "Link_to_Coverage" in ctx.vcols
    L += _tbl(["Feature_ID", "Scenario:Profile", "使用的 seq"] + (["Link_to_Coverage"] if cov else []),
              [[r["Feature_ID"], f"{r['Scenario']}:{r['Profile']}",
                ", ".join(sorted(seqs_of(ctx, r["Scenario"], r["Profile"])))]
               + ([ctx.vplan.get(r["Feature_ID"], {}).get("Link_to_Coverage", "")] if cov else [])
               for r in t["stim_plan"] if r["Status"] == "mapped"])

    sec("X.10 征询项", "各阶段报告的开放问题")
    L += _tbl(["来源", "条目", "说明"],
              [("stim_plan", r["Feature_ID"], r["Notes"]) for r in t["stim_plan"] if r["Status"] == "needs-input"]
              + [("stim_items", f"{r['Item']}.{r['Field']}", "合法范围为推断，需确认")
                 for r in t["stim_items"] if r["Source"] == "inferred"])
    return "\n".join(["# 激励方案（DV MAS 激励章节）"] + L) + "\n"
