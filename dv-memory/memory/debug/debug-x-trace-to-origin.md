---
name: debug-x-trace-to-origin
description: 数据上出现 X 要追到产生点，按固定清单排查常见 X 源
category: debug
tags: [debug, x-propagation, reset, memory]
source: https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf ; https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html
---

**规则**：数据总线上出现 X 时，沿驱动链往回追到 X 的产生点，不要在观察点补丁。常见源头：未复位或未初始化的寄存器、读了没写过的存储器、case 没有 default 或没覆盖全、多驱动、未驱动的信号、越界访问、显式的 X 赋值、掉电域的 corruption。

**原因**：X 是在别处产生的，很多是在 TB 不比较数据的周期里产生，直到被采样时才暴露；回头看 X 出现的位置没有帮助。

**怎么用**：先判断这个 X 是不是"合法的 X"（例如 valid 为低时的 data），只有会被采样使用的 X 才需要追。用波形工具的 trace-X 功能往回走。门级仿真里还要先分辨是真 X，还是 X-pessimism 造成的假 X。

**相关**：debug-gls-x-real-or-pessimism-sdf-annotated, debug-x-optimism-if-case-rtl-pass-netlist-fail
