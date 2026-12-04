---
name: phase-jump-hard-jump-pitfalls
description: phase jump 是无保护硬跳转；driver/monitor/scoreboard 不要感知 phase
category: tb
tags: [uvm, phase, reset]
source: https://www.doulos.com/media/1287/dvcon-2015-run-time-phasing.pdf ; 通用经验
---

**规则**：尽量不用 phase jump 做中途复位。要用时：只向后跳到 run-time phase，向前只跳到 common phase（如 extract），跳后用 `phase_ended()` 清理组件状态。只有产生激励的代码（test、env、sequence）可感知 phase；driver、monitor、scoreboard 只看状态和复位信号。

**原因**：UVM 1.2 只支持 hard jump。跳出时该 phase 方法及其所有子进程（含从里面启动的 sequence）立即被杀，objection 计数清零，但组件内部状态和握手不恢复。driver 通常在 run_phase 里循环，可能手里握着已被杀掉的 sequence 的 item。同步的其他 domain 不会跟着跳。

**怎么用**：VIP 不要把复位、配置写死在 run-time phase 里，提供独立的 reset/config sequence，由集成者决定在哪里启动。不要覆写 8 个 pre_/post_ phase 方法。

**相关**：reset-aware-components-fork-disable
