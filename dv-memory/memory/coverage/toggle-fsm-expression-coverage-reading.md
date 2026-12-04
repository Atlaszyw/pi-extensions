---
name: toggle-fsm-expression-coverage-reading
description: toggle 只验连通性，FSM 看转移且确认识别，expression 先查互斥
category: coverage
tags: [toggle-coverage, fsm-coverage, expression-coverage, soc]
source: https://www.eenewseurope.com/download_whitepaper/23840 ; 通用经验
---

**规则**：toggle 100% 只说明每一位 0→1、1→0 翻转过，适合检查连线和端口连通性（尤其 SoC 集成层），不说明任何功能。FSM 覆盖看转移覆盖，并确认工具真的识别出了状态机（编码不规范时识别不到，FSM 覆盖就是空的）。expression/condition 里未覆盖的组合，先判断是否被上游逻辑互斥约束住。

**原因**：IP 在 block 级 toggle 做到 100%，放到 SoC 后因 tie-off 和测试未移植，大片变为不可达；scan、BIST、debug 逻辑通常不在功能验证范围内。所以 toggle 不能单独作为成熟度指标。

**怎么用**：SoC 层用 toggle 查端口连接；block 层用 FSM 转移覆盖和 condition 覆盖找控制路径的洞；不可达组合走 UNR 证明后再 exclude。

**相关**：exclusion-only-proven-unreachable
