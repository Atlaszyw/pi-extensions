---
name: coverage-fabrication-sample-at-use
description: 覆盖会"捏造"：配置值要在 DUT 使用时采样，不是写寄存器时
category: coverage
tags: [functional-coverage, sampling, config, review]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf
---

**规则**：评审覆盖率时，命中的点和洞要同样认真看。最危险的是"捏造"：记录了根本没发生的事，典型是在寄存器写入时采样配置值，而不是 DUT 使用该配置时。

**原因**：向配置寄存器写 10 个值、DUT 只用了其中 1 个，覆盖率照样满。覆盖代码写错不会让回归失败，所以只能靠评审发现。论文把覆盖的谎言分为欺骗、遗漏、捏造三类。

**怎么用**：配置/控制字段用监测到的"使用事件"（发事务、启动算法）触发采样；status 寄存器只在读值相对复位值或上次读值变化时记录；地址映射覆盖排除 backdoor 访问。防"遗漏"：DUT 有多个接口或内部存储（pipeline、FIFO、同步器）时，纯事务字段 cross 不够，要补跨接口时序覆盖（相对时序和重叠、超车和乱序、in-flight 数量、flush 或掉电请求相对处理状态的时机），这需要 env 层的跨接口状态跟踪器。
