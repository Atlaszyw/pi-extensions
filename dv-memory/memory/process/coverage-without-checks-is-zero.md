---
name: coverage-without-checks-is-zero
description: 每个覆盖点配一个会失败的检查，没有 checker 的特性不算已验证
category: process
tags: [coverage, checker, progress, adi]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ; https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf
---

**规则**：每个覆盖点必须对应一个在该场景下会失败的检查；没有 checker 的特性不算"已验证"。测试只是推动覆盖收敛的载体，测试数量和通过率本身不代表进度。

**原因**：Verilab 的原话是 "never do coverage on anything in the absence of doing checks"，只对寄存器值做覆盖会给出"0 和 1 都打到了"的虚假安全感。ADI 的案例：DSP 的 Data Address Generator（DAG）模块，代码覆盖和功能覆盖都是 100%，vPlan 已签，回归连续数周干净；functional qualification 工具却报出一个输出 pin 的故障未被检测到，原来专门为该 pin 写的 checker，其使能语句是从别处复制来的、没改成在对应指令出现时触发，这个 checker 从未被启用过。

**怎么用**：评审覆盖时，每个 covergroup 都要指出"哪个 checker 在这个场景下会报错"。进度用"覆盖 + 检查"汇报，不用"测试数/通过率"。

**相关**：prove-every-checker-can-fail, code-vs-functional-coverage-cross-check, checks-coverage-in-passive-components, coverage-lies-audit-the-hits
