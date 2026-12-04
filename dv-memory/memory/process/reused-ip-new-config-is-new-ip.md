---
name: reused-ip-new-config-is-new-ip
description: 复用 IP 换配置或用例等同新 IP，向供应商要已验证配置清单
category: process
tags: [ip-reuse, configuration, integration, risk]
source: https://semiengineering.com/experts-at-the-table-soc-integration-mistakes
---

**规则**：复用 IP 时，列出本项目用到的配置/参数/用例与原验证范围的差异；落在差异"灰区"里的组合必须补验证。

**原因**：在 SoC 集成圆桌上，Atrenta 的 Murphy 说，可配置 IP 的旋钮多了，用户就可能配出供应商从没想过的组合，要测的东西会爆炸，灰区里会怎样不确定；Synopsys 的 Lefferts 说，如果客户做的事 IP 供应商没做过，客户就承担风险；ARM 的 Aitken 指出，集成者常以为 IP 会这样，IP 实际却那样。

**怎么用**：向 IP 提供方索要验证过的配置清单，与本项目配置逐项比对，差异项进 vPlan。

**相关**：assume-respin-risk-wilson-data, vip-not-oracle-write-vplan-first
