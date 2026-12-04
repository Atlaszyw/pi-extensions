---
name: ral-volatile-rc-mirror-behavior
description: volatile 字段不被 mirror(UVM_CHECK) 比较；对含 RC 字段的寄存器 mirror 会清状态
category: tb
tags: [ral, volatile, mirror, checker]
source: https://foss-fpga-tools.googlesource.com/third_party/Surelog/+/0b7a0c975107f5aad7cf0b2d53d89620fc6416bb/UVM/uvm-1.2/src/reg/uvm_reg_field.svh ; https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf
---

**规则**：(1) `configure()` 时 volatile=1 的字段，compare 默认是 `UVM_NO_CHECK`，`mirror(UVM_CHECK)` 不比较它，DUT 写坏了也不报错。(2) RC/WRC 等读清字段在 READ predict 后 mirror 被清零，对含 RC 字段的寄存器调 `mirror()` 本身会清掉 DUT 状态。(3) W1C 在 read predict 时没有特殊处理。

**原因**：状态寄存器标 volatile 等于关掉检查，需要额外的外部检查（基于引起变化的事件预测）。调试时随手调 mirror 会改 DUT 状态，掩盖或制造 bug。（(1)(2) 已对照 UVM 1.2 源码 `uvm_reg_field.svh` 确认。）

**怎么用**：状态位若能由外部事件推断，建模成 RO 非 volatile，用事件去 predict。只想刷新 mirror 不比较时用 `mirror(status, UVM_NO_CHECK)` 或 backdoor peek。单个字段用 `set_compare(UVM_NO_CHECK)` 精确豁免。
