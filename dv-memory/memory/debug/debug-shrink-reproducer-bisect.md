---
name: debug-shrink-reproducer-bisect
description: 保持 seed 缩短测试并逐类关随机维度，二分时间和激励找最短复现
category: debug
tags: [debug, bisect, minimization, directed-test]
source: https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html ; https://web.eecs.umich.edu/~imarkov/pubs/jour/tcad07-butramin.pdf
---

**规则**：先保持 seed 不变，缩短测试（减少事务数），再逐类关闭随机维度（地址、长度、burst 类型、延迟），直到找到仍能复现的最短场景。最后把它固化成 directed test 放进回归。

**原因**：调试成本和 trace 长度成正比；缩短本身就是定位：关掉哪个随机维度后 bug 消失，那个维度就和根因有关。学术工作（Butramin）也表明，随机仿真产生的失败 trace 通常能缩到原长度的很小一部分。

**怎么用**：时间上二分：在失败时刻的一半处打印 DUT 状态，已经坏了说明根因更早，还干净说明在后半段。激励上二分：用 plusarg 控制事务数和各随机开关。缩减时要确认触发条件（某个 cover 点或日志标记）仍然命中：改激励会改变随机流，"bug 消失"可能只是场景没了。

**相关**：debug-fix-verify-trigger-still-hit, random-stability-extra-new-shifts-stimulus
