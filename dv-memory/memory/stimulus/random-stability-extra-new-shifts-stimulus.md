---
name: random-stability-extra-new-shifts-stimulus
description: 多一次 new/$urandom 会改变后续激励，复跑对不上先疑随机稳定性
category: stimulus
tags: [random-stability, seed, uvm, reproducibility]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf
---

**规则**：随机都走对象的 randomize() 或 UVM 的 reseed 机制；sequence 和 item 名字要唯一。用 create/randomize/start 写法时，在 randomize 之前调用 `set_item_context()`，让 UVM 能按 full name 重新播种。

**原因**：对象的 RNG 在 new 时由线程 RNG 派生，线程 RNG 每次 new、fork、$urandom 都会推进。body() 里多 new 一个对象，后面子 sequence 的 rand 字段就全变了，bug 随之"消失"，过几周在另一次回归里又冒出来。`uvm_do` 是先 reseed 后随机，create/randomize/start 则是先随机后 reseed；同名 sequence/item 只能靠计数器区分。

**怎么用**：修复后用原 seed 复跑，场景对不上时先怀疑随机稳定性被破坏，不要下"已修复"的结论。需要锁定一部分随机时，对目标对象 `obj.srandom(固定值)`。

**相关**：seed-reproducibility-same-code-tool-options
