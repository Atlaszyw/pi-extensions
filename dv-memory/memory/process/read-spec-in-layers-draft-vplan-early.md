---
name: read-spec-in-layers-draft-vplan-early
description: 读 spec 分层多遍，边读边写 vPlan 与问题清单，先自己设计再对照
category: process
tags: [spec, vplan, reading, review]
source: https://consulting.amiq.com/?p=1357
---

**规则**：第一遍只看范围、目标、接口和内部架构，之后每遍再深入一层，每遍都要和设计者/架构师/软件沟通。从第一遍起就开 vPlan 草稿，疑点、看似错误或缺失的地方、想到的场景随手记下。可以先自己想一个解法，再和 spec 给出的对照。

**原因**：一上来扎进细节会失去全局。AMIQ 的文章列出一长串应该让你不安的迹象：歧义的措辞、缺失的链接和引用、信号/寄存器/模块命名不一致、只用文字而不画图描述的状态机、流程描述不清、风格不统一等。

**怎么用**：维护一份"spec 问题清单"（编号、位置、问题、影响的特性、状态），作为评审会的输入；vPlan 初稿完成后找人评审，允许多轮评审修改。

**相关**：spec-review-five-questions, spec-ambiguity-close-with-written-answer
