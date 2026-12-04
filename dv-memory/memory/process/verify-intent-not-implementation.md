---
name: verify-intent-not-implementation
description: checker/模型/断言的期望只从 spec 推导，不照 RTL；AI 生成的同样如此
category: process
tags: [spec, checker, reference-model, mindset, ai, assertions]
source: 通用经验（核心论点、注入违规的检验） ; https://ar5iv.labs.arxiv.org/html/2505.07995（只佐证"LLM 从 RTL 生成的断言与 RTL 实现强耦合"一点） ; https://www.electronicsforu.com/?p=208608
---

**规则**：checker、参考模型、断言里的期望行为，只能从 spec（及与架构师书面确认过的意图）推导，不能照 RTL 的写法、注释或信号名推导。读 RTL 只为找可观测点、信号名、时序和白盒风险点。用 LLM 或 agent 生成断言、checker、参考模型时同样以 spec 为依据，生成结果先通过"注入违规会报错"的检验，才计入进度。

**原因**：照着 RTL 写出来的检查和 DUT 同源，设计里的意图级 bug 会被一起"认同"。Spec2Assertion 一文指出，从被测 RTL 生成断言时，断言质量与 RTL 实现紧密耦合，早期或有 bug 的 RTL 里的错误会被带进断言。EFY 的文章强调，使用 agent 的工程师必须理解任务、知道预期结果、在接受输出前检查输出，否则无法确认任务成功完成。

**怎么用**：写每个 checker 之前先写下"spec 说了什么 + 出处"，放在 checker 注释里。RTL 行为与 spec 不符时默认 RTL 有嫌疑，作为疑似 DUT bug 或 spec 问题去提问、上报，不改 checker 去迁就 DUT，也不要让 agent 自动"对齐"。

**相关**：spec-ambiguity-escalate-never-bend-model, ai-agent-expected-result-first-never-weaken-checks, prove-every-checker-can-fail
