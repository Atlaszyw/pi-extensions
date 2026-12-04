---
name: red-flag-only-directed-or-happy-path
description: 只有定向测试或只走正常路径，直接认定验证不完整
category: process
tags: [red-flag, error-injection, microcode, coverage-feedback]
source: https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ; https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：一个模块只有定向测试，或测试只走正常路径（没有错误注入、没有中途复位、没有背压和并发、没有异常路径）时，直接认定验证不完整。评审测试集时统计正常、异常、错误注入、复位中断各类场景的比例，异常类为零就是红旗。

**原因**：Verilab 的原话："A verification effort that does not do error injection is quite simply incomplete"。Pentium 4 的测试集运行后 microcode 路径覆盖不到 10%，分析发现测试作者为了省仿真时间预先设好了页表和描述符，绕开了耗时的缺页和 A/D bit assist，大量内存相关故障和 assist 路径从未执行；修改测试去走这些路径后，在从未测过的逻辑里发现了好几个 bug。

**怎么用**：不要假设指定条件被命中了，用覆盖反馈证明；"只走正常路径"的测试集补上错误注入、中途复位、背压和并发。

**相关**：directed-random-for-rare-corners, what-if-checklist-illegal-repeat-concurrent
