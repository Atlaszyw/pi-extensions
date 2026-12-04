---
name: assume-respin-risk-wilson-data
description: 按"这颗芯片会 respin"分配验证资源，别因流过片或回归全绿放松
category: process
tags: [respin, risk, wilson, prioritization]
source: https://semiengineering.com/first-time-silicon-success-plummets/ ; https://blogs.sw.siemens.com/verificationhorizons/2026/09/08/the-2026-functional-verification-study/ ; https://blogs.sw.siemens.com/verificationhorizons/2023/01/09/part-12-the-2022-wilson-research-group-functional-verification-study/
---

**规则**：把逻辑/功能缺陷当作项目头号风险来分配验证资源，判断"这个点要不要验、验多深"时以 respin 的代价为参照；不因为"这个模块流过片""回归一直是绿的"降低标准。

**原因**：Wilson Research Group/Siemens 的数据：2024 年研究中 IC/ASIC 首次流片成功率 14%（Harry Foster 称为有记录以来最低，历史上约 30%），75% 的项目比计划晚（历史上约 2/3）；2026 年研究中 IC/ASIC 首次流片成功率只有 5%（2024 年为 14.4%）。Synopsys 的 Schirrmeister 提到约 50% 的项目要做第二轮 spin，逻辑/功能缺陷仍是 respin 的首要原因（2022 年研究的 respin 原因分类里也是第一位）。

**怎么用**：对复用 IP，只要换了新配置或新应用场景，就重新论证它是否还够格（见 `reused-ip-new-config-is-new-ip`）；给低风险的结论留"如果错了会怎样、能否恢复"一栏，写不出来就不要降级验证。

**相关**：reused-ip-new-config-is-new-ip, signoff-multi-evidence-checklist
