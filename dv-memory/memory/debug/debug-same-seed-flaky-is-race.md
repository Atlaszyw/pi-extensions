---
name: debug-same-seed-flaky-is-race
description: 同 seed 时好时坏按 race 处理，先确定性复现，flaky 不许静默屏蔽
category: debug
tags: [debug, race, flaky, determinism, seed]
source: https://arxiv.org/pdf/2610.38489 ; https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html
---

**规则**：改任何东西之前，先用同一 seed、同一份代码重跑 3–5 次，确认结果一致。同 seed 仍然间歇失败，就按非确定性处理，不要当"随机"：怀疑 time-0 race、phase 顺序、delta-cycle 依赖、仿真器合法的调度差异。回归里的 flaky test 不准静默屏蔽，要单独开 bug。

**原因**：IEEE 1800 本身允许某些调度顺序不确定（标准允许这类 race），不同仿真器甚至同一仿真器的不同版本或选项都可能合法地给出不同结果，且很多写法没有任何 warning。把 flaky 当噪声屏蔽，race 会留到换工具或做门级仿真时才暴露。

**怎么用**：不一致时 grep 同一时间步多处驱动、`always` 与 `assign` 写同一信号、time-0 的 `initial` 赋值。回归系统里把"同 seed 结果不一致"单独作为一个失败类别统计。

**相关**：debug-time0-race-initial-vs-always, seed-reproducibility-same-code-tool-options
