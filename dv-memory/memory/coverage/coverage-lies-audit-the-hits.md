---
name: coverage-lies-audit-the-hits
description: 覆盖会说谎：100% 加全绿也要审计命中是否真实，配置在使用时采样
category: coverage
tags: [coverage, audit, red-flag, sampling, register, litterick]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://semiengineering.com/bug-escapes-and-the-definition-of-done
---

**规则**：把"100% 覆盖 + 长期全绿"当作需要审计的状态，而不是终点；命中的点和洞要同样认真看。审计命中是否真实：报告的覆盖应等于测试里实际发生的，没发生的事件不应被计入，每个检查都应有对应覆盖。最危险的是"捏造"：记录了根本没发生的事，典型是在寄存器写入时采样配置值，而不是在 DUT 使用该配置时。

**原因**：Verilab 的 Litterick 把覆盖模型的"谎言"分为三类：欺骗（实现错误，例如 min/max 值没有被单独采到）；遗漏（只有事务内容覆盖，缺少时序和状态关系，例如有内部存储的设计）；捏造（在写寄存器时采样，而不是在 DUT 使用该值时采样）。向配置寄存器写 10 个值、DUT 只用了其中 1 个，覆盖率照样满。激励或检查写错回归多半会挂，覆盖写错不会让任何测试失败，只能靠评审发现。Vtool 的 Arbel 的经验是，有 bug 或需要 respin 的首版硅里，不少在流片前代码和功能覆盖都是 100%（作者经验，非统计）。

**怎么用**：用 log 和波形对几个特性分布广的测试做 hit analysis，逐 bin 核对计数；再把各测试的特性分布随时间画出来，看是否真的多样。配置/控制字段用监测到的"使用事件"（发事务、启动算法）触发采样；status 寄存器只在读值相对复位值或上次读值变化时记录；地址映射覆盖排除 backdoor 访问。防"遗漏"：DUT 有多个接口或内部存储（pipeline、FIFO、同步器）时，纯事务字段 cross 不够，要补跨接口时序覆盖（相对时序和重叠、超车和乱序、in-flight 数量、flush 或掉电请求相对处理状态的时机），这需要 env 层的跨接口状态跟踪器。

**相关**：coverage-from-observed-not-intent, coverage-without-checks-is-zero, key-values-get-own-bins, coverage-model-review-twice
