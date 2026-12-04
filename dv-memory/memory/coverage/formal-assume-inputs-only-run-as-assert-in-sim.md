---
name: formal-assume-inputs-only-run-as-assert-in-sim
description: assume 只用于环境输入，仿真里把 assume 当 assert 验证
category: coverage
tags: [formal, assume, assume-guarantee, over-constraint]
source: https://dvcon-proceedings.org/wp-content/uploads/a-systematic-formal-reuse-methodology-from-blocks-to-soc-systems-1.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ; 通用经验
---

**规则**：`assume` 只写在 DUT 输入和真实环境会遵守的协议上，DUT 输出和内部信号一律用 `assert`。块边界上的约束要 assume-guarantee 成对：本块 assume 的东西，必须在上游块被 assert 并证明，或在集成仿真中作为断言运行。

**原因**：对输出或内部信号写 assume，等于告诉工具"丢弃所有该信号出错的轨迹"，相关 bug 永远不会被报告，断言还显示 proven。块边界的假设不证明，过约束会一路带到 SoC。

**怎么用**：formal 的约束文件同时 bind 到仿真环境当断言跑；一旦触发，说明约束过严或上游有 bug。仿真/formal 混合流程中，避免只引用输入过去值的 assume，否则随机仿真可能走进无解的死路。

**相关**：formal-cover-first-then-bisect-over-constraints
