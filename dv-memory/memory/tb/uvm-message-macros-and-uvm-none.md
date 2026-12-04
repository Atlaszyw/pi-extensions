---
name: uvm-message-macros-and-uvm-none
description: 消息只用 uvm_info 等宏，昂贵格式化放宏参数里；UVM_NONE 不可过滤要少用
category: tb
tags: [uvm, logging, performance]
source: https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf ; https://doulos.com/knowhow/systemverilog/easy-testbench-speedups
---

**规则**：只用 `` `uvm_info/`uvm_error`` 宏，不直接调 `uvm_report_info()`。`t.sprint()`、`convert2string()` 这类昂贵字符串构造只出现在宏参数里。只有极少数必须打印的消息才用 `UVM_NONE`。

**原因**：宏先判断 verbosity，被过滤时不执行消息参数；直接调函数则先把字符串算完再丢掉。`UVM_NONE` 是唯一无法过滤的级别。回归里调高 verbosity 会显著拉长运行时间并产生巨大日志。

**怎么用**：热路径（每拍执行的 monitor 代码）里要打 debug 信息，先用 `if (uvm_report_enabled(UVM_HIGH))` 包住再组装字符串。

**相关**：debug-targeted-verbosity-not-uvm-full
