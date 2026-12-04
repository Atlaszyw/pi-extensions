---
name: factory-override-before-create
description: override 必须在 create 之前设；参数化类类型对不上会静默回退基类
category: tb
tags: [uvm, factory, debug]
source: https://blogs.sw.siemens.com/verificationhorizons/2016/10/07/debugging-my-uvm-factory-and-uvm-config/ ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：要被替换的对象一律 `type_id::create`。组件 override 放在 test 的 build_phase、create env 之前；sequence item 的 override 可放 end_of_elaboration 或 start_of_simulation。参数化类的 override 要对**完全相同的特化类型**调 `get_type()`，并在 run 开始时自检实际创建出的类型。

**原因**：直接 `new()` 绕过 factory。override 设晚了不报错，只是不生效。参数化类用 `uvm_component_param_utils` 注册时没有字符串名，`factory.print()` 显示 `<unknown>`。特化参数对不上（如 `#(UINT32 BITWIDTH)` 与 `#(BITWIDTH)`）时 UVM 不报错，直接回退基类，表现为覆盖率缺口或流量密度不对。

**怎么用**：怀疑 override 没生效，在 end_of_elaboration 调 `uvm_top.print_topology()`，并打印关键对象的 `$typename`。`uvm_sequencer`、TLM fifo、`uvm_reg_predictor` 这类永远不会被扩展的类可以直接 new。
