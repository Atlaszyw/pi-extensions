---
name: checks-coverage-in-passive-components
description: 协议检查/覆盖/配置更新放 monitor 或 interface SVA，别放 driver/sequence
category: tb
tags: [uvm, monitor, reuse, assertion]
source: https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf
---

**规则**：协议检查、超时检查、功能覆盖、协议配置字段的动态更新、关键 info 消息放在 monitor、interface 里的 SVA 或 scoreboard 里。driver 为自身恢复做的检查，monitor 里也要再实现一份。

**原因**：passive 复用时 driver、sequence 都不存在，写在里面的 timeout、错误消息、配置更新全部失效。覆盖也应统计"实际发生了什么"而不是"请求了什么"。

**怎么用**：monitor 可以读 active/passive 标志，但只用来决定消息严重度。例如 block 级错误注入在 active 下报 warning，SoC 级 passive 下升为 error（非法输入说明上游 RTL 有 bug）。SVA 写在 interface 里，passive 时 interface 照样实例化，检查照常生效。
