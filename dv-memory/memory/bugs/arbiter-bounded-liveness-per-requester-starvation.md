---
name: arbiter-bounded-liveness-per-requester-starvation
description: 仲裁器给每个 requester 写有界活性断言，专门构造饥饿压力
category: bugs
tags: [arbiter, starvation, liveness, formal, fairness]
source: https://dvcon-proceedings.org/wp-content/uploads/2C1-DVCon_India_2024_Final_Paper_6747.pdf
---

**规则**：为每个 requester 写有界活性检查：在满足授权前提（有 credit、无 stall、请求保持）时，N 个周期内必有 grant，N 由 spec 的最坏延迟推出。再写公平性检查：被授权的 requester 在其持续请求期间获得的连续授权数符合 spec（round-robin 时不应抢在他人之前再次被授权）。激励要有"所有 requester 同时持续请求"和"高优先级持续请求"两类场景。

**原因**：饥饿和死锁只在持续竞争下出现，普通随机流量请求率不高，几乎暴露不了。Intel 的 DVCon India 2024 论文用 formal 对加权 round-robin 仲裁器做每个 client 的 forward-progress 检查（界为 requester 数 × 最大权重 × 最大数据长度），发现约 50 个关键 bug，类型包括优先级指针没更新、计数器卡死导致的饥饿、stall 时错误屏蔽请求；还把所有 assume 转成仿真里的断言，揭出了级联例化处的输入违例。

**怎么用**：断言按 requester 用 generate 复制；仿真里把 N 设为 spec 上界，formal 里证明有界活性。cover"最坏等待周期数"，确认压力场景确实构造出来。

**相关**：arbitration-exact-or-set-match, formal-assume-inputs-only-run-as-assert-in-sim
