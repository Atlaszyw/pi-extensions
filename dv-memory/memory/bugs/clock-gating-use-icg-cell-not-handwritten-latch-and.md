---
name: clock-gating-use-icg-cell-not-handwritten-latch-and
description: 时钟门控用 ICG cell，手写 latch+AND 在网表仿真可能出 hold race
category: bugs
tags: [clock-gating, icg, gls, hold-race, latch]
source: https://arxiv.org/pdf/2608.30954
---

**规则**：RTL 里的时钟门控用工艺库 ICG cell 或其行为模型，不手写 latch+AND，更不要直接写 `assign gclk = clk & en;`。门控使能的时序（须在时钟无效电平期间稳定）要在 STA 里开启 clock gating check。

**原因**：arXiv 上一项基于开源 openMSP430 的研究（预印本，单一案例）报告：手写 latch+AND 的行为级门控在 RTL 仿真里正确，但在带 SDF 的门级仿真里因门控时钟偏晚引入 hold race，结果错误；换成有特性化数据的综合 ICG 后门级仿真全部通过。没有 latch 时，使能上的毛刺会直接变成时钟毛刺（一般电路常识）。

**怎么用**：review RTL 时 grep 时钟路径上的 `&`、`|` 和 latch；GLS 用带 SDF 的时序仿真覆盖门控开关切换时刻；lint/CDC 检查门控使能来源的时钟域。

**相关**：debug-blocking-nonblocking-rules-no-nba-clocks, debug-gls-add-targeted-checks
