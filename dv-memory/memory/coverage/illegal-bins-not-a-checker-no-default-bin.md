---
name: illegal-bins-not-a-checker-no-default-bin
description: illegal_bins 不是 checker，default bin 不计覆盖也别拿去 cross
category: coverage
tags: [illegal_bins, default, ignore_bins, covergroup]
source: https://dvcon-proceedings.org/wp-content/uploads/a-practical-look-systemverilog-coverage-tips-tricks-and-gotchas.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：要排除的值用 `ignore_bins`；非法值的检查写进断言或 scoreboard。不要写 `bins x[] = default`，也不要用 `default` 分组后再 cross；按区间分组用 `$` 或 `wildcard`。

**原因**：illegal_bins 带检查语义，但关掉覆盖收集检查就消失，还会让被动覆盖组件报 error。`default` bin 不计入覆盖率，用 default 定义的 coverpoint 再 cross，cross 覆盖率恒为 0。`bins others[] = default` 配宽变量，部分工具会因 bin 数量超限直接 fatal。

**怎么用**：review 时 grep `illegal_bins` 和 `default`；保留的 illegal_bins 只用于调试激励假设，并提供开关可关。
