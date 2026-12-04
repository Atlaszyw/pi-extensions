---
name: signoff-bug-curve-and-coverage-not-done-definition
description: sign-off 同看覆盖率、nightly 通过率和 bug 曲线，覆盖率 100% 不等于完成
category: regression
tags: [signoff, bug-curve, coverage, exclusion]
source: https://semiengineering.com/bug-escapes-and-the-definition-of-done ; https://opentitan.org/book/doc/contributing/dv/methodology/index.html
---

**规则**：sign-off 同时看几项：覆盖率（含 exclusion review）、nightly 通过率、每周新增 bug 数趋于平缓，以及最近一段随机仿真中没有发现新 bug。bug 曲线还没变平，覆盖率再高也不签。

**原因**：覆盖率只说明测了什么，不说明 checker 抓得住什么。Vtool 的文章指出，现行"完成"的定义基于代码和功能覆盖率，而首次流片后有大量芯片仍有 bug，作者经验是其中不少在流片前就是 100% 覆盖（作者观点，非统计）。

**怎么用**：每周统计新增 bug 数，按模块和根因分类（RTL/TB/spec），记录发现手段（随机、directed、断言、formal、GLS）。某模块新增 bug 突然变多，先回头查它的 vPlan 是不是漏了特性。coverage exclusion 必须由设计签字，RTL 改动后重新 review。

**相关**：signoff-multi-evidence-checklist, mutation-testing-checker-strength, exclusion-only-proven-unreachable
