---
name: scoreboard-ooo-key-indexed-queues
description: 乱序比对用 key→队列的关联数组，别对期望队列 O(n²) 逐个 compare
category: tb
tags: [scoreboard, out-of-order, performance]
source: 通用经验
---

**规则**：乱序 scoreboard 用"关联数组：key → 队列"。key 取协议 ID（AXI ID、tag、通道号）或事务内容的哈希，同一 key 内保持顺序比较。不要对整个期望队列逐个调 `compare()` 扫描。

**原因**：两两比较的复杂度随在途事务数平方增长，长回归里成为热点。按 ID 分队列也正好对应协议语义：同 ID 保序，不同 ID 可乱序。

**怎么用**：`exp_q[key].push_back(t)`；actual 到达时 `exp_q[key].pop_front()` 比较，key 不存在立刻报 "unexpected"。

**相关**：arbitration-exact-or-set-match
