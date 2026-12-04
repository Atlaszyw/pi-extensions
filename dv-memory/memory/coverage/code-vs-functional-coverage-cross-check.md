---
name: code-vs-functional-coverage-cross-check
description: 代码覆盖与功能覆盖互为对照，每个未覆盖代码块要归类
category: coverage
tags: [code-coverage, functional-coverage, hole-analysis]
source: https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ; https://resources.sw.siemens.com/en-US/white-paper-how-to-avoid-the-pitfalls-of-mixing-formal-and-simulation-coverage/
---

**规则**：功能覆盖高、代码覆盖低：覆盖模型漏了某些设计行为，或激励到不了那段逻辑，先补覆盖模型。代码覆盖高、功能覆盖低：激励组合不够或采样写错。两者都高也不能证明功能正确。每个未覆盖代码块归为四类之一：覆盖模型缺项、激励不可达、真正不可达、设计冗余。

**原因**：代码覆盖只说明某行执行过，不说明时机对不对，也发现不了缺失的功能。功能覆盖是人写的，会有遗漏。两者互相校验才能暴露对方的盲区。

**怎么用**：设计冗余要反馈给设计删掉，不能直接 exclude。真正不可达的走 exclusion 流程。

**相关**：exclusion-only-proven-unreachable
