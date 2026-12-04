---
name: debug-clocking-block-not-program-block
description: TB 与 DUT 之间用 clocking block，别指望 program block 消除 race
category: debug
tags: [debug, race, clocking-block, program-block]
source: https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/
---

**规则**：driver 和 monitor 通过 clocking block（显式 input/output skew）驱动和采样 DUT，不要在 `@(posedge clk)` 后直接阻塞赋值驱动 DUT 信号。不要把 program block 当成"TB 没有 race"的保证。

**原因**：program block 单独只处理两种 TB/DUT race：DUT 时序逻辑里误用阻塞赋值、门控时钟逻辑里误用 NBA，clocking block 已经覆盖这两种，还额外处理门级仿真延迟带来的 skew race。它对 TB 内部的 race 毫无帮助。另外，同一个 BFM task 若分别被 program 和 module 调用，调度区域不同（reactive 与 active），采样会错一拍。

**怎么用**：TB 驱动时序统一成"clocking block 驱动、clocking block 采样"。monitor 采到的值和波形差一拍时，先检查是否绕过了 clocking block。

**相关**：clocking-block-four-rules, debug-blocking-nonblocking-rules-no-nba-clocks
