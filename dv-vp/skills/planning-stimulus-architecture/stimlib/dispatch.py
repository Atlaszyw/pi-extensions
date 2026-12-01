"""Per-stage dispatch documents (spec 8.0): the subagent reads this file, never a paraphrase."""
import os
import re

from . import store

STAGES = {
    1: ("classifying-stimulus-needs",
        "stim_plan 的 Feature_ID, Group, Entry, Multi, Structure, Control, Driver_Side, Agents, Ops, Status, Notes。"
        "vPlan 中每个 sim/emulation 行一行；能分类的行 Status=classified，信息不足的行 Status=needs-input，"
        "仿真不可控的行 Control=C-NOSIM 且 Status=nosim。",
        "stage1_classification_report.md"),
    2: ("designing-transaction-layer",
        "stim_items（全部列）；stim_seqlib 中 Layer=L1 的行（工具会拒绝其他层）。",
        "stage2_transaction_report.md"),
    3: ("designing-stimulus-infrastructure",
        "stim_infra（全部列）；stim_seqlib 中 Layer=ENG 的行，Seq_ID 与对应 engine/service/peer/stream/translator "
        "基础设施的 Infra_ID 相同。",
        "stage3_infra_report.md"),
    4: ("designing-sequence-library",
        "stim_seqlib 中 Layer=L2 的行（含 Calls 与全部契约字段）；stim_ops_map（全部列）。",
        "stage4_seqlib_report.md"),
    5: ("composing-scenarios",
        "stim_compose、stim_scenarios（全部列）；stim_plan 的 Scenario, Profile, Campaign_Role, Status, Notes"
        "（映射完成的行 Status=mapped）。",
        "stage5_compose_report.md"),
    6: ("auditing-stimulus-plan", "不写任何表。逐项完成审计清单并写审计报告。", "stage6_audit_report.md"),
}
REPORT = re.compile(r"^stage(\d+)_.*_report\.md$")


def render(d, stage, tool):
    meta = store.load_meta(d)
    skill, fills, report = STAGES[stage]
    prior = sorted(f for f in os.listdir(d) if REPORT.match(f) and int(REPORT.match(f).group(1)) < stage)
    w = f"python3 {tool}"
    req = os.path.join(d, "requests.md")
    L = [f"# Stage {stage} 派发文档 — `{skill}`", "",
         "## 你的任务", "",
         f"加载 skill `{skill}`，按它的流程完成本阶段。你的返回值是本文末尾“完成条件”的检查结果。", "",
         "## 输入", "",
         f"- stim 目录：`{d}`",
         f"- vPlan：`{meta['vplan']}`",
         f"- RTL：`{meta['rtl']}`",
         f"- agent 源码：`{meta['agent_src']}`",
         "- 前序报告：" + ("、".join(f"`{os.path.join(d, p)}`" for p in prior) if prior else "无"),
         f"- 补充请求：`{req}` 中目标层属于本阶段的条目（如有）", "",
         "## 你负责填写", "", fills, ""]
    if stage == 6:
        L += ["## 规则", "", "本阶段只读：不得执行任何 add/set/delete。发现的问题写进报告，由编排器决定重派哪个阶段。", ""]
    else:
        L += ["## 写入规则（必须遵守）", "",
              f"1. 所有写入只能通过 `{w} add|set|delete <table> --dir={d} --as-stage={stage} --set=Col=Value ...`，"
              "每条命令直接写在 bash 调用里执行；同一个 bash 调用内用 for 循环批量执行也可以。"
              "含 `|`、`;`、空格或花括号的值必须整体加单引号，例如 `--set='Agents=a|b'`，否则 shell 会把 `|` 当成管道。",
              f"2. 不得用 Write/Edit、重定向、csv 脚本、sqlite 或任何其他方式修改 `{d}` 下的 CSV；"
              "不得把命令先写进脚本文件再执行。",
              f"3. 读取用 `{w} query <table> --dir={d} [--where=Col=Value] [--fields=A,B] [--json]`。",
              f"4. 发现上游层（L1 / ENG / L2）缺口时不要自己补，追加一行到 `{req}`："
              f"`- [目标层] 需要什么 — 发起：stage{stage}；相关 Feature_ID：…`", ""]
    L += ["## 报告", "",
          f"写到 `{os.path.join(d, report)}`，包含：决策、备选方案、边角情况、开放问题、统计块。"
          f"统计块粘贴 `{w} stats --dir={d}` 的原样输出，不手工计数。", "",
          "## 完成条件", "",
          f"运行 `{w} lint --dir={d} --stage={stage}`：ERROR 必须为 0；每条 WARN 在报告中给出书面说明。",
          "不得为了消除 WARN 或绕开 ERROR 而新增场景、seq、字段、预设引用，或改变字段归组、入口取值；"
          "这样做等于伪造设计。WARN 的唯一出口是书面说明，ERROR 的唯一出口是修正设计本身。", "",
          "## 无人值守运行", "",
          "子 agent 一律同步调用，禁止后台（background）运行；不要以\"等待某个任务\"结束回合。"
          "跑完 lint 后立即写报告并返回完成条件的检查结果。", ""]
    out = os.path.join(d, f"dispatch_stage{stage}.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(L))
    return out
