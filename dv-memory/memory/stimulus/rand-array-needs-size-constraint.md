---
name: rand-array-needs-size-constraint
description: rand 动态数组要约束 size，rand 对象数组要先 new
category: stimulus
tags: [constraint, array, randomize, null-handle]
source: https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf
---

**规则**：每个 `rand T arr[]` 都配一条 size 约束，如 `arr.size() inside {[1:16]}`。rand 类句柄数组要在 `pre_randomize` 或构造函数里按最大 size 先 new 好，再约束 size 不超过它。

**原因**：size 不受约束时数组保持原长度（初值 0），randomize 成功返回、无 warning，payload 永远为空。solver 不会为句柄数组分配对象，后面访问空句柄直接 fatal。

**怎么用**：review 时检查每个 rand 数组都有 size 约束；有 rand 对象数组时，确认 pre_randomize 里有预分配。
