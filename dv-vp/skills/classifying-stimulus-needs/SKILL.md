---
name: classifying-stimulus-needs
description: Use when vPlan rows must be tagged with how their stimulus is produced — entry (initiator, responder, peer model, register, sideband, clock/reset, backdoor), structure (race, interleave, quiesce, lifecycle, error, stress…) and controllability — before any sequence or vseq design; typically dispatched as stage 1 of planning-stimulus-architecture.
---

# 激励需求分类（阶段 1）

对每个 sim/emulation 行给出三轴标签。这三轴决定了下游每一层要设计什么：

```
激励生成方式 = 入口 Entry × 结构 Structure × 可控性 Control
```

**必读**：`reference/three-axis-taxonomy.md`（每个取值的判定信号与反例）、`reference/response-side-rule.md`。

## 流程

1. **先建接口清单**。读 agent 源码，确认有哪些 agent、各自的工作模式（master/slave）；再读 RTL 端口，把端口按接口归组，标出哪些接口的对端是"有状态的模块"（握手 + done/idle 等），这类接口对应 E-PEER。找出 FSM 状态寄存器的层次路径，留给 C-TRIG 使用。
2. **逐行线性分类**，过程中允许横向比较；超过 300 行时按 Group 拆分。
   - `Agents`：只列出**激励需要为本行专门塑形**的 agent。常驻的响应服务如果用默认策略就能满足本行，不要列入。
   - `Entry`：可多值。行内不同 agent 的入口不同时，用 `E-X@agent` 写明归属，例如 `E-INIT@db|E-PEER@eng`。不要为了减少下游要求而删掉真实存在的入口。
   - `Structure`：可多值，按判定信号逐项检查，尤其是 S-RACE、S-QUIESCE、S-LIFE、S-INTERACT 这几项。
   - `Control`：单值，取主导手段。
   - `Driver_Side`：INIT / RESP / MIXED，按响应侧主导规则判定。
   - `Ops`：原始动作短语，用 `;` 分隔，**不做归并**，归并是阶段 4 的工作。
   - `Status`：classified、needs-input（写明缺什么信息）、nosim（与 C-NOSIM 同时设置）。
3. 用 `add stim_plan --as-stage=1` 写入（每条命令直接在 bash 中执行）。
4. 运行 `lint --stage=1`：ERROR 必须清零；对每条 WARN 逐条复核，并在报告中书面说明。
5. 写 `stage1_classification_report.md`，内容包括：接口清单、每个非显然判定的依据、歧义行、征询项，以及 `stats` 的原样输出。

## 关键判定（基线测试中出现过的错误）

| 情形 | 正确分类 | 常见误判 |
|---|---|---|
| "下游空闲时及时上报"、"排空后 idle 拉高"、"伪空闲不得上报" | **S-QUIESCE**（伪空闲再加 S-EVENT），需要 L4 quiesce 角色 | 只标 S-CAUSAL |
| 两个事件"同拍或相邻拍"、"同时到达" | **S-RACE**。锚点是 DUT 内部状态时，Control 取 C-TRIG | 只靠 C-RAND 碰运气 |
| 运行中途复位 | E-CLKRST + S-LIFE | 当成一个普通的 seq |
| 计数器长跑回绕 | S-STRESS（数据计数器可以 C-PRELOAD，**FSM 不可以**） | — |
| 描述符或数据**内容**非法（例如非法 opcode） | S-ERR，入口仍是承载该数据的那个入口（例如 E-RESP） | 当成协议违例 |
| 门铃、命令这类由 host 主动发起的事务 | E-INIT | 因为文本里有"握手"就判成 E-PEER |

## 红线

- 不读 vPlan 以外的验证文档，不猜测：信息不足就用 needs-input。
- 不为了让 lint 安静而修改分类。WARN 只能书面说明。
