---
name: verify-intent-not-implementation
description: checker/模型的期望值只从 spec 推导，不照 RTL 写法或注释
category: process
tags: [spec, checker, reference-model, mindset]
source: 通用经验（核心论点） ; https://ar5iv.labs.arxiv.org/html/2505.07995（只佐证"LLM 从 RTL 生成的断言与 RTL 实现强耦合"一点）
---

**规则**：checker、参考模型、断言里的期望行为，只能从 spec（及与架构师书面确认过的意图）推导，不能照 RTL 的写法、注释或信号名推导。读 RTL 只为找可观测点和白盒风险点。

**原因**：照着 RTL 写出来的检查和 DUT 同源，设计里的意图级 bug 会被一起"认同"。Spec2Assertion 一文也指出，从 RTL 生成断言时，断言质量与 RTL 实现紧密耦合，早期或有 bug 的 RTL 里的错误会被带进断言。

**怎么用**：写每个 checker 之前先写下"spec 说了什么 + 出处"，放在 checker 注释里。RTL 行为与 spec 不符时默认 RTL 有嫌疑，去提问，不改 checker 去迁就 DUT。

**相关**：spec-ambiguity-escalate-never-bend-model, ai-generated-checks-anchor-to-spec
