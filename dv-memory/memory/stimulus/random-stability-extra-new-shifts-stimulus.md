---
name: random-stability-extra-new-shifts-stimulus
description: 多一次 new/fork/$urandom 会改变后续激励，复跑对不上先疑随机稳定性
category: stimulus
tags: [random-stability, seed, reseed, uvm, debug]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ; 通用经验（随机流指纹）
---

**规则**：随机都走对象的 randomize() 或 UVM 的 reseed 机制。create sequence 和 sequence item 时给唯一名字，不用空名或同名；用 create/randomize/start 写法时，在 randomize 之前调用 `set_item_context()`，让 UVM 能按 full name 重新播种。调试用的打印和检查不要消耗随机数，也不要在调试分支里 new 对象或 fork 线程。

**原因**：SystemVerilog 的 RNG 按线程和对象分配：对象的 RNG 在 new 时由创建它的线程的 RNG 派生，线程 RNG 每次 new、fork、$urandom 都会推进。body() 里多 new 一个对象，后面子 sequence 的 rand 字段就全变了，bug 随之"消失"，过几周在另一次回归里又冒出来。UVM 对 sequence 和 item 的手动 reseed 基于 full name（前面加上所在 sequencer 的路径），但 UVM 不强制名字唯一，甚至允许没有名字；名字相同时手动 reseed 失去意义，只能靠计数器区分，hierarchy 里多加一个 item 就可能改变其他 sequence 的随机值。`uvm_do` 是先 reseed 后随机，create/randomize/start 则是先随机后 reseed。

**怎么用**：修复后或加了调试代码后用原 seed 复跑，场景对不上时先怀疑随机稳定性被破坏，不要下"已修复"的结论；可在每个 seed 结束时打印一个 `$urandom` 值作"随机流指纹"来比对。调试行为只通过 plusarg 打开，并保证开关两种状态下消耗的随机数一致。在 sequence 基类的 `pre_start()` 里用 `get_full_name()` 手动 reseed；需要锁定一部分随机时，对目标对象 `obj.srandom(固定值)`。

**相关**：seed-reproducibility-same-code-tool-options, debug-fix-verify-trigger-still-hit, debug-shrink-reproducer-bisect
