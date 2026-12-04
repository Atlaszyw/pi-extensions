---
name: analysis-write-zero-time-and-ordering
description: analysis write() 零时间，只入队不等待；配对要对称，actual 可能先于 expected
category: tb
tags: [uvm, scoreboard, tlm]
source: https://verificationacademy.com/forums/uvm/uvmanalysisimpdecl-write-function-ordering ; https://github.com/lowRISC/style-guides/issues/82 ; https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf
---

**规则**：scoreboard 的 `write_xxx()` 里只做入队或简单比较，绝不等待。要等待或配对的逻辑放进 run_phase 线程，从 `uvm_tlm_analysis_fifo` 或内部队列取。同类型多路输入用 `` `uvm_analysis_imp_decl(_exp) `` 和 `` `uvm_analysis_imp_decl(_act) `` 区分。

**原因**：`write()` 是 function，monitor 不会因下游等待而停。不同 monitor 在同一时间步调 write 的先后顺序不确定，actual 比 expected 先到完全可能。`uvm_tlm_analysis_fifo` 无界，没人 get 就一直涨内存。

**怎么用**：配对逻辑要对称，哪一侧先到都存起来等另一侧。每个 analysis fifo 都要有消费者，并在 check_phase 检查 fifo 和队列为空。
