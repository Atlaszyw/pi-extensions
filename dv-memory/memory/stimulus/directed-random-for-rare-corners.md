---
name: directed-random-for-rare-corners
description: 概率极低的 corner 不靠多跑 seed，定向前置状态、窗口内仍随机
category: stimulus
tags: [directed-random, corner-case, coverage, bias]
source: https://www.eejournal.com/archives/articles/20110127-mentor/ ; 通用经验
---

**规则**：概率 ≤ 1/1000 或需要多个稀有事件同时发生的 corner，不要指望多跑 seed。写带 bias 的 sequence 或定向场景，其余维度保持随机（directed-random）。

**原因**：均匀随机收集 N 个 bin 期望约 N·ln N 次，最后一个 bin 单独就要约 N 次。payload 长度 1..16384 时长度 1 的概率只有 1/16384，所以"前 80% 很快，最后 20% 极慢"。

**怎么用**：覆盖洞分析时先估算命中概率；极低就用 `dist` 给 0/1/max 单独权重，或写针对性 vseq。不要通过放宽 bin 定义来"关洞"。定向构造 corner 时拆成"前置状态 + 触发窗口 + 竞争事件"：定向前置状态（FIFO 满到 N-1、计数器接近回绕、credit 只剩 1），窗口内仍随机时序和数据。可提供 `fill_to(level)`、`wait_until_state()` 这类原语，并用覆盖点确认前置状态真的达到，不能只看"调用了 fill_to"。

**相关**：coverage-hole-triage-order
