---
name: debug-step-and-compare-first-divergence
description: 有参考模型时在提交点逐步比对，第一个分歧点就是调试起点
category: debug
tags: [debug, reference-model, iss, step-and-compare, divergence]
source: https://dev.to/alpinumblogs/risc-v-lockstep-co-simulation-retirement-level-step-and-compare-for-faster-verification-debug-gpe
---

**规则**：有参考模型（ISS、golden model）时，在每个"提交点"（指令 retire、事务完成）做 step-and-compare，不要等测试结束再比。第一个分歧点就是调试起点。比较范围先窄后宽：先只比 PC 或地址，再加 GPR、CSR、内存。

**原因**：测试结束才比较时，错误早已传播，离根因可能隔了成千上万周期。在 retire 点比较，也避开了流水线中间态带来的假报错。

**怎么用**：mismatch 时记录 retire index、指令或事务上下文、expected vs actual、前面几条的短窗口和 seed。中断、debug request 这类异步事件要在可复现的位置注入（固定在某个 retire 点）；timer、随机 I/O 等非确定源要 mask 或 stub，否则会产生假分歧。
