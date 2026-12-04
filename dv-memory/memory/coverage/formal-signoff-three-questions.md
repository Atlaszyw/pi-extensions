---
name: formal-signoff-three-questions
description: formal sign-off 三问：checker 全不全、有无过约束、是否达 RPD
category: coverage
tags: [formal, signoff, checker, over-constraint]
source: https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ; https://resources.sw.siemens.com/en-US/white-paper-how-to-avoid-the-pitfalls-of-mixing-formal-and-simulation-coverage/
---

**规则**：用 formal 签核一个块，必须能回答：(1) 端到端 checker 列表完整吗？每个输出都要有 checker，与设计人员一起评审，再用 negative testing 或变异注入证明改动能被抓到；(2) 有没有非预期过约束？评审约束清单，与相邻块交叉证明，约束放进仿真当断言跑，并看 formal coverage；(3) 所有 checker 都 full proof，或 bounded ≥ RPD 吗？

**原因**：formal 的"全绿"同样可能假满：checker 少写、约束过紧、深度不够，任一成立签核就失效。formal 调试是逐层深入的，修掉最短反例后更深的反例才出现，进度曲线回落是正常的。

**怎么用**：每周跟踪 checker 和约束完成率、pass/bounded(≥RPD)/bounded(<RPD)/fail 的比例、过约束数、formal coverage。formal 产生的代码覆盖不要直接 merge 进仿真覆盖率当作"已验证"，只"碰到"代码而不检查需求的平凡属性也能刷高它。

**相关**：formal-bounded-proof-required-depth, formal-cover-first-then-bisect-over-constraints, formal-assume-inputs-only-run-as-assert-in-sim
