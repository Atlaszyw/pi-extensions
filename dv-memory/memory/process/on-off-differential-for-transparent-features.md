---
name: on-off-differential-for-transparent-features
description: 对"应当功能透明"的特性做开/关差分，持续监控节能效果
category: process
tags: [clock-gating, low-power, differential, pentium4]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：时钟门控、省电模式、性能优化、旁路/缓存这类按规定不应改变功能的特性，用同一批测试分别打开和关闭该特性，逐周期（或逐事务）比对结果；同时持续监控节能指标，防止后续修改把效果悄悄侵蚀。

**原因**：Pentium 4 有约 350 个时钟门控条件，团队做了 temporal divergence testing：同一组测试在门控开、关两种情况下各跑一遍，逐周期比对；还给每个条件写了 checker，报告该条件是否发生、该断电时是否断了。结果初版硅上时钟门控完全正常，系统级省电约 20W。各模型间时钟活动的任何上升都要追查，防止被 bug fix 或时序 fix 侵蚀。

**怎么用**：识别 DUT 中所有"性能/功耗可变、功能不变"的开关，把"开/关比对"写进 vPlan；功耗相关的 checker 和覆盖要按"发生了吗/该发生吗"成对写。

**相关**：clock-gating-use-icg-cell-not-handwritten-latch-and
