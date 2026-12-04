---
name: tb-must-not-trust-dut-signals
description: TB 不拿 DUT 的时钟或 full/empty 标志驱动，除非已有独立检查
category: process
tags: [tb, mindset, fifo, clock]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf
---

**规则**：除非同一信号已有独立检查，TB 不要拿 DUT 的内部时钟、full/empty 等状态标志来驱动激励或流控。

**原因**：盲目信任 DUT 输出是"盲人领盲人"，这些信号自身的 bug 会被漏掉。TB 用 DUT 的时钟，会掩盖 DUT 的时钟 bug；这样做的诱因是失败测试更少、环境更快跑通。唯一例外是时钟按 TB 无法预测的随机模式变化（如出于安全目的）。

**怎么用**：TB 自己生成时钟。用 full/empty 做流控之前，先加独立检查：用 monitor 统计读写事务数来比对标志，或加白盒断言比对 RTL 读写指针与标志，再让用到这些标志的测试跑起来。

**相关**：vc-least-tolerant-not-most-robust, fifo-counter-boundaries-same-cycle-wrap-threshold
