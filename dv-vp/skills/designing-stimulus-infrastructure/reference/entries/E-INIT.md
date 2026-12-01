# E-INIT：发起引擎（master）

引擎负责事务管理，L1 原子 seq 只负责产生 item。

- `issue(item)`：L1 调用，引擎按在途窗口进行排队和发送；
- 在途窗口 `max_outstanding`，以及 `need_rsp` 时的响应回收（用 `txn_id` 匹配）；
- 发起间隔 `issue_gap`、顺序策略、多实例选择（`agent[i]` 的选择策略）。

| knob | 重点 dist |
|---|---|
| `max_outstanding` | 1、最大值 |
| `issue_gap` | 0（背靠背） |
| `inst_select` | {RR, RANDOM, FIXED} |

注入通道：`item:<Item>.<INJECT 字段>`，由 driver 实现违例。

```
Infra_ID=cmdq_eng Kind=engine Entry=E-INIT Interfaces=cmdq
Policies=max_outstanding:[1:16]:1 and 16;issue_gap:[0:32]:0
Uses_L1=cmd_issue_seq
```
