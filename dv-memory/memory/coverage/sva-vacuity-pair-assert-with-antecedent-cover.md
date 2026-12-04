---
name: sva-vacuity-pair-assert-with-antecedent-cover
description: assert 要配前件 cover 防空成功，cover 里不能写蕴含
category: coverage
tags: [sva, vacuity, cover-property, assertion]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf ; https://dvcon-proceedings.org/wp-content/uploads/a-practical-look-systemverilog-coverage-tips-tricks-and-gotchas.pdf
---

**规则**：(1) 给每条 `A |-> B` 的断言配一个 `cover property (A)`（或 `A ##0 B`），sign-off 前查工具的 vacuity/attempt 统计，前件从未成立的断言视为没检查；(2) 要覆盖"A 之后 B 发生"，写 `cover property (A ##1 B)`，不要把断言用的 property（`A |=> B`）直接拿来 cover。

**原因**：蕴含在前件不成立时是空成功（vacuous success）。断言 0 失败最常见的原因是前件从没触发：激励没到、信号名或极性写错、disable iff 一直为真。cover 里写蕴含则相反：语言不要求工具在 cover 统计中剔除空成功，这种 cover 每拍都可能"命中"，报告显示全覆盖。

**怎么用**：断言宏里自动生成配对的 cover；回归报告单独列出"attempt>0 但 non-vacuous pass==0"的断言。lint 规则：cover 里出现 `|->`、`|=>` 报错。cover 一般用 `cover property`，避免 `cover sequence`（它报告每个 attempt 的每次匹配，开销大）。
