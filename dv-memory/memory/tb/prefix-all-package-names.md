---
name: prefix-all-package-names
description: package 里的 class/宏/enum 字面量全加 VC 前缀，防 SoC 级同名冲突
category: tb
tags: [uvm, reuse, naming]
source: https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf
---

**规则**：class、typedef、常量、宏和 enum 字面量一律加组件前缀，如 `AXI_IDLE`、`axi_cfg_t`、`` `AXI_ADDR_W``。不要用 `` `BUS_WIDTH``、`IDLE` 这类通用名。

**原因**：block 级只 import 一两个 package，不出问题。SoC 级几十个 package 用 `import *` 进同一作用域，即使类型名不同，同名 enum 字面量也会冲突；宏是全局的，更躲不掉。

**怎么用**：评审时 grep package 里的 enum 字面量和 `` `define``，没有前缀的打回。
