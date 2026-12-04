---
name: coverage-from-observed-not-intent
description: 功能覆盖从 monitor/scoreboard 的观察采样，不从 driver 意图采样
category: coverage
tags: [functional-coverage, monitor, scoreboard, hit-analysis]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
---

**规则**：功能覆盖从 monitor 和 scoreboard 的观察结果采样，不从 sequence 或 driver 的意图采样（错误注入除外，可补充 driver 侧 stimulus coverage）。scoreboard 合法丢弃或过滤的情况也要有覆盖点。

**原因**：意图被丢弃、DUT 合法丢包、事务中途被复位打断时，bin 照样 +1，但这次操作并没有被完整验证。checker 通常处理了这些情况（否则会频繁误报），覆盖代码却往往没处理。

**怎么用**：自问：从覆盖报告能否看出每个重要检查实际执行了几次、在什么条件下执行？也可用 UCIS 做交叉校验：某协议断言的 pass 次数应不小于对应事务 covergroup 的计数，否则其中一方有错。

**相关**：checks-coverage-in-passive-components, coverage-lies-audit-the-hits, scoreboard-inputs-from-monitors-only
