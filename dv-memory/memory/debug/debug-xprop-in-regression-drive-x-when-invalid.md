---
name: debug-xprop-in-regression-drive-x-when-invalid
description: 回归开 Xprop，TB 在 valid 为低的周期把 data 驱动成 X
category: debug
tags: [debug, xprop, x-optimism, driver, regression]
source: https://opentitan.org/book/doc/contributing/dv/methodology/index.html ; https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf ; 通用经验
---

**规则**：做覆盖率收敛的回归时打开仿真器的 Xprop（VCS 和 Xcelium 都提供 optimistic/pessimistic 两种模式）。TB driver 在 valid 为低的周期把 data/addr/ctrl 驱动成 X，而不是 0。

**原因**：不开 Xprop 时 if/case 把 X 吃掉，控制路径上的 X bug 看不出来。无效周期驱动 0 会掩盖"DUT 在 valid 为低时仍使用 data"这类 bug，驱动 X 才能让它传播出来。OpenTitan 选择 pessimistic 模式，并列为覆盖率收敛回归的强制项，称带来的 wall-clock 开销小于 10%。

**怎么用**：随机初始化（仿真器的 random-init 选项）不能替代 Xprop：它只是让每次运行取一个确定值，查不出 X-optimism，也不能证明初始化正确。Xprop 报告里的 X 要按"合法 X / 真 bug / pessimism 假 X"三类分流，别全局关掉。

**相关**：debug-x-optimism-if-case-rtl-pass-netlist-fail, debug-x-trace-to-origin
