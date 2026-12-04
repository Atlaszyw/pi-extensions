---
name: config-object-single-get
description: 配置打包成 config object，build 时只 get 一次，运行时共享句柄不再 get
category: tb
tags: [config-db, config-object, performance, run-phase]
source: https://blogs.sw.siemens.com/verificationhorizons/2020/05/07/uvm-configuration-db-guidelines/ ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ; https://blogs.sw.siemens.com/verificationhorizons/2016/10/07/debugging-my-uvm-factory-and-uvm-config/
---

**规则**：agent/env 的所有配置项（is_active、地址、开关、vif、子 config 句柄）放进 `uvm_object` 派生的 config 类，字段声明 `rand`，不 set 散值，也不用前导 `"*"`。config_db 的 set/get 只在 build 阶段用：组件在 build_phase 只 get 一次 config 句柄，之后直接读对象字段，不要再拷成局部变量，更不要在时钟循环里 get。运行时要感知配置变化，就让各组件共享同一个 config 对象句柄（改字段立即可见，需要通知时在对象里放 `uvm_event`）。

**原因**：config_db 按字符串查找，带通配符时更慢，前导 `"*"` 匹配最差。Siemens 博客案例：memory 组件用通配符 set 散值，build_phase 耗时 24 小时，run 不到 1 小时。读 config object 字段比再访问一次 DB 快得多，放进时钟循环会显著拖慢仿真。字段拷成局部变量后数据存两处，会出现不同步。

**怎么用**：build/elaboration 异常慢时先 profile config_db。全局共享数据（如 regmodel 句柄）放进 global config 对象，由 env config 引用。sequence 不在组件层次里，要 get 时 context 用 `get_sequencer()`，不用 null（会碰到通配符和优先级陷阱）：`uvm_config_db#(T)::get(get_sequencer(), "", "knob", v)`。确实要监听 DB 变更时用 `wait_modified()`，放在单独 fork 的线程里。直接从 uvm_component 派生的类可以不调 `super.build_phase()` 以省掉 `apply_config_settings()`（前提是不依赖 field macro 自动配置）。

**相关**：config-db-scope-and-priority-traps, config-db-top-down-handle-assignment
