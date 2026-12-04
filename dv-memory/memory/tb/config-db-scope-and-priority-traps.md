---
name: config-db-scope-and-priority-traps
description: config_db 的 context 一律传 this、通配符放末尾；set 了却拿到别的值先开 TRACE
category: tb
tags: [uvm, config-db, debug]
source: https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ; https://blogs.sw.siemens.com/verificationhorizons/2020/05/07/uvm-configuration-db-guidelines/
---

**规则**：组件内部 set/get 第一个参数传 `this`；只有在 module（tb_top）里、`run_test` 之前 set 才传 `null`。通配符只放路径末尾（如 `"agt*"`），不用前导 `"*"`。

**原因**：(1) 组件里用 `set(null, "*.m_seqr", ...)` 等同于从 module 设置，插到优先级队列最前，压过其他所有 set。(2) build 阶段"离根近的 set 赢"，build 之后变成"最后一次 set 赢"。(3) `get(null, "*.m_seqr", ...)` 带通配符的查找实际不工作，要先 `uvm_top.find()` 取到组件，再用全名 get。(4) 前导通配符大幅增加匹配开销。

**怎么用**：明明 set 了却拿到别的值，用 `+UVM_CONFIG_DB_TRACE` 看所有 set/get 的顺序和 context。

**相关**：config-object-single-get, config-db-top-down-handle-assignment
