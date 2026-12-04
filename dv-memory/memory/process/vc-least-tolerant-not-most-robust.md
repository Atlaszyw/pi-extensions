---
name: vc-least-tolerant-not-most-robust
description: VC/monitor 零容忍：偏离协议立即报错，不自动 NACK、重传
category: process
tags: [vc, monitor, error-injection, mindset]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf
---

**规则**：VC/monitor 发现任何偏离协议的行为都立即报错并让测试失败；不要像设计那样做容错、自动重试、自动回 NACK、在 monitor 里做自适应时钟恢复（CDR）。

**原因**：正常（无错误注入）仿真里 DUT 本不该出错，VC 如果自动回 NACK 或超时自动重传，就会把 DUT 错误掩盖掉，让本该失败的仿真继续跑下去。在 monitor 里做 CDR，算法越健壮，越会容忍 DUT 的错误数据率。原文的说法是：验证的目标不是复制现实，而是以最彻底的方式验证设计。

**怎么用**：TB 默认零容忍；容错、重传、错误响应只在错误注入测试里由测试显式打开。需要采样无时钟的数据时，更好的做法是用与 DUT 同源的参考时钟，而不是在 monitor 里恢复时钟。

**相关**：tb-must-not-trust-dut-signals
