---
name: sva-vacuity-pair-assert-with-antecedent-cover
description: 断言 0 失败可能是空成功：assert 配前件 cover，cover 里不写蕴含
category: coverage
tags: [sva, vacuity, cover, lint, debug]
source: https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf ; https://dvcon-proceedings.org/wp-content/uploads/a-practical-look-systemverilog-coverage-tips-tricks-and-gotchas.pdf ; https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/
---

**规则**：(1) 给每条 `A |-> B` 的断言配一个 `cover property (A)`（或 `A ##0 B`），sign-off 前查工具的 vacuity/attempt 统计，前件从未成立的断言视为没检查。断言一直"通过"时，先确认前件成立过，再相信它。(2) 要覆盖"A 之后 B 发生"，写 `cover property (A ##1 B)`，不要把断言用的 property（`A |=> B`）直接拿来 cover。

**原因**：蕴含在前件不成立时是空成功（vacuous success）。断言 0 失败最常见的原因是前件从没触发：激励没到；信号名或极性写错；disable iff 一直为真；前件里一个信号与它自己的反相做了 AND（经长组合逻辑或跨层次改名后很难看出）；assume 或约束过紧，前件不可达；spec 和 DUT 行为不一致，属性假设的状态序列 DUT 根本不会走。cover 里写蕴含则相反：语言不要求工具在 cover 统计中剔除空成功，这种 cover 每拍都可能"命中"，报告显示全覆盖。

**怎么用**：
```systemverilog
a_hs: assert property (@(posedge clk) disable iff (!rst_n) req && !gnt |=> req);
c_hs: cover  property (@(posedge clk) disable iff (!rst_n) req && !gnt);  // 必须命中 >0
```
断言宏里自动生成配对的 cover；回归报告单独列出"attempt>0 但 non-vacuous pass==0"的断言。lint 规则：cover 里出现 `|->`、`|=>` 报错。cover 一般用 `cover property`，避免 `cover sequence`（它报告每个 attempt 的每次匹配，开销大）。formal 里遇到 vacuous：先去掉所有 assume 重跑，仍然 vacuous 的问题在属性本身或 spec，不再 vacuous 的问题在约束。

**相关**：formal-cover-first-then-bisect-over-constraints, formal-assume-inputs-only-run-as-assert-in-sim, sva-disable-iff-for-reset-check-reset-separately
