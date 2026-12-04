---
name: milestones-and-feature-pioneering
description: 按里程碑推进，每个里程碑有退出标准；新特性先由一人开荒
category: process
tags: [milestone, integration, feature-pioneering, bring-up]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ; 通用经验（里程碑划分与退出标准）
---

**规则**：按以下顺序推进：TB bring-up（单事务端到端打通、自检能失败、植入一个 bug 能被抓到）→ 特性逐个开荒 → 功能完整（vPlan 每一项都有激励加检查）→ 覆盖收敛（审计覆盖的真实性）→ sign-off。每个里程碑写明退出标准，没达标不进入下一阶段。

**原因**：Pentium 4 在全芯片集成中用"feature pioneering"：某个特性第一次进入全芯片模型时，由一名 validator 负责跑该特性的测试、排错、与设计者推动快速修复（绕过正常的代码提交流程，用实验模型），直到稳定了才开放给其他人。作者说这明显加快了集成，也让团队更快练出全芯片调试能力。

**怎么用**：新特性首次集成时指定开荒负责人，稳定前不开放给其他人跑回归；各里程碑的退出标准写进验证计划首页。

**相关**：tapeout-readiness-criteria-in-writing, estimate-by-demonstrable-deliverables
