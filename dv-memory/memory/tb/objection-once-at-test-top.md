---
name: objection-once-at-test-top
description: 整个 run 只在 test 顶层围绕 vseq raise/drop 一次，并带描述
category: tb
tags: [uvm, objection, end-of-test]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf ; https://verificationacademy.com/topics/uvm-universal-verification-methodology/without-objection-touring-the-uvm-objection-implementation-uses-and-improvements/ ; https://verificationgentleman.netlify.app/2016/03/25/an-overview-of-uvm-end-of-test-mechanisms
---

**规则**：objection 在 test 的 run_phase（或 main_phase）里，围绕顶层 virtual sequence 只 raise/drop 一次，带描述，如 `phase.raise_objection(this, get_full_name())`。不要在每个 sequence 或 item 前后 raise/drop。

**原因**：objection 沿组件层次传播，频繁 raise/drop 有可观的性能开销（有文章称在 test 以外的地方 raise 是性能杀手，UVM 1.2 之后已有改善）；分散的 raise 还增加"raise 了忘记 drop"导致挂死的概率。顶层一个 objection 就足以保证 sequence 树执行完。

**怎么用**：排查挂死用 `+UVM_OBJECTION_TRACE`，或在 timeout 时打印 `phase.get_objection().display_objections()`，看谁没 drop。

**相关**：global-timeout-plus-dataflow-watchdog, passive-components-must-not-control-eot
