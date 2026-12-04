---
name: monitor-phase-level-transactions
description: 多通道可重叠协议（AXI）的 monitor 要额外发 phase 级事务
category: tb
tags: [uvm, monitor, axi, scoreboard]
source: https://dvcon-proceedings.org/wp-content/uploads/monitors-monitors-everywhere-who-is-monitoring-the-monitors.pdf
---

**规则**：AXI 这类多通道、可重叠的协议，monitor 除了发完整事务，还要在关键阶段（地址握手、每个数据 beat、响应）发 phase 级事务。

**原因**：只在事务完成后才发的 monitor 丢失时间点信息。写数据只写了一半时，一个重叠的 READ 读到部分新数据，这种行为用完整事务建不了模型，scoreboard 只会误报或漏报。

**怎么用**：设计 monitor 时先问"scoreboard 要不要在事务中途做判断"。要的话加一个 phase 级 analysis port，与完整事务端口并存。
