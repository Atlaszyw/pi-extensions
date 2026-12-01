---
name: designing-sequence-library
description: Use when raw stimulus actions from many vPlan rows must be folded into a small reusable sequence library — deciding which actions an atomic sequence covers directly, which need a parameterized operation sequence with a state contract, and how to avoid one-sequence-per-scenario duplication; typically dispatched as stage 4 of planning-stimulus-architecture.
---

# seq 库设计（阶段 4：L2 操作 seq）

L2 **独占的变化轴是"功能语义"**，即一个对 DUT 有意义的操作，例如"配置并启动"、"发一串背靠背命令"、"等到静止"。L2 带有状态契约，L4 可以根据契约调度它。

**必读**：`reference/hierarchy-and-contract.md`、`reference/reuse-rules.md`。

## 流程

1. 读取 stim_plan 中所有行的 Ops，以及 stim_items、stim_infra、seqlib 中的 L1 和 ENG 行。
2. **归并动作**：把同义的短语合并成一个最小动作词汇，例如"issue_cmd"、"发命令"、"back_to_back_cmd"都是同一个动作，只是 knob 不同。
3. 按下表决定每个动作由谁承接，然后写 stim_ops_map（每个 Feature_ID × Op 一行）：

| 动作类型 | 承接方 |
|---|---|
| 单笔或多笔同类发起，只是字段或节奏不同 | **master L1**，直接映射，Bindings 写典型 knob |
| 响应侧行为（"保持 busy"、"不回 done"、"背压"） | 对应的 **slave L1**，Bindings 写服务的策略 knob；在报告中写明它由 `POLICY <服务>` 实现。L2 不调用 slave L1 |
| 有语义、有前后状态的操作（配置、启动、等待某状态、等待静止、排空） | **L2**，必须带契约 |
| 跨 agent 的固定协作（先配置再发起） | L2，`Calls` 中列出用到的 master L1 和 L2 |
| 复位、掉电 | 不在这一层，由 L4 的生命周期注入器负责（阶段 3 和阶段 5） |

4. 每个 L2 填写 Knobs、Calls、Pre/Post、Contract（五个布尔字段）、Claims、Reuse_Scope 和 Intent。
5. 运行 `lint --stage=4`，然后写 `stage4_seqlib_report.md`。报告内容包括每次合并或拆分的理由、动作到 seq 的映射表、stats 的原样输出。

## 控制类模块常备的 L2

| L2 | Knobs | 契约要点 |
|---|---|---|
| `wait_state` | state、timeout | 通过 probe 等待 FSM 进入某个状态；用于 C-TRIG 和同步点 |
| `wait_quiesce` | timeout、settle_cycles | 等待所有在途清空、DUT 报告空闲；Post=空闲状态 |
| `drain` | timeout | 停止发起，并等待在途清空 |
| `cfg_*` | 配置字段 | changes_config=1 |

只建 Ops 真正需要的 L2，上表只是提示，不是清单。

## 红线

- 不为提高复用率而拆出或合并 L2，也不为消除 `l2-single-use` 而在阶段 5 造场景。单次使用的 L2 如果语义上应该独立存在，书面说明即可。
- L2 不调用 slave L1，不启动引擎或服务，不施加复位。
