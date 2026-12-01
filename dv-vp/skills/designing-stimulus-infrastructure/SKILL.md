---
name: designing-stimulus-infrastructure
description: Use when a UVM environment needs its long-lived stimulus machinery designed — initiator engines with in-flight windows, slave response services, stateful peer models spanning several interfaces, sideband/clock-reset/backdoor APIs, probes, lifecycle injectors and reusable policy presets; typically dispatched as stage 3 of planning-stimulus-architecture.
---

# 激励基础设施设计（阶段 3：ENG 与横切层）

ENG 层**独占的变化轴是"事务管理策略"**：在途窗口、时延分布、顺序、背压、错误率、一致性。

```
base vseq 启动所有引擎、服务和对端模型 → 它们一直运行到测试结束
场景（L3）只用 POLICY 切换它们的策略（preset 或具体 knob），从不启动、停止或绕过它们
```

**必读**：`reference/entries/` 中本模块用到的每种入口（E-PEER 和 E-RESP 两份最重要），以及 `reference/policy-presets.md`。

## 流程

1. 用 `query stim_plan` 统计用到的（入口, agent）组合，注意 `E-X@agent` 限定。再读 stim_items 和 seqlib 中的 L1 行。
2. **每个接口或对端设计一个单元**：
   - E-INIT → engine；
   - E-RESP → service（接收 / 调度 / 决策三段）；
   - E-PEER → peer（一个状态机驱动它的全部接口，并写出一致性规则）；
   - E-CLKRST → clkrst，外加生命周期 injector；
   - E-SIG → sig_api；E-BACKDOOR → backdoor_api；
   - C-TRIG 行和 ALIGN 用到的锚点 → probe，路径要能在 RTL 中找到。
3. 每个单元填写：`Policies`（knob:范围:重点 dist）、`Injection_Channels`、`Consistency_Rules`（E-PEER 必填）、`Uses_L1`（服务的决策部分调用哪个 slave L1；引擎调用哪个 master L1）。
4. **预设**（`Kind=preset`）：只为阶段 1 中某些行的验证目标确实需要的策略组合建预设，并在报告中写明对应哪些 Feature_ID。不要预先造一批"可能有用"的预设。
5. engine、service、peer、stream、translator 各写一行同名的 seqlib ENG 行（`--as-stage=3`）。
6. 运行 `lint --stage=3`，然后写 `stage3_infra_report.md`。报告内容包括每个单元的策略设计理由、一致性规则、探针路径、预设与 Feature_ID 的对应关系，以及 stats 的原样输出。

## 关键判定

| 情形 | 正确做法 |
|---|---|
| 多个同构对端（`eng[0]`、`eng[1]`） | 一个 peer 类，按实例各建一个对象；策略 knob 支持按实例设置 |
| 对端的 ready、done、idle 由同一个模块产生 | 一个 peer，**同一个状态机**驱动这几个接口，不要拆成三个服务 |
| idle 抖动、done 早到这类对端违例 | 写成 peer 的策略 knob（例如 `idle_glitch`、`early_done`），默认关闭，只在错误 profile 中打开 |
| 运行中途复位 | `clkrst` 加一个 `Kind=injector` 的生命周期注入器（随机时刻复位，复位后重新启动服务），由 L4 统一施加；**不做成 L2 seq** |
| 竞争场景需要"在 X 发生的那一拍" | probe 提供事件，供 ALIGN 的 Anchor 使用 |

## 红线

- 服务和对端模型不带场景知识：只有策略，没有"第几笔做什么"这类逻辑。
- 不为凑满 `preset-unused` 而造预设，也不为躲避 WARN 而改入口。
