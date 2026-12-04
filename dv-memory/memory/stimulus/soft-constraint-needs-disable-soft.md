---
name: soft-constraint-needs-disable-soft
description: soft 约束不冲突就不让位，测试想放宽范围须 disable soft
category: stimulus
tags: [constraint, soft, vip, base-class]
source: https://dvcon-proceedings.org/wp-content/uploads/soft-constraints-in-systemverilog-semantics-and-challenges.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf
---

**规则**：VIP 和基类里的 soft 只用来给单值默认（如 `soft len == 4`）。用 soft 限定了范围的，测试想放宽时必须写 `disable soft x;`。

**原因**：soft 只在冲突时才被丢弃。基类有 `soft x>2; soft x<10`，测试写 `with {x inside {[0:20]};}` 并不冲突，结果 x 只能取 3..9，测试以为覆盖了 0..20。优先级：inline > 派生类 > 基类；同一块中后写的 > 先写的。

**怎么用**：
```systemverilog
obj.randomize() with { disable soft x; x inside {[0:20]}; };
```
覆盖率出现"某个范围永远打不到"时，先 grep 所有相关的 soft 约束。

**相关**：coverage-hole-triage-order
