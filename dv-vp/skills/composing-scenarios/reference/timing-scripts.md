# 时延与顺序剧本

控制类模块的场景本质上是剧本：通过响应侧的策略，让 DUT 的多个 FSM 处在指定的相对阶段。

## S-INTERLEAVE：多条事务链处在不同阶段

```
1 POLICY peer_svc preset=peer_skew        ← 各实例或各请求的处理时延差别很大
2 POLICY mem_svc  preset=mem_ooo          ← 读响应乱序
3 PAR    cmd_issue_seq n_items=8,delay=0  ← 发起侧背靠背灌满
4 SEQ    wait_quiesce timeout_us=200
```

要点：交错是由**响应侧的偏斜**造成的，不是靠发起侧的随机间隔。

## S-RACE：两个事件同拍或相邻拍

```
1 POLICY peer_svc done_delay=[4:8]
2 SEQ    cmd_issue_seq n_items=1
3 ALIGN  cancel_seq  Anchor=peer_done  Offset={0,±1,±2}
4 SEQ    wait_quiesce timeout_us=50
```

要点：锚点是可以观测的事件，由 probe 或 monitor 提供；偏移以 0 为中心，加上 ±1 和 ±2，两侧都要覆盖。

## S-QUIESCE：静止判定与上报

| 子剧本 | 构造方式 |
|---|---|
| 同时空闲 | 所有对端使用相同的短 done_delay，最后 `wait_quiesce` |
| 逐个空闲 | 对端预设 `*_skew`，让各实例的 idle 依次拉高 |
| 静止被打断 | 最后一个对端即将空闲时，用 ALIGN 让一个新请求落在其前后 0、±1 拍（与 S-RACE 组合） |
| 伪静止 | 对端预设 `*_idle_glitch`：idle 短暂拉高后回落，DUT 不得上报 |
| 挂起项未清 | 发起侧留一笔挂起请求，对端全部空闲时 DUT 不得上报 |

这些子剧本通常作为同一个内核的多个 profile，L4_Role=quiesce。

## S-ERR：注入 → 检测 → 恢复

```
1 POLICY peer_svc preset=peer_no_done     ← 或者用 INJECT 字段 / 数据内容收窄
2 SEQ    cmd_issue_seq n_items=1
3 SEQ    wait_state state=ST_ERR_REPORT timeout_us=100
4 POLICY peer_svc preset=peer_nominal     ← 恢复为正常行为（需要一个正常预设，或者写具体 knob）
5 SEQ    cmd_issue_seq n_items=4          ← 恢复流量必选
6 SEQ    wait_quiesce timeout_us=200
```

## S-CORNER / S-PERF

用 POLICY 选择极值预设，同时用发起侧 knob 选择极值（0 间隔、最大长度）。S-PERF 的 profile 设 excludes_lifecycle=1。
