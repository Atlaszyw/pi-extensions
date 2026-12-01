---
name: composing-scenarios
description: Use when verification scenarios, profiles and campaigns must be composed from an existing sequence library and response-service policies — timing and ordering scripts for interleave, race, quiesce and error-recovery, lifecycle and pairing roles, regression tiers — and every vPlan row mapped to a scenario:profile; typically dispatched as stage 5 of planning-stimulus-architecture.
---

# 场景组合（阶段 5：L3 / L4 / L5）

L3 **独占的变化轴是"时间组合"**：什么时候让谁以什么策略做什么。L3 场景 = 内核（共享的步骤骨架）+ 若干 profile（绑定和策略）+ 契约。

**必读**：`reference/composition-operators.md`、`reference/timing-scripts.md`、`reference/l4-campaign-rules.md`。

## 运行时前提

base vseq 已经启动了所有引擎、响应服务和对端模型，并在每个场景开始前把策略复位为默认值。**场景从不运行 slave L1，也不重复"把所有响应方都跑起来"这一步**。

## profile 的形状（照此写）

```
1..k   POLICY <服务|对端>  preset=<预设> 或 knob=值      ← 响应侧剧本（控制类模块的主体）
k+1..  SEQ / PAR / REPEAT / CHOOSE  <master L1 | L2>     ← 发起侧流量
       ALIGN <master L1 | L2>  Anchor=<probe 事件>  Offset={0,±1,±2}   ← 只用于 S-RACE
最后   SEQ wait_quiesce | wait_state  timeout=…           ← 同步点；S-ERR 之后接恢复流量
```

## 流程

1. 按特性组（Group）阅读 stim_plan，把行聚成场景族。**同一族共用一个内核，各行通过不同的 profile 区分**，不要一行一个场景。
2. 为每个 profile 写 stim_compose（只引用库中已有的单元；缺少单元时写入 `stim/requests.md`，不要自己补）。
3. 为每个 L3 写 stim_scenarios，五个契约字段、Pre/Post、Claims 全部填写。
4. 按 l4-campaign-rules.md 确定 L4 角色，再回填 stim_plan 的 Scenario、Profile、Campaign_Role，并置 Status=mapped。
5. 划分回归档位和权重。
6. 运行 `lint --stage=5`，然后写 `stage5_compose_report.md`。报告内容包括场景族划分、每个剧本怎样构造出目标行为、L4 角色的选择、档位依据，以及 stats 的原样输出。

## 关键判定（基线测试中出现过的错误）

| 目标 | 正确做法 | 错误做法 |
|---|---|---|
| 响应侧时延、背压、超时 | `POLICY <服务> preset=…` | 在每个场景里用 PAR 跑一遍各个 slave L1 |
| S-RACE（同拍或相邻拍） | ALIGN 加 probe 锚点，Offset 取 {0,±1,±2} | 只调大时延，指望碰上 |
| S-QUIESCE（空闲上报、伪空闲） | 对端策略制造"同时空闲、逐个空闲、空闲被新请求打断、idle 抖动"，最后 `wait_quiesce`；L4_Role=quiesce | 只跑一段流量 |
| S-LIFE（中途复位） | 选一个能走遍各个状态的流量 profile，设 reset_safe=1、L4_Role=lifecycle；复位由 L4 注入器施加 | 在场景里 SEQ 一个复位 seq；或者手工拼一个 L4 场景 |
| S-ERR | 注入 → 等待检测 → 恢复流量 → 同步点 | 注入后直接结束 |
| L4 行 | Layer=L4 只是注册表数据，没有组合步骤 | 给 L4 写组合步骤 |

## 红线

- 不为了消除 `l2-single-use`、`preset-unused` 或 `unused-seq` 而造场景、加引用。
- 每个场景的 Intent 都要能指回 stim_plan 中的目标行；没有目标行的场景不应该存在。
