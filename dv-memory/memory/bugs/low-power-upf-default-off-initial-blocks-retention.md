---
name: low-power-upf-default-off-initial-blocks-retention
description: 低功耗仿真大面积 X：UPF 2.0 默认断电、initial 不重跑、retention 缺失
category: bugs
tags: [low-power, upf, power-aware, retention, isolation]
source: https://dvcon-proceedings.org/wp-content/uploads/debug-challenges-in-low-power-design-and-verification.pdf
---

**规则**：power-aware 仿真出现大面积 X 时依次检查：(1) 从 UPF 1.0 迁到 2.0 后 supply 默认 OFF，没有用 `supply_on` 显式打开的供电网（含 ground）会让相关域整体处于 CORRUPT；(2) 靠 `initial` 块初始化的寄存器和 ROM（`$readmemh`），掉电再上电后 initial 不会自动重跑，需要仿真器的重新求值设置或改用 retention；(3) 需要保持状态的寄存器是否在 UPF 里指定了 retention，以及 save/restore 控制；(4) 域边界上 isolation 和 level shifter 是否齐全、是否多出背靠背的 isolation。

**原因**：这些问题在普通 RTL 仿真中都不存在，只在 power-aware 仿真或硅上出现。没有 retention 的计数器断电后会一直是 X。

**怎么用**：在跨电源域的信号上加运行时检查（缺失或错误的 isolation 会让断电域的 X 漏到有电域）；看仿真器的电源状态消息，确认目标域确实 powered down；对 power state 的合法和非法迁移做覆盖。只断言"上电后正常工作"而不检查"断电期间确实 corrupt"，等于没验证关断。
