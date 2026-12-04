---
name: dist-weights-eq-vs-slash
description: dist 里 := 按每个值计、:/ 按整个区间计，别写整数除法
category: stimulus
tags: [dist, constraint, weight]
source: https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ; https://verificationacademy.com/forums/systemverilog/probabilities-number-while-using-dist-operator
---

**规则**：区间整体分享权重时写 `[0:10] :/ 1`；绝不要写 `[0:10] : 1/11`。

**原因**：`1/11` 是整数除法，结果 0，该区间永远选不到。`:=` 给区间内每个值都赋该权重，用在大区间上会让区间总权重远压过单点（区间宽 100、`:=5` 时总权重 500）。

**怎么用**：写完 dist 手算各项总权重；想让单点 corner（0、max）占约 10%，就按 `:=` 与 `:/` 的总权重来配比，再用直方图验证。
