---
name: spec-ambiguity-close-with-written-answer
description: spec 歧义追到关闭：证明不可能或给处理方式，结论写回文档
category: process
tags: [spec, ambiguity, issue-list, escalation]
source: https://consulting.amiq.com/?p=1357 ; https://www.agnisys.com/blog/what-are-the-root-causes-of-functional-flaws/
---

**规则**：与设计/架构讨论 spec 歧义时坚持立场，直到对方证明该场景不可能发生，或给出处理方式；结论写回 spec 或 vPlan，不留口头约定。

**原因**：AMIQ 提醒"设计者也不是什么都知道"，要想象会弄坏 spec 的场景、spec 没覆盖的场景，和设计者讨论并坚持到有证据。口头结论在 spec 改版和人员变动时会丢失，而 spec 变更和不完整本来就是功能缺陷的主要根因之一（2018 年 Wilson 研究，经 Agnisys 解读）。

**怎么用**：spec 问题清单中每条关闭时都要有书面结论，并指向对应的 vPlan 条目或 checker；关不掉的条目带着"按哪种解读建模"的假设上报，不是私下选一种。

**相关**：spec-ambiguity-escalate-never-bend-model, spec-defects-tracked-as-bugs, read-spec-in-layers-draft-vplan-early
