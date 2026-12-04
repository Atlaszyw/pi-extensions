---
name: coverage-model-review-twice
description: 覆盖模型评审两次：计划阶段一次，实现成熟后一次
category: process
tags: [coverage-model, review, covergroup, has_coverage]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：计划阶段评审每个 covergroup 的"采什么、何时采、什么条件下采"三列表；实现成熟后（别拖到项目末尾）对照计划评审代码。重点查：计划项是否都已实现、未实现的是否在代码里注明；关键值是否单独成 bin；采样时机是否在 DUT 使用该值时；cross 是否可达；复用的 VIP 覆盖是否已针对本项目调整；`has_coverage` 开关是否真的不构造 covergroup，而不只是不采样。

**原因**：覆盖代码出错不会让任何测试失败，是验证环境里最不易自检的部分。时序和条件方面的覆盖到实现阶段才补就很难评审。复用 VIP 的覆盖常含大量与本项目无关的数据（如 router 并不关心 payload），夸大进度并淹没真正的洞。

**怎么用**：把这份清单作为覆盖代码 code review 的固定模板；"覆盖模型保持精简"本身就是评审标准。

**相关**：sample-low-frequency-skip-initial-reset, key-values-get-own-bins
