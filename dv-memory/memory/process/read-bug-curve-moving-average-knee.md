---
name: read-bug-curve-moving-average-knee
description: 周 bug 率看 4 周滑动平均，累计曲线找约 75% 处的拐点
category: process
tags: [bug-curve, metrics, moving-average, coverage-closure]
source: https://www.slideshare.net/slideshow/arm-validation-metrics/4775602 ; 通用经验（按单元对照复杂度）
---

**规则**：bug 率用 4 周滑动平均来看；累计 bug 曲线通常大致线性，在约 75% 处出现一个明显拐点后趋平。按单元拆分 bug 数，并对照各单元的复杂度：复杂单元 bug 很少是该去审计的信号，不是好消息。

**原因**：Arm 的验证指标演讲（备注）提到：原始周计数更零散，用 4 周滑动平均；总 bug 曲线"相当线性，约 75% 处有一个明显拐点"。覆盖率很快能到 90% 出头，大部分时间花在最后 5% 的点上，期间会因为新增原先没计划的覆盖而出现回落。

**怎么用**：周报同时给出测试计划完成度和 bug 曲线，分单元列出；单元 bug 数与复杂度不匹配时，回头查它的 vPlan 和 checker。

**相关**：bug-density-predict-total-and-compare, signoff-multi-evidence-checklist, red-flag-bug-rate-drops-to-zero
