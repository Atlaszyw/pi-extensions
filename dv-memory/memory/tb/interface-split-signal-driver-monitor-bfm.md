---
name: interface-split-signal-driver-monitor-bfm
description: 接口拆成纯信号 interface + driver BFM + monitor BFM，避免上层多驱动
category: tb
tags: [uvm, interface, reuse, bind]
source: https://dvcon-proceedings.org/wp-content/uploads/slaying-the-uvm-reuse-dragon-issues-and-strategies-for-achieving-uvm-reuse.pdf ; https://dvcon-proceedings.org/wp-content/uploads/1B1-DVConIndia2025_Final_Paper_3272.pdf
---

**规则**：DUT 接口拆三段：只有 wire 的 signal interface、带 clocking block 输出的 driver BFM、只采样的 monitor BFM。passive 时只实例化 monitor BFM。上层用 `bind` 或分层 `assign` 把 signal interface 接到 DUT 内部总线。

**原因**：block 级由 clocking block 驱动的输入，到顶层变成另一个 RTL 块的输出，形成多驱动，编译直接报错（如 "Illegal combination of driver and output clockvar"）。用 `ifndef` 删 clocking block output 来规避，会在代码里散布宏开关。

**怎么用**：新 agent 直接按三段式写。接管已有单体 interface 时，至少把 clocking block 的 output 声明挪进 driver 专用 interface。
