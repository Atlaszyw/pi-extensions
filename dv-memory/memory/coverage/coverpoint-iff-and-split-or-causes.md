---
name: coverpoint-iff-and-split-or-causes
description: 条件字段的 coverpoint 要带 iff；A 或 B 导致 C 要拆开覆盖
category: coverage
tags: [coverpoint, iff, cross, covergroup]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：只在特定事务类型下有效的字段（扩展头、错误码等），coverpoint 必须带 `iff (valid_condition)`。条件或事件由多个原因合成（`A||B -> C`）时，A 和 B 各自要有覆盖点。

**原因**：不加过滤，无效字段的随机垃圾值也会填满 bin。合成条件会掩盖未走过的路径："A must cause B or C"至少需要"A→B"和"A→C"两个 cover 才完整。

**怎么用**：
```systemverilog
cp_ext_len : coverpoint tr.ext_len iff (tr.has_ext);
```
评审 covergroup 时对每个 coverpoint 问：这个值在什么条件下才有意义？
