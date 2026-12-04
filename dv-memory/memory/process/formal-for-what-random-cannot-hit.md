---
name: formal-for-what-random-cannot-hit
description: 估计随机命中概率，极低的区域（浮点、译码）交给 formal
category: process
tags: [formal, method-selection, random, pentium4]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：算术数据通路、译码逻辑、历史上有 bug 逃逸的区域，优先用 formal 或等价检查；随机仿真只用于能以合理概率命中的状态空间。

**原因**：Pentium 4 用 formal 在浮点执行单元和指令译码上找到 100 多个逻辑 bug，约 20 个是"高质量"bug，作者认为其他预硅验证手段都找不到。例如 FMUL 的 bug：舍入模式为 round up 时，某些源操作数组合下 sticky bit 设置不对，纯随机操作数命中这个条件的概率约为 1/(5×10^20)。团队选这些区域，正是因为它们过去有 bug 逃逸到量产硅上。

**怎么用**：给每个特性估一下"随机命中概率"，极低的（特定操作数组合、深状态序列）改用 formal 或定向测试；可证明的属性库要能一键回归，供衍生项目复用。

**相关**：formal-suits-control-shallow-state, directed-random-for-rare-corners
