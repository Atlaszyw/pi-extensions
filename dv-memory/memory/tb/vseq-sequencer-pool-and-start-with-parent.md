---
name: vseq-sequencer-pool-and-start-with-parent
description: 用 sequencer 容器代替 virtual sequencer；start(sqr, this) 传 parent
category: tb
tags: [uvm, vseq, sequencer, reuse]
source: https://dvcon-proceedings.org/wp-content/uploads/1B1-DVConIndia2025_Final_Paper_3272.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：每个 agent 实现 `get_sequencer()`，env 把各 agent 的 sequencer 句柄登记到一个容器（pool 或 aggregator）。virtual sequence 从容器取句柄，在 `null` 上启动，不用 `p_sequencer` 去拿子 sequencer。

**原因**：virtual sequencer 是 OVM 时代遗留，当时配置只能经组件获取。它要求 env 用层次路径把句柄逐个拷进去，拓扑一变（block 升级为 SoC）就得改；容器方式在拓扑变化后自动更新路径。频繁从 resource DB 取 sequencer 句柄则代价较高。

**怎么用**：启动子 sequence 必传 parent：`seq.start(sqr, this)`，否则 lock/grab 和优先级继承不生效；vseq 优先级用 `start(null, this, pri)` 往下传。多 sequence 并发跑在同一 sequencer 上时，默认 FIFO 仲裁忽略优先级，要显式 `set_arbitration(UVM_SEQ_ARB_STRICT_FIFO)`（或 `UVM_SEQ_ARB_STRICT_RANDOM`）。
