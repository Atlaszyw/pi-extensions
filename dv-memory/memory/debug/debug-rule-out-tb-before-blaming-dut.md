---
name: debug-rule-out-tb-before-blaming-dut
description: 判 DUT bug 前先排除 monitor 相位、参考模型、比较逻辑三个嫌疑
category: debug
tags: [debug, triage, monitor, scoreboard, reference-model]
source: https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html
---

**规则**：认定是 RTL bug 之前，依次确认：(1) monitor 采样的协议相位对不对；(2) 参考模型是不是第一次遇到这种事务类型或组合；(3) scoreboard 比较的字段、字节序、边界处理对不对。三项都排除，才把问题指向 DUT。

**原因**：monitor 早采一拍，行为正确的总线也会被报成错误数据；参考模型从没被这种事务练过（例如长度 256、贴近 4KB 边界的 burst），会把模型缺陷报成 DUT bug。把 TB bug 当 DUT bug 提给设计，既浪费设计时间也损失可信度。

**怎么用**：把 monitor 记录的事务和该时刻波形上的原始 pin 值对一遍；查日志或覆盖率，看这种事务以前有没有被比较通过过，第一次出现就先怀疑参考模型。

**相关**：spec-ambiguity-escalate-never-bend-model
