---
name: debug-x-optimism-if-case-rtl-pass-netlist-fail
description: if/case 的 X-optimism 让 RTL 仿真通过、网表失败，查控制路径
category: debug
tags: [debug, x-optimism, synthesis, rtl-review, case]
source: https://documentation-service.arm.com/static/5ed106a8ca06a95ce53f8966 ; https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf
---

**规则**：读 RTL 时记住：`if (X)` 走 else 分支；`case (X)` 不匹配任何 2-state 分支，没有 default 时输出保持旧值。所以 `else if (en) cnt <= nxt;` 在 `en` 为 X 时什么都不做，RTL 看起来正常，而真实硬件里 `en` 必然是 0 或 1，行为可能完全不同。

**原因**：X 在综合里是 don't-care，在仿真里是 unknown，而 if/case 只走一条路径。ARM 论文的例子：RTL 穷举仿真全部通过，但两个 X 赋值作为 don't-care 综合后有 4 种可能的网表，其中 2 种让输出 o2 恒为 0（toggle 测试会失败）。可达的 don't-care 只能算 don't-know，除非能证明不可达。

**怎么用**：review 时重点看控制路径（使能、选择、FSM 次态）上可能为 X 的 if/case。编码上：case 覆盖所有可达的 2-state 值；default 里赋 X 可在仿真中暴露遗漏，但只在该分支确实不可达时才安全，可达的 don't-care 要改赋确定值；关键 mux 用三目运算符：条件为 X 时，两个操作数不同的位输出 X（相同的位照常输出），比 if/case 更容易把 X 暴露出来。配合 Xprop 仿真和等价检查的 X 模式使用。

**相关**：debug-xprop-in-regression-drive-x-when-invalid, debug-sim-synth-lec-same-design
