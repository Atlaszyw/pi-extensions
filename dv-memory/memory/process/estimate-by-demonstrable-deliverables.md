---
name: estimate-by-demonstrable-deliverables
description: 用可演示的交付物估算和汇报进度，不报"agent 完成 80%"
category: process
tags: [estimation, schedule, deliverable, definition-of-done]
source: https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf
---

**规则**：把工作切成可演示的交付物，每个交付物含三样东西：Definition of Done（一个动作而不是一个状态，如"单个包穿过 DUT"、"所有寄存器复位值测试通过"、"某特性 100% 覆盖"）；完成它需要的全部工作（TB 基础设施、激励、检查、覆盖）；工时估计。不汇报"agent 编码完成 80%""测试写了 75%"。

**原因**：按 TB 块估算是在总工作量还不清楚时估完成度，需求一变，"完成"的东西会变回未完成，没人知道变了多少。Verilab 的例子："加密一次 AES 传输"这个交付物估 52 天，其中新增加密方法 21 天、解密方法 18 天（都含学习、架构、编码），其余是 sequence item、key 编程序列、配置对象、测试和覆盖。

**怎么用**：交付物按"线性推进"排序（大小均匀，先排能尽早端到端跑通的）。估完后与相关方核对：进度能否满足大团队的需求，设计方能否按时提供验证需要的输入，是否需要调整顺序避免空等。

**相关**：milestones-and-feature-pioneering
