---
name: red-flag-unreliable-pass-criteria
description: 通过判据由统一消息机制在仿真结束时给出，比对数为 0 判失败
category: process
tags: [red-flag, pass-fail, regression, messaging]
source: https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ; 通用经验（比对数大于 0、期望队列清空）
---

**规则**：通过判据必须由统一的消息/报告机制在仿真结束时给出，并且同时满足：仿真正常跑完、错误计数为 0、scoreboard 期望队列已清空、实际比对次数大于 0。不依赖各测试自己打印，也不依赖后处理脚本去 grep。

**原因**：ADI 的经验是，让测试作者各自打印错误、再靠复杂的后处理脚本统计错误，会在回归里制造假通过；pass/fail 判据一旦配错，functional qualification 也会把没检测到的故障误报为检测到。

**怎么用**：每个测试结束时打印比对计数，比对数为 0 的"通过"一律判为失败或待查；回归脚本只认统一消息机制的结束摘要。

**相关**：debug-scoreboard-must-prove-it-compared, prove-every-checker-can-fail
