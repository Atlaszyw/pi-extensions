---
name: ai-generated-checks-anchor-to-spec
description: AI 生成的断言和 checker 以 spec 为依据，先注入违规验证再计入
category: process
tags: [ai, agent, assertions, spec]
source: https://ar5iv.labs.arxiv.org/html/2505.07995 ; https://www.electronicsforu.com/?p=208608 ; 通用经验（注入违规的检验）
---

**规则**：用 LLM 或 agent 生成断言、checker、参考模型时，以 spec 作为行为依据。需要读 RTL（取信号名、时序）时，RTL 的行为不能覆盖 spec 的意图。生成结果先通过"注入违规会报错"的检验，才计入进度。

**原因**：Spec2Assertion 一文指出，从被测 RTL 生成断言时，断言质量与 RTL 实现紧密耦合，早期或有 bug 的 RTL 里的错误会被带进断言。EFY 的文章强调，使用 agent 的工程师必须理解任务、知道预期结果、在接受输出前检查输出，否则无法确认任务成功完成。

**怎么用**：在 checker 的注释里注明对应的 spec 条目；RTL 与 spec 冲突时上报疑似 DUT bug 或 spec 问题，不要让 agent 自动"对齐"。

**相关**：verify-intent-not-implementation, ai-agent-expected-result-first-never-weaken-checks
