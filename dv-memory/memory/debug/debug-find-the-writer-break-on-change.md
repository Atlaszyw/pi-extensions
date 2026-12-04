---
name: debug-find-the-writer-break-on-change
description: 看到坏值先找谁写的，用 break-on-change 停在写入点
category: debug
tags: [debug, testbench, breakpoint, scoreboard]
source: https://blogs.sw.siemens.com/verificationhorizons/2018/01/11/debugging-complex-uvm-testbenches/
---

**规则**：看到错误的值、flag 或 scoreboard 期望，第一步是找出谁在什么时候写了它（变量变化处断点或 watch），而不是推理它"应该"是多少。

**原因**：共享状态（配置寄存器镜像、scoreboard 的 flag）可以被任何组件改写，例如某个 sequence 清掉了 scoreboard 的 flag。静态读代码很难看出是谁、在哪一拍动的手。

**怎么用**：用调试器的 break-on-change / watchpoint；没有调试器时在 TB 里加 `always @(sb.some_flag) $stop;`，仿真会停在改变发生的位置。再加实例条件和计数条件（例如 count 超过某值、只在某个实例里停），避免在无关的地方反复停。
