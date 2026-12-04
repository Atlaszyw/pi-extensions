---
name: debug-sim-synth-lec-same-design
description: 仿真、综合、LEC 必须看同一份设计，禁用 full_case/parallel_case
category: debug
tags: [debug, synthesis, lec, full_case, parallel_case, ifdef]
source: "full_case parallel_case", the Evil Twins of Verilog Synthesis, SNUG 1999 ; https://dvcon-proceedings.org/wp-content/uploads/gatelevel-simulations-continuing-value-in-functional-simulation.pdf ; https://documentation-service.arm.com/static/5ed106a8ca06a95ce53f8966
---

**规则**：不依赖 `// synopsys full_case parallel_case` 这类注释指令（改用带仿真检查的 `unique`/`priority`）。仿真、综合、LEC 使用的 define 集合必须一致，并检查 `ifdef SYN` 分支里的连接性。LEC 的报告里要写明使用的 X 比较模式。

**原因**：full_case/parallel_case 只影响综合、不影响仿真，在 case 并非真正 full/parallel 时会造成仿真与综合行为不一致；"总是让电路更小更快"是个误区（Cummings 论文专门驳斥）。ADI 的 GLS 经验：LEC 没有用上仿真时的全部 define，`ifdef SYN` 分支漏了部分连接，直到门级仿真才发现。ARM 论文指出等价检查默认把 X 当 don't-care，会漏掉与 X 语义有关的差异，需要把等价检查配置成对 X 敏感。

**怎么用**：lint 规则禁止 full_case/parallel_case 注释；回归脚本把仿真用的 define 清单导出，与综合和 LEC 的脚本对齐。

**相关**：debug-x-optimism-if-case-rtl-pass-netlist-fail
