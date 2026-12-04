---
name: sva-bind-checker-modules-by-module-type
description: 断言放独立 checker 模块，按模块类型 bind，不按单个实例
category: coverage
tags: [sva, bind, assertion, checker]
source: https://dvcon-proceedings.org/wp-content/uploads/SW_5A_2_SVA_BindFiles.pdf ; https://dvcon-proceedings.org/wp-content/uploads/Innovative-Uses-of-SystemVerilog-Bind-Statements-within-Formal-Verification.pdf
---

**规则**：白盒断言写在独立的 `xxx_asserts` 模块，在单独的 bindfiles 里写 `bind dut_module xxx_asserts u_chk (.*);` 绑定到模块类型（所有实例），不要只绑某个实例。断言标签用 `ERR_<一句话描述>`，clock/reset 部分用宏统一。检查复位信号 X 的 immediate assert 用 `always @*`，同时捕获复位的上升沿和下降沿。

**原因**：bind 不改 RTL，验证代码与 RTL 分离（Samsung 的论文也在 formal 流程中用它）。按实例绑定，新增实例会漏掉断言。`ERR_` 标签会直接显示在失败信息和波形里，比 `$error` 文本更快定位。只在 `negedge rst_n` 上检查，会漏掉一半 X 错误（Cummings 的 4 种错误中只能抓到 2 种）。

**怎么用**：
```systemverilog
`define ASSERT_CLK_XRST(arg) assert property (@(posedge clk) disable iff (!rst_n) arg)
ERR_FIFO_NOT_EMPTY_WHEN_CNT_GT0: `ASSERT_CLK_XRST(cnt>0 |-> !empty);
```
