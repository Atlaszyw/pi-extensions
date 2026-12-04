---
name: inherited-tests-and-checks-re-audit
description: 继承来的测试和检查要重新审视，祖传测试集不计入完成度
category: process
tags: [legacy, testbench, disabled-checks, pentium4]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ; 通用经验（盘点被关闭的检查）
---

**规则**：从老项目继承的测试和 checker 逐项确认仍然适用：老设计成立的假设在新设计里是否还成立。没有文档、覆盖不明的祖传测试，不计入完成度。接手已有 TB 时，先盘点所有被注释、被关闭、降级成 warning 的检查，逐条判断。

**原因**：Pentium 4 之前的项目（包括 Pentium Pro）依赖继承来的"ancestral"测试集，文档很少、覆盖不明、质量存疑，很多只是早期实现的 bug 测试。新测试集完成并修完 bug 后，团队拿它做了一次晚期交叉检查，没发现任何有价值的问题。

**怎么用**：为继承的测试写一张清单：用途、覆盖了什么、依赖哪些旧假设；说不清的先不计入进度，被关闭的检查逐条决定恢复还是删除，并记录理由。

**相关**：coverage-model-review-twice, mutation-testing-checker-strength
