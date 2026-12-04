---
name: config-object-single-get
description: 配置打包成 config object，每组件只 get 一次；禁散值和前导 "*"
category: tb
tags: [uvm, config-db, performance]
source: https://blogs.sw.siemens.com/verificationhorizons/2020/05/07/uvm-configuration-db-guidelines/ ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：agent/env 的所有配置项（is_active、地址、开关、vif、子 config 句柄）放进 `uvm_object` 派生的 config 类，字段声明 `rand`。组件在 build_phase 只 get 一次 config 句柄，之后直接读对象字段，不要再拷成局部变量。

**原因**：config_db 按字符串查找，带通配符时更慢，前导 `"*"` 匹配最差。Siemens 博客案例：memory 组件用通配符 set 散值，build_phase 耗时 24 小时，run 不到 1 小时。读 config object 字段比再访问一次 DB 快得多。字段拷成局部变量后数据存两处，会出现不同步。

**怎么用**：build/elaboration 异常慢时先 profile config_db。全局共享数据（如 regmodel 句柄）放进 global config 对象，由 env config 引用。直接从 uvm_component 派生的类可以不调 `super.build_phase()` 以省掉 `apply_config_settings()`（前提是不依赖 field macro 自动配置）。
