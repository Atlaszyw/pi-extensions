---
name: debug-gls-x-real-or-pessimism-sdf-annotated
description: GLS 出现 X 先判真假，再确认 SDF 确实反标上了
category: debug
tags: [debug, gls, x-pessimism, sdf]
source: https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf ; 通用经验
---

**规则**：GLS 出现 X 时，先判断是 X-pessimism（例如 mux 的 sel 为 X 而两个数据输入都是 1，网表里输出仍为 X），还是 RTL X-optimism 掩盖的真 bug。GLS 与 RTL 结果不一致时，先确认 SDF 确实反标成功（检查日志里的 annotation 统计和 warning），再去怀疑设计。

**原因**：网表仿真会产生硬件里不存在的 X（reconvergent 的 X 丢失了相关性）；RTL 则把 X 吃掉。两边都有失真，RTL/GLS 差异里哪些是真问题要逐个判断。SDF 没反标上的 GLS 等于零延迟仿真，结论没有意义。

**怎么用**：先跑零延迟或 unit-delay 网表排除功能问题，再跑带 SDF 的时序仿真。X-pessimism 的 X 找到源头寄存器，用初始化或局部修改消除，不要全局关掉 X 检查。

**相关**：debug-x-trace-to-origin, debug-gls-add-targeted-checks
