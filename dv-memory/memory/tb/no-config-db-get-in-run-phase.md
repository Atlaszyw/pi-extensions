---
name: no-config-db-get-in-run-phase
description: run 阶段别反复 get config，共享 config 句柄；sequence 里 get 用 sequencer
category: tb
tags: [uvm, config-db, sequence, performance]
source: https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ; https://blogs.sw.siemens.com/verificationhorizons/2016/10/07/debugging-my-uvm-factory-and-uvm-config/
---

**规则**：config_db 的 set/get 只在 build 阶段用。运行时要感知配置变化，就让各组件共享同一个 config 对象句柄（改字段立即可见，需要通知时在对象里放 `uvm_event`），不要在时钟循环里 get。sequence 里要 get 时，context 用 `get_sequencer()`，不用 null。

**原因**：config_db 访问代价高，放进时钟循环显著拖慢仿真。sequence 不在组件层次里，用 null 作 context 会碰到通配符和优先级陷阱（见 config-db-scope-and-priority-traps）。

**怎么用**：`uvm_config_db#(T)::get(get_sequencer(), "", "knob", v)`。确实要监听 DB 变更时用 `wait_modified()`，放在单独 fork 的线程里。

**相关**：config-db-scope-and-priority-traps
