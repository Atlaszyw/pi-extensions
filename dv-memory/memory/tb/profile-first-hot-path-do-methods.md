---
name: profile-first-hot-path-do-methods
description: 仿真慢先跑 profiler；高频事务手写 do_*，防无人消费的队列和内存泄漏
category: tb
tags: [performance, profiling, uvm, memory]
source: https://verificationacademy.com/forums/t/simulation-profile-uvm-packer-70-of-total-simulation-time/30265 ; https://dvcon-proceedings.org/wp-content/uploads/are-ovm-uvm-macros-evil-a-cost-benefit-analysis.pdf ; https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf
---

**规则**：仿真变慢先跑仿真器 profiler，不凭直觉改代码。常见真实热点：field macro 和 `uvm_packer`（有案例占总仿真时间约 70%，改手写 streaming 打包解决）、config_db、无人消费的 fifo/mailbox、超大关联数组。

**原因**：构造和配置代码只跑几次，优先可读性；热点在每笔事务都执行的路径上。内存泄漏既拖慢仿真，最终还会崩溃。

**怎么用**：(1) 高频事务手写 `do_copy/do_compare/do_pack/convert2string`。(2) 对外发布事务用 analysis port，不用没人消费的通道。(3) scoreboard 队列通过受保护的 add 方法入队，设上限阈值，超限即报错。(4) 大型稀疏内存模型按任务或块分成多个对象，释放时整对象删除，不逐地址 `delete`（有案例从 7 小时降到 20 分钟）。(5) block 级就定期跑内存 profile，别等 SoC 级才发现泄漏。
