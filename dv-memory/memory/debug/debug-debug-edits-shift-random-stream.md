---
name: debug-debug-edits-shift-random-stream
description: 调试改动（多 new 对象、多调随机、多 fork）会改变随机流，重跑对不上先查它
category: debug
tags: [debug, random-stability, rng, rerun]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf
---

**规则**：调试重跑的结果和回归不一致时，先怀疑调试改动破坏了随机稳定性：多 new 了对象、多 fork 了线程、多调了一次 `$urandom` 或 `randomize()`。调试用的打印和检查不要消耗随机数，也不要在调试分支里创建对象。

**原因**：SystemVerilog 的 RNG 按线程和对象分配，对象的初始种子取决于创建它的线程的 RNG 状态。同一线程里多一次实例化或随机调用，后续随机值全都会变。

**怎么用**：复现失败尽量用和回归完全相同的命令行和代码，调试行为只通过 plusarg 打开，并保证开关两种状态下消耗的随机数一致。对不上时，用 seed 结束时打印的随机流指纹判断是不是随机流漂了。

**相关**：random-stability-extra-new-shifts-stimulus, seed-reproducibility-same-code-tool-options
