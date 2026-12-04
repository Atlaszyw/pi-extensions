---
name: sva-sampled-value-and-x-pitfalls
description: SVA 采样值函数、action block、X 与时钟沿的几个写了等于没写
category: coverage
tags: [sva, sampled-value, lint, clock]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf
---

**规则**：(1) `$stable(sig[idx])` 中 idx 可变时改用 generate 展开（`(i==idx) |-> $stable(sig[i])`）；(2) action block 里打印信号用 `$sampled(sig)`；(3) `$onehot(v)` 要配 `!$isunknown(v)`；(4) 时钟写边沿 `@(posedge clk)`，门控时钟写 `@(posedge clk iff en)`，不要写 `@(clk && en)`；(5) 不要写 `not (a |-> b)`，它等价于 `a && !b`，要求 a 每拍为真。

**原因**：采样值函数连索引也取过去的值，会拿 sig[6] 的当前值和 sig[5] 的旧值比较。action block 打印当前值，与判定所用的值差一拍。`$onehot(v)` 对含 X 的向量可能返回 1。没写边沿的时钟双沿触发，`b[*8]` 实际只数 4 个周期。`clk && en` 中 en 的毛刺会产生假时钟沿。

**怎么用**：把这五条做成 SVA lint 规则，新写的断言逐条过一遍。
