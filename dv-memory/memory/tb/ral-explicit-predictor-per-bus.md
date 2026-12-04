---
name: ral-explicit-predictor-per-bus
description: RAL 关 auto_predict，每条能访问寄存器的总线各挂一个 predictor
category: tb
tags: [ral, predictor, uvm]
source: https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf ; https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf
---

**规则**：`set_auto_predict(0)`，由 bus monitor 的 analysis port 驱动 `uvm_reg_predictor`。寄存器可从多个接口访问（多个 map）时，每条总线各挂一个 predictor，绑定各自的 map。

**原因**：auto predict 只看得到经寄存器模型 API 发起的访问，看不到直接跑总线 sequence、其他 master（CPU 固件、DMA）的访问，也看不到 passive 场景下的访问，mirror 悄悄漂移。显式 predictor 漏连 monitor 时 mirror 永不更新，`mirror(UVM_CHECK)` 报 "read=… mirrored=0"。

**怎么用**：
```systemverilog
regmodel.default_map.set_sequencer(bus_agt.sqr, reg_adapter);
regmodel.default_map.set_auto_predict(0);
reg_predictor.map     = regmodel.default_map;
reg_predictor.adapter = reg_adapter;
bus_agt.mon.ap.connect(reg_predictor.bus_in);   // forgetting this = mirror never updates
```
passive 模式下 agent 没有 sequencer，跳过 `set_sequencer`，predictor 照样连接。
