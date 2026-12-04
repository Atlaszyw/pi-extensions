---
name: ai-agent-expected-result-first-never-weaken-checks
description: 开工前先写预期结果和判据，不得为了通过而削弱检查
category: process
tags: [ai, agent, definition-of-done, checker]
source: https://www.electronicsforu.com/?p=208608 ; 通用经验（不迁就 DUT 修改 checker）
---

**规则**：开始验证任务前，先写下预期结果和判据；完成后逐项对照：根因结论要有仿真证据支持，修复不能引入新问题，覆盖数字不能代替场景审计。checker 失败时，不得为了让测试通过去放宽或删除检查、修改期望值，除非能用 spec 证明是 checker 错了。

**原因**：EFY 的文章说，要确认 agent 的任务成功完成，就得理解任务、知道预期结果，并在接受输出前审查；agent 与用户有相同的访问权限，所以工程师要先定规则，例如删除文件前必须先请求许可。"迁就 DUT 去改 checker"在验证里等于把 bug 写进参考模型。

**怎么用**：给 agent 设权限边界（未经批准不改 RTL、不删文件、不推送）；每次修改 checker，在提交说明里引用 spec 依据。

**相关**：ai-generated-checks-anchor-to-spec, spec-ambiguity-escalate-never-bend-model
