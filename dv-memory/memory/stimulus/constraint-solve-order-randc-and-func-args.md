---
name: constraint-solve-order-randc-and-func-args
description: 约束里函数实参和 randc 会被先解，派生字段放 post_randomize
category: stimulus
tags: [constraint, randc, solver, systemverilog]
source: https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf
---

**规则**：约束里避免 `a[0] == f(a)` 这种实参与左值重叠的写法，也避免不等宽 randc 变量之间的等式；派生字段放到 `post_randomize()` 里算。

**原因**：作为函数实参的 rand 变量会被先解（solver 不看函数体）。randc 变量各自先解，求解顺序由工具决定。所以 `randc bit[7:0] a; randc bit[3:0] b;` 加 `a == b` 会随机失败；多个 randc 有约束关系时，循环性也会被破坏，表现为 randc 不再 cyclic。

**怎么用**：
```systemverilog
// 坏：constraint c { a[0] == parity(a); }
function void post_randomize(); a[0] = parity(a[7:1]); endfunction
// randc 之间只比较等宽部分：constraint c { a[3:0] == b; }
```
