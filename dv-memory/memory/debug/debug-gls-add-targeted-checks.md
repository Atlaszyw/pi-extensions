---
name: debug-gls-add-targeted-checks
description: 门级仿真不只重跑 RTL 测试，要加针对性检查找 RTL/STA/LEC 看不到的问题
category: debug
tags: [debug, gls, netlist, sdf, cdc, reset]
source: https://dvcon-proceedings.org/wp-content/uploads/gatelevel-simulations-continuing-value-in-functional-simulation.pdf
---

**规则**：GLS 要加针对性检查：同步器输入的毛刺检查；同步器漏采时注入随机输出；悲观的 reset recovery 检查；对设计声称"不需要复位"的 flop 做随机初始化；宏单元（memory、第三方 IP）输入的毛刺和 timing check；RTL 与 GLS 的逐周期比对。

**原因**：ADI 总结的 GLS 独有发现：非复位 flop 上电值为 0 或 1 时行为不同（RTL 仿真里被掩盖）；错误或缺失的 multicycle/false path 约束；不同复位域接口 flop 的时序（STA 默认不查）；宏单元输入的组合毛刺；同步器输入前的组合逻辑导致误采；复位毛刺；复位与 D 同时变化造成的非确定行为；库与功能预期不符；LEC 没用全 define 造成的 `ifdef` 差异。

**怎么用**：GLS 测试集选功能上已经稳定的测试。TB 里引用内部信号（tap）的 checker 在网表中可能被优化掉或改名，要提前做 tap 保留或改名映射。

**相关**：debug-gls-x-real-or-pessimism-sdf-annotated, debug-sim-synth-lec-same-design
