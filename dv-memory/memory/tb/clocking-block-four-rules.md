---
name: clocking-block-four-rules
description: 只经 clocking block 驱动和采样，别混 @(posedge clk)，别靠 program 防 race
category: tb
tags: [clocking-block, race, driver, monitor, program-block]
source: https://www.doulos.com/knowhow/systemverilog/systemverilog-tutorials/systemverilog-clocking-tutorial/ ; https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/ ; 通用经验
---

**规则**：(1) driver 只通过 `vif.cb.sig <= val` 驱动，同步点只用 `@(vif.cb)`，不要混用 `@(posedge vif.clk)`，也不要在 `@(posedge clk)` 之后直接阻塞赋值驱动 DUT 信号。(2) 输入用 `#1step` 采样，读到的是时钟沿之前的值。(3) 同一时间步不要对同一个 clockvar（或重叠位段）驱动两次。(4) class 里的周期延迟写 `repeat(n) @(vif.cb);`。另外，不要把 program block 当成"TB 没有 race"的保证。

**原因**：#1step 采样读到沿前值、cb 驱动按非阻塞赋值处理，这两点见 Doulos 教程。混用 raw `@(posedge clk)` 与 cb 时，进程可能先于采样值更新被唤醒，读到上一拍的值，该竞争依赖仿真器调度，换工具或版本才冒出来（经验判断，未在上述教程中直接证实）。驱动后立刻读 cb 输入，拿到的仍是上次采样值。同一时间步多次驱动同一 clockvar 属于竞争，结果难以预期，容易写错（经验判断）。Siemens 的文章指出，program block 单独只处理两种 TB/DUT race：DUT 时序逻辑里误用阻塞赋值、门控时钟逻辑里误用 NBA；文章认为 clocking block 同样能处理这两种，还能处理门级仿真延迟带来的 skew race。program block 对 TB 内部的 race 毫无帮助；同一个 BFM task 若分别被 program 和 module 调用，调度区域不同（reactive 与 active），采样会错一拍。

**怎么用**：driver 和 monitor 各用自己的 clocking block（monitor 的 cb 只声明 input）。"只在某些仿真器上差一拍"或 monitor 采到的值和波形差一拍时，先 grep 有没有 `@(posedge vif.clk)` 与 `vif.cb.*` 混用、有没有绕过 clocking block 的驱动和采样。

**相关**：debug-blocking-nonblocking-rules-no-nba-clocks, interface-split-signal-driver-monitor-bfm, multi-clock-domain-agents-and-checks
