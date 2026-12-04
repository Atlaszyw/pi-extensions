---
name: key-values-get-own-bins
description: 0、1、max、回绕点等关键值单独成 bin，别被大区间吞掉
category: coverage
tags: [bins, coverpoint, corner-case]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf
---

**规则**：0、1、最大值、最大值-1、回绕点、2 的幂边界各自单独成 bin，中间值再按区间分组。

**原因**：Verilab 的真实案例：图形加速器的圆弧长度和半径为 0 的情况被一个大区间吸收，回归覆盖率一直很高；拆出单独 bin 后激励被迫放开，随即发现好几个 DUT bug。bin 划分是防止激励范围没写全的最后一道防线。

**怎么用**：
```systemverilog
coverpoint len { bins zero={0}; bins one={1}; bins mid[4]={[2:MAX-2]};
                 bins max_m1={MAX-1}; bins max={MAX}; }
```
