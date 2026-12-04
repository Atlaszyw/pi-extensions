---
name: debug-vacuous-assert-needs-antecedent-cover
description: 断言 0 失败可能是空成功，查前件为什么不成立，formal 先去 assume
category: debug
tags: [debug, sva, vacuity, formal, assume]
source: https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/
---

**规则**：断言一直"通过"时，先确认前件有没有成立过（配 `cover property` 前件，或查工具的 non-vacuous 计数）。前件从未成立的断言等于没有检查。

**原因**：前件为假时蕴含视为通过。常见原因：前件里一个信号与它自己的反相做了 AND（经长组合逻辑或跨层次改名后很难看出）；assume 或约束过紧，前件不可达；spec 和 DUT 行为不一致，属性假设的状态序列 DUT 根本不会走。

**怎么用**：
```systemverilog
a_hs: assert property (@(posedge clk) disable iff (!rst_n) req && !gnt |=> req);
c_hs: cover  property (@(posedge clk) disable iff (!rst_n) req && !gnt);  // 必须命中 >0
```
formal 里遇到 vacuous：先去掉所有 assume 重跑。仍然 vacuous，问题在属性本身或 spec；去掉 assume 后不再 vacuous，问题在约束。

**相关**：sva-vacuity-pair-assert-with-antecedent-cover, formal-assume-inputs-only-run-as-assert-in-sim
