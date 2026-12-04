---
name: formal-suits-control-shallow-state
description: formal 适合控制密集、深度浅的逻辑；算术和长延迟留给仿真
category: coverage
tags: [formal, method-selection, arbiter, fifo]
source: https://design-reuse.com/articles/18353/assertion-based-formal-verification.html ; https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ; https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf
---

**规则**：优先给 formal：仲裁器（请求者越多越适合）、FIFO 指针/空满/溢出标志、credit 计数、FSM、互斥和握手协议、数据搬运结构（crossbar、路由）的完整性（不丢、不重、不乱序、不篡改）。留给仿真：长延迟端到端数据变换、宽位乘除等算术（用等价检查或参考模型）、大存储内容、需软件或固件配合的系统场景。同一个块可以拆开：FIFO 数据通路和 RAM 接口用随机仿真，状态位和 FSM 用 formal。

**原因**：formal 复杂度随 COI 内的时序深度和状态数指数增长。仲裁公平性、FIFO 边界这类"组合爆炸但深度浅"的问题，仿真打不全而 formal 能穷尽；算术数据通路会让引擎卡住。

**怎么用**：方法分配时对每个特性估算"到达有趣状态需要多少拍"和 COI 规模；深度在几十拍以内、控制为主的优先 formal。数据完整性检查可用 Wolper coloring 或"跟踪一个符号化数据"代替 FIFO 型记分板以降低复杂度。
