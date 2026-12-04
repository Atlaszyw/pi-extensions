---
name: fifo-counter-boundaries-same-cycle-wrap-threshold
description: FIFO/计数器边界要定向测：同拍 push+pop、回绕、阈值差一、溢出前后
category: bugs
tags: [fifo, counter, corner-case, overflow, directed-test]
source: 通用经验
---

**规则**：每个 FIFO 必测：满时同拍 push+pop（spec 允许时）、空时同拍 push+pop（fall-through 设计尤其要测）、满时单独 push、空时单独 pop（应被阻止或报错）、指针回绕点、almost_full/almost_empty 阈值的前后各一个值、深度不是 2^N 时的指针回绕。每个计数器、超时器必测：溢出或饱和的前后一拍。

**原因**：这类 bug 集中在少数几个周期，随机激励很难恰好命中。典型错误：占用计数器位宽只有 log2(depth)，装不下"满"（count=DEPTH），满和空无法区分；阈值比较用了 `>` 而不是 `>=`；同拍 push+pop 时计数器同时加和减的路径写错。32 位 timeout 或统计计数器在正常仿真长度内永远不会溢出。

**怎么用**：为 FIFO 写占用量断言（`count <= DEPTH`、满时不应接受 push 等）并对"满/空时同拍 push+pop"写 cover。计数器通过 backdoor、force 或参数化的测试模式预置到 `MAX-2`，再跑几拍跨过溢出点。

**相关**：directed-random-for-rare-corners, key-values-get-own-bins
