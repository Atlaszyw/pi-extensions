---
name: clocking-block-four-rules
description: driver 只经 clocking block 驱动并用 @(cb) 同步，别混 @(posedge clk)
category: tb
tags: [systemverilog, clocking-block, race, driver]
source: https://www.doulos.com/knowhow/systemverilog/systemverilog-tutorials/systemverilog-clocking-tutorial/ ; 通用经验
---

**规则**：(1) driver 只通过 `vif.cb.sig <= val` 驱动，同步点只用 `@(vif.cb)`，不要混用 `@(posedge vif.clk)`。(2) 输入用 `#1step` 采样，读到的是时钟沿之前的值。(3) 同一时间步不要对同一个 clockvar（或重叠位段）驱动两次。(4) class 里的周期延迟写 `repeat(n) @(vif.cb);`。

**原因**：#1step 采样读到沿前值、cb 驱动按非阻塞赋值处理，这两点见 Doulos 教程。混用 raw `@(posedge clk)` 与 cb 时，进程可能先于采样值更新被唤醒，读到上一拍的值，该竞争依赖仿真器调度，换工具或版本才冒出来（经验判断，未在上述教程中直接证实）。驱动后立刻读 cb 输入，拿到的仍是上次采样值。重复驱动产生运行时错误或 X。

**怎么用**：driver 和 monitor 各用自己的 clocking block（monitor 的 cb 只声明 input）。"只在某些仿真器上差一拍"时，先 grep 有没有 `@(posedge vif.clk)` 与 `vif.cb.*` 混用。
