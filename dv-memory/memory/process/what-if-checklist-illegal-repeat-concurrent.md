---
name: what-if-checklist-illegal-repeat-concurrent
description: 每个特性过一遍 what-if：非法、重复、并发、中途打断
category: process
tags: [what-if, corner-case, planning, mindset]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ; https://semiengineering.com/when-is-verification-done-3 ; https://semiengineering.com/first-time-silicon-success-plummets/
---

**规则**：每个特性都过一遍 what-if 清单：非法/边界输入；重复操作（把 0 写到已为 0 的位、重复 enable）；同时到达的请求；操作进行中复位或撤销；spec 没写的组合。

**原因**：Verilab 的案例：低功耗位的定向测试按"写 1、检查进入、写 0、检查退出"设计，漏掉了"把 0 写到已经是 0 的位"，而这个操作会让 DUT 错误进入低功耗模式，是个 critical bug。Cadence 的 Young 说："What you cannot specify is what's going to kill you"。Axiomise 的 Darbari 说，项目里这类错误处理问题，头两三周就能挑出一堆，因为设计者没时间顾及边界条件。

**怎么用**：vPlan 每个特性下都留"合法异常"和"非法场景"两栏，每项写明 DUT 应忽略、报错还是可恢复。写不出来就是 spec 问题，按 `spec-review-five-questions` 去问。

**相关**：spec-review-five-questions, reset-not-only-power-on, escaped-bugs-are-concurrency-construct-simultaneous-events
