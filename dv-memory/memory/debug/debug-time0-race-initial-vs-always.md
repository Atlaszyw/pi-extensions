---
name: debug-time0-race-initial-vs-always
description: time-0 时 initial 与 always 启动顺序不定，别依赖 time-0 边沿
category: debug
tags: [debug, race, time-0, always_comb, reset]
source: 通用经验（IEEE 1800 always_comb 的 time-0 语义）
---

**规则**：不要在 time 0 靠赋值产生一个"边沿"让 always 块捕获（例如 `initial rst_n = 0;` 期望触发 `always @(negedge rst_n)`）。组合逻辑用 `always_comb`，不用 `always @*`。

**原因**：LRM 不规定 initial 和 always 的启动先后。若 initial 先执行，always 还没进入等待，就会错过这个 X→0 的边沿，结果随仿真器或编译选项而变。`always_comb` 保证在 time 0 执行一次，`always @*` 要等输入变化才执行，因此只由常量驱动的组合输出会一直保持 X。

**怎么用**：复位在 time 0 保持无效值，延迟后再拉有效，例如 `initial begin rst_n = 1; #1 rst_n = 0; ... end`，让边沿发生在所有进程都已就绪之后。遇到"只在某个仿真器上失败"或"开了优化才失败"的 time-0 现象，先怀疑这一条。

**相关**：debug-same-seed-flaky-is-race
