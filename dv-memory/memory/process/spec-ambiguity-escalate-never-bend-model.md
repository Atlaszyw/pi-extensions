---
name: spec-ambiguity-escalate-never-bend-model
description: 失败分诊只有 RTL/TB/SPEC 三类，spec 歧义要书面升级，不改模型迁就 DUT
category: process
tags: [triage, spec, reference-model, escalation]
source: 通用经验 ; https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/
---

**规则**：失败分诊的结论只有三种：RTL 错、TB/模型错、spec 有歧义或缺失。属于第三种时，写下两种解读及其后果，请设计和架构给出书面答复，并更新 spec 或 vPlan。不能为了让测试通过，私自把参考模型改成 DUT 的行为。

**原因**：验证对 spec 的理解可能和设计意图不同；把模型改成 DUT 的行为，等于用 DUT 验证 DUT。formal 中不少 vacuous 结果也源于"属性按 spec 写、DUT 按另一种理解实现"（该点有 Siemens 文章佐证：属性描述的行为与设计不符是 vacuous 原因之一；分诊三分类与"不改模型"规则是通用经验）。

**怎么用**：分诊记录里给每个失败打 RTL/TB/SPEC 标签并统计。SPEC 类单独建跟踪项，关闭条件是 spec 文档更新，不是测试通过。

**相关**：debug-rule-out-tb-before-blaming-dut, bug-report-reproducible-in-one-shot
