---
name: spec-ambiguity-escalate-never-bend-model
description: 失败分诊只有 RTL/TB/SPEC 三类，spec 歧义要书面关闭，不改模型迁就 DUT
category: process
tags: [triage, spec, reference-model, escalation, ambiguity, issue-list]
source: 通用经验 ; https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/ ; https://consulting.amiq.com/?p=1357 ; https://www.agnisys.com/blog/what-are-the-root-causes-of-functional-flaws/
---

**规则**：失败分诊的结论只有三种：RTL 错、TB/模型错、spec 有歧义或缺失。属于第三种时，写下两种解读及其后果，请设计和架构给出书面答复；讨论时坚持立场，直到对方证明该场景不可能发生，或给出处理方式。结论写回 spec 或 vPlan，不留口头约定。不能为了让测试通过，私自把参考模型改成 DUT 的行为。

**原因**：验证对 spec 的理解可能和设计意图不同；把模型改成 DUT 的行为，等于用 DUT 验证 DUT。AMIQ 提醒"设计者也不是什么都知道"，要想象会弄坏 spec 的场景、spec 没覆盖的场景，和设计者讨论并坚持到有证据。口头结论在 spec 改版和人员变动时会丢失，而 spec 变更和不完整本来就是功能缺陷的主要根因之一（2018 年 Wilson 研究，经 Agnisys 解读）。formal 中不少 vacuous 结果也源于"属性按 spec 写、DUT 按另一种理解实现"（该点有 Siemens 文章佐证：属性描述的行为与设计不符是 vacuous 原因之一；分诊三分类与"不改模型"规则是通用经验）。

**怎么用**：分诊记录里给每个失败打 RTL/TB/SPEC 标签并统计。SPEC 类在 spec 问题清单里单独建跟踪项，关闭时要有写回 spec 或 vPlan 的书面结论，并指向对应的 vPlan 条目或 checker，不是测试通过就关。关不掉的条目带着"按哪种解读建模"的假设上报，不是私下选一种。

**相关**：spec-defects-tracked-as-bugs, read-spec-in-layers-draft-vplan-early, debug-rule-out-tb-before-blaming-dut, bug-report-reproducible-in-one-shot
