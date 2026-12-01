# 组合算子

| 算子 | 语义 | 可引用的层 | 说明 |
|---|---|---|---|
| SEQ | 串行 | master L1 / L2 / `scn:` | — |
| PAR | 并行，等待全部完成 | master L1 / L2 / `scn:` | 连续的 PAR 行构成一个并行组 |
| BG | 后台运行，场景结束时请求它停止 | L2 / `scn:` | 与本场景的其他步骤并发 |
| ALIGN | 相对锚点事件对齐 | master L1 / L2 | 必须填写 `Anchor`（probe 或 monitor 事件名）和 `Offset`，例如 `{0,±1,±2}` |
| REPEAT | 重复 n 次 | master L1 / L2 / `scn:` | 用 `repeat=n` 指定次数 |
| CHOOSE | 按权重随机挑选 | master L1 / L2 / `scn:` | 用 `weight=w` 指定权重；连续的 CHOOSE 行构成一个候选组 |
| POLICY | 切换引擎、服务或对端的策略，只切换，不启动 | **只能引用 ENG** | 写 `preset=<Infra_ID>` 或 Policies 中登记过的 knob；**不能为空** |

slave L1 不出现在任何组合步骤中，它只由服务的决策部分调用。

## Bindings

- 写成 `k=v,k2=v2`，k 必须是被引用单元的 knob（ENG 的 knob 来自 Policies），v 必须落在 knob 的范围内；
- 集合写法 `{0,±1}` 和区间写法 `[a:b]` 表示"在其中随机取值"；
- 元键：`repeat` 只能用于 REPEAT，`weight` 只能用于 CHOOSE，`preset` 只能用于 POLICY，`profile` 只能用于 `scn:` 引用；
- 不写通配符 `*`，不需要约束的 knob 就不写。

## 场景引用

`scn:<Scenario>`，并在 Bindings 中写 `profile=<p>`。嵌套不超过 2 层，不能成环。

## 并发与占用

PAR、BG、ALIGN 步骤彼此视为并发，BG 与其他所有步骤都视为并发。POLICY 隐含对目标 ENG 的 Exclusive 占用。并发步骤的 Claims 不能冲突。
