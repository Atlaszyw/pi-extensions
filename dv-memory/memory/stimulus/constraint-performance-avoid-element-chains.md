---
name: constraint-performance-avoid-element-chains
description: transaction 约束要轻，元素链式关系和嵌套 foreach 改过程化
category: stimulus
tags: [constraint, performance, foreach, post-randomize]
source: https://dvcon-proceedings.org/wp-content/uploads/unconstrained-uvm-systemverilog-performance.pdf
---

**规则**：transaction 类的约束要轻（一次仿真随机几十万次以上），config 类可以重。数组元素之间有链式关系（`data[i] > data[i-1]`）或用嵌套 foreach 做 unique 时，改成在 `post_randomize` 里过程化生成，或改用 `unique {arr}`；复杂乘除挪到 `pre_randomize` 预先算好。

**原因**：foreach 每展开一个元素就多一条约束；元素之间一旦关联，全部元素必须同时求解，时间和内存都会爆炸。solve-before 有时能加速，但会改变分布，加完要重看直方图。

**怎么用**：profile 显示 randomize 占比高时，先找 item 类里的 foreach 和元素关联。过程化生成的变量记得去掉 `rand`。
