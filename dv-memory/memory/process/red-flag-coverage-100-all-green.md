---
name: red-flag-coverage-100-all-green
description: 覆盖 100% 加长期全绿要审计覆盖是否真实，不是终点
category: process
tags: [red-flag, coverage, audit, litterick]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://semiengineering.com/bug-escapes-and-the-definition-of-done
---

**规则**：把"100% 覆盖 + 长期全绿"当作需要审计的状态，而不是终点。审计命中是否真实，不只是看哪里还有洞：挑几个有代表性的测试，逐条核对"报告的覆盖"是否等于"测试里实际发生的"，没发生的事件不应被计入，每个检查都应有对应覆盖。

**原因**：Verilab 的 Litterick 把覆盖模型的"谎言"分为三类：欺骗（实现错误，例如 min/max 值没有被单独采到）；遗漏（只有事务内容覆盖，缺少时序和状态关系，例如有内部存储的设计）；捏造（在写寄存器时采样，而不是在 DUT 使用该值时采样）。激励或检查写错回归多半会挂，覆盖写错不会让任何测试失败。Vtool 的 Arbel 的经验是，有 bug 或需要 respin 的首版硅里，不少在流片前代码和功能覆盖都是 100%（作者经验，非统计）。

**怎么用**：用 log 和波形对几个特性分布广的测试做 hit analysis，逐 bin 核对计数；再把各测试的特性分布随时间画出来，看是否真的多样。

**相关**：coverage-fabrication-sample-at-use, coverage-from-observed-not-intent, coverage-without-checks-is-zero
