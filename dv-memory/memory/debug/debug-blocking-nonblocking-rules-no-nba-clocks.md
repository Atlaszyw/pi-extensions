---
name: debug-blocking-nonblocking-rules-no-nba-clocks
description: 阻塞/非阻塞赋值规则，不用 #0，时钟不能经过 NBA 产生
category: debug
tags: [debug, race, nonblocking, verilog, gated-clock]
source: Nonblocking Assignments in Verilog Synthesis, Coding Styles That Kill!, SNUG 2000 ; https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/
---

**规则**：时序逻辑用 `<=`；组合逻辑用 `=`；同一个 always 块里不混用两种赋值；同一个变量不在多个 always 块里赋值；想看 NBA 更新后的值用 `$strobe`；不用 `#0`。派生时钟、门控时钟不能用 NBA 产生。

**原因**：`#0` 只是把事件推到 inactive region，并不消除竞争。用 NBA 产生的时钟比数据晚一个 NBA 更新：由它驱动的 flop 采样时，数据已经是本拍的新值，这是 DUT 内部的 race。时序逻辑里误用阻塞赋值同样是 DUT 内部 race。program block 只处理这两类 DUT 内部 race 引起的 TB/DUT 竞争，并不修复它们。

**怎么用**：review RTL 时 grep `#0`、时序块里的 `=`、多个 always 驱动同一信号、`always @(posedge gclk)` 中 gclk 的来源。分频和门控时钟用 `assign` 或 ICG 模型产生。

**相关**：debug-clocking-block-not-program-block, debug-time0-race-initial-vs-always
