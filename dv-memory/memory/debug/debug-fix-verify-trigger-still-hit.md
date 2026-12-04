---
name: debug-fix-verify-trigger-still-hit
description: 修复后要确认触发条件仍被打到，再加新 seed，原 seed 过不算修好
category: debug
tags: [debug, regression, random-stability, bugfix]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ; https://verificationacademy.com/forums/t/random-stability-change-detection/35835
---

**规则**：修复后确认三件事：(1) 原 seed 通过；(2) 原 seed 下触发 bug 的条件仍然出现（用 cover 点、日志标记或断言确认）；(3) 再跑一批新 seed 也通过。只满足 (1) 不关闭 bug。

**原因**：RTL 或 TB 一改，随机流可能漂移，原 seed 不再产生那个场景，于是"通过"了，bug 还在。test/seed 对在代码修改后不保证复现同一场景。

**怎么用**：bug report 里写明触发条件对应的 cover 点或信号组合。复测时先看它在原 seed 下是否命中；不再命中就改用 directed test，或带约束的 seed 搜索重新命中。每个 seed 结束时打印一个 `$urandom` 值作"随机流指纹"，对比修改前后，就知道随机流有没有漂移。

**相关**：seed-reproducibility-same-code-tool-options, random-stability-extra-new-shifts-stimulus, directed-random-for-rare-corners
