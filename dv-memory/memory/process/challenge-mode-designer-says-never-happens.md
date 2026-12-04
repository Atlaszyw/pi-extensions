---
name: challenge-mode-designer-says-never-happens
description: 设计者说"不会发生"时，问发生了能否恢复，而不是信了不测
category: process
tags: [mindset, corner-case, illegal-scenario, designer]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ; https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：读 RTL 和设计文档的目标是找它会坏在哪，而不是理解它怎么工作。RTL 注释、设计者的口头保证、设计者写的断言，都只当作待验证的说法。决定一个场景要不要仿真，标准不是它合不合法，而是它会不会发生。

**原因**：Verilab 的例子：一个画圆的设计，设计者说"半径为 0 的圆无效，不用测"；但在作者遇到的那个设计里，软件实际上会频繁产生 0 半径，设计者并不知道。Pentium 4 的根因统计里还有 2.8% 的 bug 是 RTL 断言本身写错或被改动破坏，设计者自己的检查也会错。

**怎么用**：听到"这不会发生"，先问"真发生了会怎样、能恢复吗"。只要有可能发生，就仿真验证 DUT 能恢复或安全忽略。设计者断言只作参考，不作为 sign-off 依据。

**相关**：spec-review-five-questions, pentium4-bug-root-cause-where-to-look
