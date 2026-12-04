---
name: constraint-width-sign-overflow
description: 约束按 Verilog 位宽符号求值，溢出和负数悄悄放大解空间
category: stimulus
tags: [constraint, width, signed, sum]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-constraints-appreciating-what-you-forgot-in-school-to-get-better-results.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf
---

**规则**：(1) 数组求和写 `arr.sum() with (int'(item))`；(2) 加法、移位可能溢出时显式扩位，如 `5'(A)+B`；(3) 上下界用 `inside {[lo:hi]}` 写死，别拿有符号的 `int` 当无符号量。

**原因**：`bit` 数组的 `sum()` 结果与元素同宽（1 bit），`bits.sum() == 3` 之类约束必失败。`A+B` 按操作数最大宽度截断，`4+14` 变成 2 却"满足"约束。`rand int max_addr; addr < max_addr` 里 solver 可选 -1，转无符号后变 0xFFFFFFFF。这些都不报错，只产生合法但违背意图的值。减法下溢还会让 `inside {[i-len+1 : end]}` 区间上下界颠倒，约束恒真，生成重叠地址。

**怎么用**：约束里凡有 `+ - << sum() product()` 或混用 signed/unsigned，逐个核对位宽；`byte`/`int` 默认有符号，表示无符号量时改用 `bit[7:0]`/`bit[31:0]`。
