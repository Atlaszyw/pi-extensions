---
name: solution-space-is-not-distribution
description: 窄蕴含 ctrl->data==0 让小概率分支近乎不出现，要用 dist
category: stimulus
tags: [constraint, distribution, dist, solve-before]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-constraints-appreciating-what-you-forgot-in-school-to-get-better-results.pdf
---

**规则**：凡是 `ctrl -> data == 0` 这种一边窄、一边宽的蕴含，给控制变量加 `ctrl dist {...}` 或 `solve ctrl before data`，并实测分布。

**原因**：solver 在整个解空间上取解。`rand bit ctrl; rand bit[31:0] data; ctrl -> data==0` 约有 2^32+1 个解，ctrl=1 只占 1 个，实际上几乎永远不出现。`solve before` 只改概率不改解空间，还会连带改变其他变量的分布（论文中 X<Y 例，Y==3 的概率从 50% 变成 61%）。

**怎么用**：
```systemverilog
constraint c0 { ctrl -> data == 0; ctrl dist {1:=10, 0:=90}; }
```
新写的约束先 randomize 几千次，按字段打直方图确认分布再进回归。需要有限次数内精确比例时，用 randc 下标驱动，例如 `randc int scale; (scale < 50) -> toss == HEADS`。
