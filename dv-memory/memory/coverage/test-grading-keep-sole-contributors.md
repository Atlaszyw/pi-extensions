---
name: test-grading-keep-sole-contributors
description: test grading 只用来缩短冒烟回归，唯一贡献者不能删
category: coverage
tags: [test-grading, regression, ranking, seeds]
source: https://paddy3118.blogspot.com/2008/10/on-regression-test-optimization-its-my.html ; https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ; 通用经验
---

**规则**：用贪心 ranking（按"每 CPU 秒新增 bin 数"）挑每日冒烟和快速回归集，并标出某覆盖点唯一依赖的测试（sole contributor），这些不能删。夜间和周末回归继续用新 seed 跑全量随机。

**原因**：ranking 只对当前覆盖模型最优。覆盖模型漏掉的行为，正是靠"多余"的 seed 偶然打到的。只跑 ranked 集合会让回归过拟合覆盖模型，bug 率曲线虚假下降。只被一个测试覆盖的点很脆弱，代码一改可能丢失。

**怎么用**：ranked 集合作 CI 门禁；全量随机用于找 bug；sign-off 前额外跑 soak。

**相关**：signoff-multi-evidence-checklist
