---
name: check-negative-side-no-a-no-b
description: 每条"A 则 B"配一条"无 A 则无 B"的负向检查
category: process
tags: [checker, negative-check, gating, interrupt]
source: https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf
---

**规则**：为每个使能/触发类行为写配对的负向检查：没有请求时不得有输出；门控时钟时不得翻转；错误包不得被转发；没有中断源时中断线不得拉起。

**原因**：functional qualification 发现，checker 往往只证明动作在该发生时发生了，没检查它在不该发生时不发生，于是让功能"常开"的故障检测不到。ADI 的例子是本应只在某信号有效时翻转的时钟，变成一直翻转。

**怎么用**：写 checker 时，对每条"A 导致 B"同时写一条"无 A 则无 B"。评审 checker 清单时专门数一下负向检查有多少条。

**相关**：prove-every-checker-can-fail, valid-ready-handshake-only-valid-and-ready
