---
name: soc-level-not-stitch-and-ship
description: SoC 级不是拼起来跑通就交付：集成时序、tie-off、端到端用例
category: process
tags: [soc, integration, tie-off, power-sequence]
source: https://www.eejournal.com/archives/articles/20130815-breker ; https://developer.arm.com/community/arm-community-blogs/b/soc-design-and-simulation-blog/posts/finding-design-errors-before-its-too-late
---

**规则**：SoC 级至少覆盖：连接与地址映射、中断/sideband/tie-off、IP 集成手册规定的时序（上下电、复位顺序）、端到端用例链、并发路径与一致性、上下电/安全域切换、性能瓶颈。

**原因**：Breker 指出，只做连接检查加一个基础测试的"stitch and ship"只覆盖冰山一角：各 IP 都正确仍可能连错，例如一个 big-endian IP 和一个 little-endian IP 用总线连接，数据被反转。Arm 的真实案例：集成者把 GIC-400 的 AxUSER 拉低，结果所有访问都像来自 core 0，GIC 实际只对一个核可用；Cortex-A73 需要先断言 nCPUPORESET 再加 clamp，顺序反了每次核下电都可能挂死。

**怎么用**：每个 tie-off 和悬空端口都要有书面理由；把 IP 集成手册里的硬性要求逐条转成 SoC 检查项。

**相关**：reviews-are-independent-bug-source, low-power-upf-default-off-initial-blocks-retention
