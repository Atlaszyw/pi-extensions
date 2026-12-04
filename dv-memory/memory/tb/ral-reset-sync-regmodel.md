---
name: ral-reset-sync-regmodel
description: DUT 中途复位后调 regmodel.reset()，否则 update() 会跳过必要的写
category: tb
tags: [ral, reset, mirror]
source: https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf ; 通用经验
---

**规则**：TB 检测到 DUT 复位（硬或软）时，在复位处理里调 `regmodel.reset()`（软复位用对应 kind），把 mirror 拉回复位值，再重新下发配置。

**原因**：`update()` 只写 desired != mirrored 的寄存器。复位后 mirror 仍是旧值，update 认为"不用写"而跳过，DUT 实际停在复位值，后续检查全部错位，且不报任何错。

**怎么用**：放进统一的 reset 监听组件，同时清空 scoreboard、停掉 sequencer（见 reset-aware-components-fork-disable）。复位后重配置用 `update()` 或显式 `write()`。

**相关**：reset-aware-components-fork-disable
