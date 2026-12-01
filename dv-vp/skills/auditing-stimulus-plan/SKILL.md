---
name: auditing-stimulus-plan
description: Use when a finished stimulus plan (classification, item extensions, engines and services, sequence library, scenarios, campaigns) must be independently checked before it goes into a DV MAS — rerunning every machine gate and judging what the gates cannot see; typically dispatched as stage 6 of planning-stimulus-architecture.
---

# 激励规划审计（阶段 6，只读）

你不写任何表。你的产出是 `stage6_audit_report.md`：每个发现都写明证据、影响，以及应当重派的阶段。

**必读**：`reference/audit-checklist.md`。

## 流程

1. 运行 `lint --stage=6` 和 `stats`，把输出原样贴进报告。
2. 读完 stage1–5 的报告，把每份报告的"决策"部分与表中内容逐项核对。
3. 按 audit-checklist.md 逐项检查。每一项的结论只能是以下三种之一：
   - 通过，并附一句证据；
   - 问题：写明证据（表名、键、列）、影响，以及重派阶段 N；
   - 不适用，并写明理由。
4. **专门查找"为过 gate 而设计"的痕迹**（见清单第 1 节）。只要发现一处，就是问题，不是瑕疵。
5. 报告的结尾给出总判定：PASS，或者 FAIL 加上需要重派的阶段列表（按依赖顺序排列）。

## 红线

- 不因为 lint 是 0 ERROR 就判 PASS。基线测试中出现过 0 ERROR、但响应服务在每个场景里被重新驱动、竞争没有被构造出来的计划。
- 不替其他阶段修改任何东西，也不在报告中给出"已修正"之类的说法。
