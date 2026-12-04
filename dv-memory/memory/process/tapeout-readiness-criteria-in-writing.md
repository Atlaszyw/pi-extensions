---
name: tapeout-readiness-criteria-in-writing
description: 项目早期书面约定 tape-out readiness 标准，临近流片不改标准
category: process
tags: [signoff, tapeout, criteria, risk]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ; https://semiengineering.com/when-is-verification-done-3
---

**规则**：项目早期就与设计和管理层书面约定 sign-off 标准，例如：vPlan 全部完成、覆盖目标及豁免规则、bug 率趋势、没有未关闭的高优先级 bug、回归通过率、checker 质量证据（如注入故障的检出情况）。标准写在验证计划首页，临近流片时只对照标准，不临时改标准。

**原因**：Pentium 4 团队在流片前一年多就制定并评审了完整的 tapeout-readiness 清单，作者明确说这类标准不应拖到流片迫近时才定；他们用 {运行周期，新增覆盖，发现 bug} 三元组作为 RTL 健康度和流片准备度的一阶指标。Siemens 的 Hand 把验证看作风险管理：永远不会"做完"，问题变成是否到了自己能接受的风险水平。

**怎么用**：清单每项回答 YES/NO 并附证据，评审只讨论非 YES 的项；具体条目参见 sign-off 清单。

**相关**：signoff-multi-evidence-checklist, signoff-bug-curve-and-coverage-not-done-definition, zoom-out-must-have-before-tapeout
