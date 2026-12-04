---
name: vip-not-oracle-write-vplan-first
description: 先按本项目写 vPlan 再核对 VIP 能力，不支持的场景列为风险
category: process
tags: [vip, vplan, evaluation, risk]
source: https://anysilicon.com/choosing-right-vip/
---

**规则**：选用 VIP 前，先按本项目的用例写 vPlan，再逐条核对 VIP 是否支持（模式/配置、错误注入、checker、覆盖、完成度指标）。VIP 不支持的场景列为显式风险，不能标成"N/A"。

**原因**：AnySilicon 文章里的案例：一个流片过多次的自研 IP 用在新 SoC 的新应用里，团队到 SoC 级写用例时才发现第三方 VIP 的局限；进度不允许补 VIP 功能，就直接流片，结果应用在硅上跑不通，根因是 IP 自身的 bug，只能 respin。另一案例里，VIP 的局限到 SoC 验证后期才暴露，产品延误到那家（类似创业公司的）公司只能出售资产。

**怎么用**：评估 VIP 时搭一个 VIP master↔slave 的"短路"环境跑真实场景，检查配置难度、错误注入 API、debug 可观测性，以及它报出的覆盖/指标能否用来判断完成度。

**相关**：vip-and-dut-independent-spec-reading, reused-ip-new-config-is-new-ip
