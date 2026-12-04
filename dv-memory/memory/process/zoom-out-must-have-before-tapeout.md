---
name: zoom-out-must-have-before-tapeout
description: 每个里程碑拉远镜头，更新流片前必须/可后做/不做清单
category: process
tags: [prioritization, milestone, planning, tapeout]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf
---

**规则**：除了埋头写代码和 debug，要定期（至少每个里程碑）回答三个问题：哪些特性对发现 bug 最有价值？哪些检查和覆盖必须在流片前完成？哪些可以流片后继续、哪些可以砍掉？

**原因**：验证要处理的范围比设计大；设计必须在流片前完成，验证却可以在流片后继续，所以验证必须主动排优先级。需要跟踪的信息包括系统架构、设计热点、项目进度和客户交付物，这些每周都可能变。

**怎么用**：每个里程碑更新一份"流片前必须 / 流片后可做 / 不做"清单，并与设计负责人对齐。

**相关**：tapeout-readiness-criteria-in-writing
