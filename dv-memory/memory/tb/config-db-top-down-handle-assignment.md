---
name: config-db-top-down-handle-assignment
description: config_db 只管 tb_top 到顶层组件，往下由父组件在 build 前直接赋句柄
category: tb
tags: [uvm, config-db, build]
source: https://dvcon-proceedings.org/wp-content/uploads/slicing-through-the-uvms-red-tape-a-frustrated-users-survival-guide.pdf ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：tb_top 往 config_db set vif 和顶层 config，由 test/env 取用。env→agent→driver/monitor 由父组件在 create 之后、子组件 build 之前直接赋句柄。子组件保留"config_db 里有特定覆盖就用它"的出口。

**原因**：build 自顶向下执行，父组件 create 子组件后赋值，子组件 build 时就能读到。不需要带通配符的路径；句柄拼写错误编译期暴露，而 config_db 里路径或字段名写错是静默失败。

**怎么用**：
```systemverilog
// agent::build_phase
if (cfg == null && !uvm_config_db#(my_cfg)::get(this, "", "cfg", cfg))
  `uvm_fatal("NOCFG", "agent cfg not provided")
mon = my_mon::type_id::create("mon", this);  mon.cfg = cfg;
if (cfg.is_active == UVM_ACTIVE) begin
  drv = my_drv::type_id::create("drv", this); drv.cfg = cfg;
end
// monitor/driver::build_phase: optional override (e.g. separate error-injection cfg)
if (uvm_config_db#(my_cfg)::get(this, "", "cfg", cfg)) `uvm_info("CFG_OVR", "cfg overridden", UVM_MEDIUM)
if (cfg == null) `uvm_fatal("NOCFG", "")
```
