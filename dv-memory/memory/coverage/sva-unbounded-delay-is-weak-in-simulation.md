---
name: sva-unbounded-delay-is-weak-in-simulation
description: 无界 ##[1:$] 在仿真里默认是弱的，永远不会失败
category: coverage
tags: [sva, liveness, weak-strong, bounded]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf
---

**规则**：活性需求在仿真中写成有界形式（`##[1:MAX_LAT]`），MAX_LAT 来自规格。formal 确实需要无界活性时写 `strong(##[1:$] gnt)`，并打开仿真器"结束时报告未完成 attempt"的选项。检查 `not(write ##1 read)` 要写成 `not strong(write ##1 read)`，否则会无意变成活性属性。

**原因**：SV-2009 起属性默认是弱的，没有任何有限轨迹能证伪 `req |-> ##[1:$] gnt`，所以 grant 永远不来也算通过。不同 formal 工具对旧代码的强弱解释曾经不一致。

**怎么用**：review 时 grep `##[` 后跟 `$]`，逐条决定改成有界还是显式 strong。
