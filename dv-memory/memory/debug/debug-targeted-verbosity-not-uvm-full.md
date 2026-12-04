---
name: debug-targeted-verbosity-not-uvm-full
description: 别全局开 UVM_FULL，按组件/ID/地址定向提升 verbosity
category: debug
tags: [debug, uvm, verbosity, log, performance]
source: https://dvcon-proceedings.org/wp-content/uploads/1077.pdf
---

**规则**：重跑调试时只对相关组件或 ID 提高 verbosity（`+uvm_set_verbosity=<comp>,<id>,UVM_HIGH,run`）；VIP 里更好的做法是按地址或事务属性定向提升。不要靠 report catcher 做字符串过滤来压日志量。

**原因**：Arm 的 DVCon 论文实测：UVM_FULL 比 UVM_NONE 慢约 100 倍，日志从 25 KB 涨到 524 MB，按约 100 倍估算，一小时的仿真要跑数天。即使把动作设成 `UVM_NO_ACTION`（近似过滤的成本）仍慢 3 倍以上，因为消息先被构造出来才被丢弃。定向提升只多约 0.5 秒，日志 70 KB。

**怎么用**：在 VIP 或组件里先判断 `uvm_report_enabled(id, verb)`，再 `$sformatf` 构造消息，避免白白拼字符串。需要抓某个事务时用事务属性（如地址）作为 plusarg 条件去提升 verbosity。

**相关**：uvm-message-macros-and-uvm-none
