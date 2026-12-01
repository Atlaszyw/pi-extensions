# L4 战役与 L5 回归

L4 是**通用调度器 + 注册表**。调度器的代码与模块无关，它只读取 stim_scenarios 中的契约、角色、档位和权重来决定运行什么。因此：

- L4 不按名字硬编码场景（R2）；
- `Layer=L4` 的行只是注册表数据（例如一个夜间混合战役的条目），**没有组合步骤**；
- 角色写在 L3 行的 `L4_Role` 上，表示"这个 L3 profile 供调度器以该角色使用"。stim_plan 的 `Campaign_Role` 记录同样的信息，以便追溯。

## 角色

| 角色 | 对应结构 | 调度器的行为 | L3 侧的要求 |
|---|---|---|---|
| lifecycle | S-LIFE | 运行 reset_safe=1 的场景时，生命周期注入器在随机时刻（或按 probe 状态加权）复位，然后重新启动服务，再继续运行 | 选一个能走遍目标状态的流量 profile，reset_safe=1，excludes_lifecycle=0 |
| quiesce | S-QUIESCE | 在随机时刻插入静止点：停止发起，等待静止，检查上报 | profile 以 `wait_quiesce` 结束；伪静止 profile 也属于这一角色 |
| pair | S-INTERACT | 把两个 L3 并发运行（`Pair_With`），先检查 Claims 是否兼容 | 双方的 Claims 不能都是 Exclusive |
| stress | S-STRESS | 长时间接力运行，大事务量 | profile 能够重复运行（Post 等于 Pre） |
| overlay | 扰动 | 打开扰动层（背景噪声、随机背压） | is_background=1 的场景 |
| none | 其他 | 按档位和权重独立运行 | — |

## 兼容性

调度器根据契约判断能否组合：

- `needs_exclusive=1` 的场景不与其他场景并发；
- `excludes_lifecycle=1` 的场景运行期间不注入复位；
- `changes_config=1` 的场景之后重新配置；
- 并发场景的 Claims 不能冲突。

## 回归档位（L5）

| 档位 | 放什么 |
|---|---|
| ci | 每个场景族的基本 profile，短 |
| nightly | 角落、错误、交错、竞争、静止 profile |
| weekly | stress、lifecycle、pair、overlay，以及长跑 |

权重反映风险：响应侧主导的竞争和静止 profile 权重更高。
