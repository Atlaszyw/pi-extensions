---
name: reset-not-only-power-on
description: 在各种状态下施加复位，检查状态清干净、能重新正常工作
category: process
tags: [reset, adi, coverage, scoreboard]
source: https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ; https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ; https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf
---

**规则**：在 DUT 的各种状态下施加复位（传输中、FIFO 非空、进入或退出低功耗途中），并检查复位后所有状态被清干净、可以重新正常工作。

**原因**：ADI 的经验：几乎所有环境起初都没有在一个测试里多次断言复位的用例，只测了上电复位，常见借口是"难写、monitor 要返工"。Pentium 4 有 3.4% 的 bug 是复位时状态没被清除/初始化。Verilab 指出，复位覆盖常因初始复位而显示非零，是误导，应排除初始复位，只统计后续复位事件。

**怎么用**：每个 agent 和 scoreboard 都要支持复位中途到来（丢弃在途事务、清空期望队列）；vPlan 里列一条"随机时刻复位"场景，复位覆盖按 DUT 当时所处的状态分 bin。

**相关**：reset-sweep-mid-transaction-functional-rdc, reset-aware-components-fork-disable, sample-low-frequency-skip-initial-reset
