---
name: debug-blocking-nonblocking-rules-no-nba-clocks
description: 阻塞/非阻塞赋值规则，不用 #0，时钟不能经过 NBA 产生
category: debug
tags: [debug, race, nonblocking, verilog, gated-clock]
source: Nonblocking Assignments in Verilog Synthesis, Coding Styles That Kill!, SNUG 2000 ; https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/
---

**规则**：时序逻辑用 `<=`；组合逻辑用 `=`；同一个 always 块里不混用两种赋值；同一个变量不在多个 always 块里赋值；想看 NBA 更新后的值用 `$strobe`；不用 `#0`。由 NBA 产生的派生/门控时钟，不能再去采样父时钟域的数据。

**原因**：`#0` 只是把事件推到 inactive region，并不消除竞争。用 NBA 产生的时钟（如 `gclk <= clk & en;`）比父时钟推迟一个 NBA 更新：由它驱动的 flop 采样父域 flop 的输出时，数据在同一时间步已先更新，采到本拍的新值，这是 DUT 内部的 race。时序逻辑里误用阻塞赋值同样是 DUT 内部 race。program block 只处理这两类 DUT 内部 race 引起的 TB/DUT 竞争，并不修复它们。

**怎么用**：review RTL 时 grep `#0`、时序块里的 `=`、多个 always 驱动同一信号、`always @(posedge gclk)` 中 gclk 的来源。在行为级时钟生成进程里用阻塞赋值（使时钟与父时钟在同一 active 区更新），或直接用库里的分频器/ICG cell；门控时钟的组合形式也可以用 `assign`，但真实门控仍应使用 ICG。

**相关**：debug-clocking-block-not-program-block, debug-time0-race-initial-vs-always
