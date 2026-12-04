---
name: sample-low-frequency-skip-initial-reset
description: 采样取功能相关的最低频事件，复位覆盖排除上电初始复位
category: coverage
tags: [sampling, reset, covergroup, review]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：选功能相关的、频率最低的采样事件，不要每个时钟采一次。"在某状态下复位"的覆盖要排除上电初始复位。时钟关系（快慢比）这类配置量，只在跨域事务真正发生时采样。

**原因**：每拍采样会把空闲周期的值也统计进去，看似全覆盖，功能其实从未在这些条件下运行。初始复位时 DUT 不处于任何有意义的状态，却几乎每个测试都命中"复位"bin。

**怎么用**：每个 covergroup 写清"采什么、何时采、什么条件下采"三项，评审表就按这三列。复位覆盖用"第 N≥2 次复位"或"复位前 DUT 忙"作条件。

**相关**：coverage-model-review-twice
