---
name: vplan-what-why-three-questions
description: vPlan 写 WHAT/WHY 按 DUT 功能组织，用正确/精确/完整三问评审
category: process
tags: [vplan, review, planning, scenarios]
source: https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf
---

**规则**：验证计划按 DUT 功能（而非 TB 组件）组织，场景分四类：孤立特性、混合特性、合法异常、非法场景。计划写要验证什么、在什么上下文、何时何处采样；不写成测试列表、TB 组件清单或具体 bin 值。

**原因**：Verilab 总结的常见失败模式有三种：过早写太多细节（每次变更都要大改计划）、规划太少、过于关注 TB 组件（完成度无法估计）。临时性的随想式规划让运气起更大作用，带来 TB 返工、漏场景、bug 发现太晚。

**怎么用**：评审 vPlan 时逐条问三个问题。正确性：DUT 实现了这个选项吗？行为完全规定了吗？是有效用例吗？精确性：具体验证的是什么（值域、事件时序、吞吐、访问权限、资源争用）？完整性：影响的变量有哪些、对 DUT 有何影响；每个场景期望什么、不期望什么；特性交叉时有哪些结果。

**相关**：spec-review-five-questions, coverage-model-review-twice
