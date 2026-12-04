---
name: multi-clock-domain-agents-and-checks
description: 每个时钟域独立 clocking block/agent；跨域检查只看到达和延迟窗口
category: tb
tags: [clock, cdc, scoreboard, race]
source: https://verificationacademy.com/forums/t/race-conditions-and-clocking-block/30387 ; 通用经验
---

**规则**：每个时钟域用自己的 interface/clocking block 和 agent，monitor 发出的事务带时间戳或周期号。跨时钟域 scoreboard 按事务配对，只检查"最终到达 + 延迟窗口"，不逐拍对齐。

**原因**：clocking block 加 input skew 只解决单个 clocking block 内部的竞争；多个时钟同时或重叠时，先处理哪个是任意的，仍是竞争来源。逐拍对齐的跨域检查在时钟比例或相位变化时大量误报。

**怎么用**：频率或相位可配的 TB，至少跑一组"两时钟沿完全重合"的配置来暴露同时间步的排序依赖。时钟和复位本身也做成独立 agent，方便随机化时钟比例。
