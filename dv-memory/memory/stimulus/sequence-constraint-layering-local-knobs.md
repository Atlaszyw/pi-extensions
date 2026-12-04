---
name: sequence-constraint-layering-local-knobs
description: 合法性约束与用户 inline 约束分层，防止悄悄收窄分布
category: stimulus
tags: [sequence, constraint, layering, uvm_do_with]
source: https://dvcon-proceedings.org/wp-content/uploads/be-a-sequence-pro-to-avoid-bad-con-sequences-.pdf
---

**规则**：内部派生关系（如"INCR 必须对齐"）放在下层 sequence 或 item，上层只暴露少量 knob；两步随机化：先随机本层 knob，再 `uvm_do_with` 下层并用 `local::` 传参。

**原因**：Verilab 的例子：`(burst==INCR) -> addr%4==0` 与用户的 `addr=='h4321` 同层求解，结果只会生成 WRAP，不报错，覆盖却少了一半。knob 越多，误用组合越多。

**怎么用**：
```systemverilog
rand burst_t burst; constraint { burst inside {WRAP, INCR}; }
`uvm_do_with(seq, {addr == local::addr; burst == local::burst;})
```
这样冲突以随机化失败的形式暴露，不会被吞掉。项目相关的范围约束放 config 对象，sequence 通过 accessor 读取。
