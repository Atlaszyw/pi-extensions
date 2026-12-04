---
name: formal-bounded-proof-required-depth
description: bounded proof 能否 sign-off 取决于 Required Proof Depth 算对
category: coverage
tags: [formal, bounded-proof, rpd, signoff]
source: https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf
---

**规则**：给每个 inconclusive 断言算 Required Proof Depth（RPD）：端到端延迟 + 关键微结构完整走一遍所需拍数（仲裁器要看到 N 个同优先级请求依次被服务，FIFO/credit 至少走完满→空一轮）+ 有趣 corner 场景 + 1~2 拍余量。深度用 cover 实测，不要猜。bounded 深度 ≥ RPD 后，再看 bounded formal coverage 确认 bound 内代码可达。

**原因**：bounded proof 只说明"从复位起 N 拍内无反例"，超出 N 一无所知，有案例在已签核的 bound 之外又找到 RTL bug。Intel 案例中 formal coverage 只有 99%，查下来是 FIFO 指针的 reset abstraction 在第 2 拍被内部复位撤销，抽象没生效。

**怎么用**：结构 COI 覆盖率偏乐观，适合早期找洞；签核看 proof-core 覆盖率。"bound 外可达"的项逐条解释，不可达项按复位相关、错误路径、有意过约束归类后再 waive。达不到 RPD 时拆分断言（daisy-chain）或加抽象（黑盒已单独验证的子模块、缩小 FIFO 深度和计数器宽度）。
