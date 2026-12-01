---
name: designing-transaction-layer
description: Use when existing UVM sequence items (generated or hand-written, with channel, payload and delay fields) must be inventoried and extended — field grouping, legal and default-distribution constraints, injection fields, driver/monitor requirements — and one atomic sequence designed per transaction type and role; typically dispatched as stage 2 of planning-stimulus-architecture.
---

# 事务层设计（阶段 2：L0 item + L1 原子 seq）

已有 agent 只提供骨架和 item。**item 的归组、约束和补充字段，以及原子 seq，全部由你来设计**。原 item 不改，扩展内容放进 `<item>_ext extends <item>`，通过 factory override 生效。

**必读**：`reference/item-design.md`、`reference/atomic-seq-design.md`、`reference/inject-fields.md`。

## 流程（按 agent 逐个处理）

1. **确定需求**：用 `query stim_plan` 找出本 agent 上的所有行。根据 Entry（含 `@agent` 限定）、Structure 和 Ops 确定需要哪些事务类型、哪些角色（master/slave）、哪些错误形态。
2. **盘点**：运行 `scan-agent`，再读 item 源码核对一遍。每个已有字段写一行 `Origin=agent`，`Rand` **与源码完全一致**。
3. **归组**：按语义把每个字段归入 PROTO/TIMING/CTRL/RSP/INJECT/OBS 之一（见 item-design.md）。
4. **补足**：已有字段覆盖不到的组，用 `Origin=ext` 补充，包括 `txn_id`、slave 侧 RSP、INJECT 和 OBS。
5. **约束设计**：合法范围优先从 RTL 推导，依次参考端口位宽、参数、编码、地址映射；推不出来时参考 vPlan；仍然推不出来就标 `Source=inferred`。约束分两层：`c_<f>_legal` 为硬约束，`c_<f>_dist` 为 soft 约束。
6. **Driver_Req**：读 driver/monitor 源码，确认字段的运行语义是否已经实现。已实现的写 `existing`；未实现的写明需求和扩展方式（callback，或 driver 子类加 factory override）。
7. **原子 seq**：每种事务类型 × 每种角色设计一个 L1，knob 只能是 item 字段名或 `n_items`。
8. 写入（`add stim_items` / `add stim_seqlib --set=Layer=L1`）→ 运行 `lint --stage=2` → 写 `stage2_transaction_report.md`。报告内容包括字段来源、约束取舍、注入设计、driver/monitor 需求清单，以及 stats 的原样输出。

## 关键判定（基线测试中出现过的错误）

| 情形 | 正确做法 | 错误做法 |
|---|---|---|
| 源码中的字段不是 rand（例如监测得到的状态码） | `Rand=n`；需要随机的值放到扩展子类的新字段里 | 标成 `Rand=y`。扩展子类无法让父类字段变成 rand |
| slave 侧 item 中，请求部分是从 DUT 采样得到的（地址、op 等） | `Rand=n`，并在 Notes 中注明 captured | 设成 rand，再加"等于观测值"的约束 |
| 协议规定最小时延 ≥1（例如读数据最早下一拍返回） | TIMING 字段表示"在协议最小值之上的额外拍数"，范围从 0 开始；最小值写在 Driver_Req 中 | 为了躲避 `s2/timing-no-zero` 把字段改归 RSP |
| 数据**内容**非法（描述符里放非法 opcode），但传输协议本身合法 | 该字段的合法范围覆盖整个编码空间，默认 dist 偏向合法 opcode，由 profile 用 `with` 收窄到非法 opcode | 新建一个 INJECT 值，并在合法约束里写"除非 BAD_x" |
| 真正的协议违例（校验位错、valid 期间撤销数据、超时不响应） | INJECT 字段 + `Paired_Legal` | 直接放宽合法约束 |
| RTL 没有 tag，但对端或响应侧需要关联请求和响应 | 增加 `txn_id`（CTRL，`Rand=n`），由引擎或服务分配，用于 TB 内部关联 | 省略 |
| 合法约束里引用了 INJECT 字段 | 不允许。违例通过 `Paired_Legal` 加 `constraint_mode(0)` 实现 | — |

## 红线

- 不改原 item 和原 driver，只扩展。
- 不为了让 lint 安静而改变字段的归组或 Rand。WARN 只能书面说明。
