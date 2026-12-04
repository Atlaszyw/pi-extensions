---
name: prove-every-checker-can-fail
description: 每个新 checker 都要注入故障证明会报错，并确认输出都被检查
category: process
tags: [checker, mutation, fault-injection, adi, bring-up]
source: https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf
---

**规则**：每个新 checker 或 scoreboard 上线时，人为制造一次违规（force DUT 信号、改期望、用 mutation/functional qualification 工具），确认它会报错；逐个 DUT 输出确认有 checker，并且该 checker 在回归里真正启用（看 log 里的比对计数）。

**原因**：ADI 用 Certitude 做 functional qualification 后的结论是"每个环境都有问题"。最常见的问题：(1) 以为被监测的输出其实没检查，多是接口控制 pin，有一例是工程师误解协议，删掉了数据总线低位的检查，这些 pin 在翻转，所以覆盖都显示已覆盖；(2) 缺少多次复位的测试；(3) 故障被激活却没传播到 checker，最坏情况下 30% 的故障是这种 NP（non-propagated）类；(4) 缺少负向检查；(5) checker 本身写错：复制粘贴、断言不触发、误解 spec。

**怎么用**：把"注入一个 bug，TB 能抓到"作为 TB bring-up 的退出条件。注入顺序：先连接级（输出 stuck-at-0/1、取反），再复位，再同步控制流（条件恒真/恒假），最后逻辑运算符替换。连接级故障都抓不到，说明有大洞，先修这个再往下做。

**相关**：mutation-testing-checker-strength, debug-scoreboard-must-prove-it-compared, check-negative-side-no-a-no-b
