---
name: reset-sweep-mid-transaction-functional-rdc
description: 事务进行中做局部复位扫描，结构 RDC 干净不代表功能正确
category: bugs
tags: [reset, rdc, reset-sweep, quiesce, scoreboard]
source: https://dvcon-proceedings.org/wp-content/uploads/1084.pdf
---

**规则**：验证计划里要有 reset sweep：在活跃流量期间，按随机时刻、随机组合对 initiator 域或 target 域做局部复位，检查是否挂死、丢事务、产生虚假写、状态位置错。复位后再跑一轮正常流量，检查残留状态（outstanding 计数、credit、FIFO 指针、未清的 pending 位）。

**原因**：即使结构 RDC 检查全部通过，只要 initiator 或 target 在事务完成前被复位，事务仍可能丢失或损坏，这是功能问题，静态工具查不到。NXP 论文描述的情形：initiator 向正处于复位的 target 发起事务，得到错误响应或挂死；initiator 被复位而 target 仍在工作，被截断的总线事务写坏了控制逻辑。

**怎么用**：复位注入点覆盖地址相、数据相、响应相和 burst 中间。scoreboard 要支持"复位丢弃"语义：在复位边界清空或标记 outstanding 事务，而不是报 mismatch。设计有 bus quiesce/drain 机制时，验证它的超时和 override 路径。

**相关**：reset-aware-components-fork-disable, rdc-same-clock-different-async-reset-not-seen-by-cdc
