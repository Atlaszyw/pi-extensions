# 策略预设

预设是一组命名的策略取值（`Kind=preset`，`Preset_Of=<服务>`），供多个 profile 通过 `POLICY <服务> preset=<名>` 复用。

## 何时建

- 阶段 1 中某些行的验证目标确实需要这个组合，在报告中写明对应的 Feature_ID；
- 至少有一个 profile 会用它。如果只有一个 profile 用，而且组合很简单，直接在 POLICY 中写 knob 更清楚。

## 常见的控制类模块预设

| 预设 | 作用于 | 内容 | 典型目标 |
|---|---|---|---|
| `<peer>_slow` | 对端 | done_delay 很大，idle_release_delay 很大 | 派发阻塞、交错 |
| `<peer>_skew` | 多实例对端 | 各实例的时延差别很大 | 交错、按顺序逐个空闲 |
| `<peer>_no_done` | 对端 | no_done=1 | 超时 |
| `<peer>_idle_glitch` | 对端 | idle_glitch=1 | 伪静止 |
| `<svc>_stall` | 响应服务 | 时延或背压取最大值 | 背压角落 |
| `<svc>_ooo` | 响应服务 | order=OOO，ooo_window 取最大值 | 乱序 |
| `<sink>_bp` | 汇 | ready 长时间拉低 | 上报背压 |

## 恢复默认

profile 结束时不需要显式恢复：base vseq 会在每个场景开始前把所有策略复位为默认值。**不要写没有绑定的 POLICY 步骤**。
