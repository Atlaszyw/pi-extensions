---
name: coverage-hole-triage-order
description: 长期打不到的洞先查可达、过约束、采样，最后才加 bias
category: coverage
tags: [coverage-closure, hole-analysis, over-constraint, triage]
source: https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ; https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; 通用经验
---

**规则**：长期打不到的覆盖洞按顺序排查：(1) formal/UNR 判断是否可达；(2) 约束是否把它排除或压到极低：过约束（含 soft 收窄），或 `ctrl -> data==0` 这种一边窄一边宽的蕴含让 ctrl=1 几乎不出现（见 solution-space-is-not-distribution）；(3) 采样和 iff 条件是否写错；(4) 以上都排除，才是概率太低，加 bias 或写定向场景。

**原因**：不少"难打"的洞其实是约束或采样的 bug，直接写定向测试去"打"它会把这个 bug 永远掩盖。提高激励分布的多样性，往往顺带暴露过约束或欠约束。

**怎么用**：对相关 rand 字段离线随机 10k 次，画直方图，几分钟就能判断第 (2) 步。

**相关**：solution-space-is-not-distribution, soft-constraint-needs-disable-soft, directed-random-for-rare-corners
