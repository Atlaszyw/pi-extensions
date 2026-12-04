---
name: cross-only-meaningful-ignore-bins-with
description: cross 前先收窄 coverpoint，不可达组合用 ignore_bins with 排除
category: coverage
tags: [cross, ignore_bins, covergroup, weight]
source: https://consulting.amiq.com/2014/09/17/how-to-ignore-cross-coverage-bins-using-expressions-in-systemverilog ; https://dvcon-proceedings.org/wp-content/uploads/unraveling-the-complexities-of-functional-coverage-an-advanced-guide-to-simplify-your-use-model.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：cross 之前先把参与的 coverpoint 收窄成功能分组。不可达组合用 `ignore_bins name = cross_label with (expr)` 排除，不要靠 binsof/intersect 逐条手列。只为 cross 存在的 coverpoint 设 `option.weight = 0`。尽量显式定义 cross bins，不依赖工具自动展开。

**原因**：自动 cross 是乘积式爆炸，大量 0 命中的不可达 bin 会淹没真正的洞。`CrossQueueType` 函数写法返回的是要忽略的组合而不是合法组合，容易写反。各工具对 `with` 和函数写法的支持程度不同。

**怎么用**：
```systemverilog
x_y : cross x_cp, y_cp { ignore_bins x_gt_y = x_y with (x_cp > y_cp); }
```
上线前在小测试里确认每个 cross 的 bin 总数与预期一致。
