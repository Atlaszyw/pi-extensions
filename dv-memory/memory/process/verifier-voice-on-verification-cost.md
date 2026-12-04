---
name: verifier-voice-on-verification-cost
description: 为验证代价发声，RTL 动工前约定谁写块内、谁写接口断言
category: process
tags: [architecture, designer, assertions, cost]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ; https://semiengineering.com/big-changes-in-verification
---

**规则**：发现会显著增加验证代价的"nice-to-have"模式或架构上不一致的地方，主动说明"这样做的验证代价是什么、建议不做或简化"。RTL 动工前就约定分工：设计者写块内断言，验证者写接口断言。

**原因**：设计者在较低抽象层实现局部模块，验证者要实现接口的所有方面，所以多一个模式受影响最大的是验证（Verilab）。Synopsys 的 Mahajan 建议设计者和验证架构师在写 RTL 之前就坐下来一起规划，并区分控制逻辑、数据通路和安全区域。

**怎么用**：spec 评审纪要里专列一栏"验证代价/建议"；断言分工写进验证计划。

**相关**：spec-review-five-questions
