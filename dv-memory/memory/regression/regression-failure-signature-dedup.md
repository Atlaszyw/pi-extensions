---
name: regression-failure-signature-dedup
description: 失败去重不能只看错误消息，签名加上下文，每桶抽样确认
category: regression
tags: [regression, triage, signature, dedup]
source: https://dvcon-proceedings.org/wp-content/uploads/failure-triage-the-neglected-debugging-problem.pdf
---

**规则**：生成失败签名时，用"第一个错误的 ID + 归一化后的消息"（去掉时间戳、地址、数据值、实例编号），再加上下文：失败前的 FSM 状态迁移、当时活跃的事务类型、报错实例的层次。每个签名桶至少挑 2 个不同 seed 看过，才能认定是同一个 bug。

**原因**：一个 checker 可能抓到多个不同的 bug，只按错误消息分桶会把它们合并，造成"修了一个、以为全修了"；反过来，一个 bug 因激励不同从不同路径传播，会被不同 checker 抓到。论文估计 debug 最多可占验证时间的约一半，分错桶还会让 bug 在工程师之间来回转手。

**怎么用**：回归报告按签名聚合，列出数量、首次出现日期、相关提交。修复一个 bug 后，同桶所有 seed 都要重跑确认，不能只跑一个代表。

**相关**：debug-first-error-then-read-backward, debug-fix-verify-trigger-still-hit
