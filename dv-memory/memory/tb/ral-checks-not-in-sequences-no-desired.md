---
name: ral-checks-not-in-sequences-no-desired
description: 寄存器检查走 predictor 加被动比对，别写进 sequence、别比 desired
category: tb
tags: [ral, checker, reuse]
source: https://dvcon-proceedings.org/wp-content/uploads/register-this-experiences-applying-uvm-registers.pdf ; https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf
---

**规则**：可复用的寄存器检查放在被动路径：predictor 更新 mirror，再由 monitor 或 scoreboard 比对。sequence 里的 `mirror(UVM_CHECK)` 只作 directed test 的辅助。不要用 `get()`（desired 值）做检查。

**原因**：sequence 里的检查只在该 sequence 内有效，并行 sequence 会让它对寄存器值的假设很快过期；SoC 级总线不再由 TB 驱动时检查直接失效。desired 值在 randomize 后就变了，而它未必真写进 DUT（排队、事务未完成、流水线延迟）。寄存器模型对同一寄存器的并行访问有信号量串行化，靠它"让检查能工作"，会把两个接口同时访问同一寄存器的 corner case 消灭掉。

**怎么用**：寄存器配置组合的覆盖，等整套配置写完并在功能上生效后再采样，不要每写一个寄存器就采一次。
