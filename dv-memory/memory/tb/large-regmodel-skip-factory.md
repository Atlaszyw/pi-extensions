---
name: large-regmodel-skip-factory
description: 上万字段的寄存器模型让生成器可选 new() 直接构造，不走 factory
category: tb
tags: [ral, performance, factory]
source: https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf
---

**规则**：SoC 级寄存器模型上万字段时，寄存器生成器应提供"用 `new()` 直接构造、不注册 factory"的选项。

**原因**：寄存器模型由文档生成，本来就不会被 override。走 factory 会多生成几千个静态 proxy 类，拉长静态初始化，每次 create 还要查 override 表。有项目 14k 字段、7k 寄存器，复杂顶层用例只访问不到 500 个字段，却要为全部寄存器付出加载和构造开销。`lock_model()` 之后不能再加寄存器，"按需创建"走不通。

**怎么用**：SoC 级仿真启动明显变慢时，对比带模型与不带模型的 elaboration 和 build 时间。去掉 factory 唯一的损失是 `get_type_name()`，实际只在打印模型时用。
