---
name: parameterized-interface-max-width-vif
description: 参数化接口用最大宽度 vif；lane vif 数组别在 generate initial 里填
category: tb
tags: [uvm, interface, vif, race]
source: https://dvcon-proceedings.org/wp-content/uploads/slicing-through-the-uvms-red-tape-a-frustrated-users-survival-guide.pdf
---

**规则**：不要把 `virtual intf #(W)` 传进 class 世界，优先 maximal-footprint：interface 按最大宽度声明，运行时掩码或扩展。参数化 lane 数时，外层 interface 里放无参 lane interface 数组，vif 数组用**声明初始化里调用函数**填充，不用 generate 循环里的 `initial`。

**原因**：参数化 vif 迫使 agent、driver、sequence 全部参数化，参数扩散到整个 TB。generate 里的 `initial` 与 tb_top 里 `config_db::set` + `run_test` 所在 `initial` 的执行顺序不确定，可能把 null vif 放进 config_db；声明初始化保证先于所有 initial 执行。

**怎么用**："vif is null" 只在部分仿真器或部分种子出现时，先怀疑时间 0 的 initial 竞争。
