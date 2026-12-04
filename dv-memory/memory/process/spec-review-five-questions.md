---
name: spec-review-five-questions
description: spec 评审早问五类问题，设计者答得含糊的点标高风险
category: process
tags: [spec-review, designer, arbiter, risk]
source: https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf ; https://semiengineering.com/big-changes-in-verification
---

**规则**：spec 评审时优先追问五类问题：(1) 支持的异常（软复位、协议错误、FIFO 满）的行为写清楚了没有；(2) 明确不支持哪些场景，DUT 遇到时是忽略还是复位恢复；(3) 同时到达或竞争的情况（两个请求同时到仲裁器）；(4) 可配置参数的合法组合；(5) 每个场景"期望什么、不期望什么"。

**原因**：Verilab 的要求是：合法异常必须写进设计 spec，spec 也必须写明不支持什么。Codasip 的 Luc 的做法是让设计者讲这个块怎么工作，再问"两个请求同时到这个仲裁器会怎样"；如果设计者答"不知道，大概会这样"，说明他没掌握全局，Luc 就会更多地测这个仲裁器。

**怎么用**：把设计者回答含糊的点标成高风险，加大激励和检查投入；答案写回 spec 或问题清单。

**相关**：what-if-checklist-illegal-repeat-concurrent, arbiter-bounded-liveness-per-requester-starvation, spec-ambiguity-close-with-written-answer
