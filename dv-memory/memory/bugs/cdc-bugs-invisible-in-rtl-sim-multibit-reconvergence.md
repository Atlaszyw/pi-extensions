---
name: cdc-bugs-invisible-in-rtl-sim-multibit-reconvergence
description: CDC bug 在 RTL 仿真里看不到，多 bit、脉冲丢失、reconvergence 是重灾区
category: bugs
tags: [cdc, metastability, synchronizer, gray-code, reconvergence]
source: Clock Domain Crossing (CDC) Design & Verification Techniques Using SystemVerilog, SNUG Boston 2008 ; 通用经验
---

**规则**：遇到跨时钟域信号逐项检查：多 bit 总线不能每 bit 各自过两级同步器；Gray 码只对每次变化 ±1 的计数器有效；快时钟域到慢时钟域的单周期脉冲会丢（改用 toggle 或握手）；分别同步过来的多个信号在目的域重新汇合（reconvergence）时可能错拍。结构 CDC 工具的 waiver 必须能追溯到具体理由。

**原因**：RTL 仿真里同步器永远是确定的两拍延迟，这些 bug 在普通仿真里不会出现。真实硬件中每个 bit 的亚稳态可能落在不同拍，多 bit 值会被采成从未存在过的中间值。reconvergence 可出现在任意逻辑深度，结构检查难以穷尽，错误的约束或 waiver 还会把真问题藏起来。

**怎么用**：对复杂 reconvergence 做带亚稳态注入的仿真（在同步器输出上随机多延迟或少延迟一拍）。RTL 或网表修改后重新 review CDC 约束和 waiver。测试要覆盖两个时钟频率比的极端（最快对最慢）。

**相关**：multi-clock-domain-agents-and-checks, rdc-same-clock-different-async-reset-not-seen-by-cdc
