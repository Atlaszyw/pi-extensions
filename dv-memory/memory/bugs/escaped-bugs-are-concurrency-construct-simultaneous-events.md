---
name: escaped-bugs-are-concurrency-construct-simultaneous-events
description: 逃逸 bug 多与并发有关，显式构造同拍多事件并为每对写 cover
category: bugs
tags: [concurrency, corner-case, cover, formal, escape]
source: https://semiengineering.com/when-bugs-escape
---

**规则**：验证计划里列出所有可能在同一拍或同一窗口内发生的事件对（请求+flush、写+同地址读、中断+异常、复位+事务、配置修改+流量、push+pop+clear），为每一对写 cover 并定向构造，不要指望随机激励自然撞上。

**原因**：Oski 的 Craig Shirley 称，他们对公开的芯片勘误分类后发现，多数逃逸 bug 与并行性有关。Harry Foster 指出人对并发的推理能力弱，针对并发的 directed test 和覆盖模型往往无效，伪随机也难以恰好命中精确的时序组合。

**怎么用**：读 RTL 时找"两个 if 分支同时为真"的情形（set 和 clear 同拍、else-if 优先级），每个都问：spec 说哪个赢？对小而关键的块（仲裁、死锁相关）上 formal。

**相关**：directed-random-for-rare-corners, formal-suits-control-shallow-state, what-if-checklist-illegal-repeat-concurrent
