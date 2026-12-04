---
name: fatal-on-failed-get-randomize-cast
description: get vif/config 失败报 fatal；randomize/$cast 用 if 检查，别塞进 assert
category: tb
tags: [config-db, randomize, cast, fatal, lint]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ; https://verificationacademy.com/forums/t/should-item-sequence-randomize-be-wrapped-in-an-assert-or-if/35649
---

**规则**：`config_db::get` 取 vif/config 失败报 `uvm_fatal`，不要只报 error。`randomize()`（含 `std::randomize()`）和 `$cast()` 写成 ``if (!obj.randomize()) `uvm_fatal(...)``，不要写 `assert(obj.randomize())`，也不要 void cast 吞掉返回值。对新建对象调用 `randomize(b)` 之前，先完整 `randomize()` 一次。

**原因**：只报 error 则仿真继续，之后在 null 句柄处崩溃，离根因更远。randomize 全有或全无，失败时不更新任何变量并返回 0，约束冲突默认也不打印；不检查就静默沿用旧值，结果一直在发同一笔事务。包在 immediate assert 里更糟：用 `$assertoff` 或仿真选项关掉断言后，assert 内的表达式不求值，randomize() 根本不被调用，是静默的致命 bug。`randomize(b)` 只随机 b，但所有约束仍生效，其余变量以当前值（常为初值 0）参与求解，比如 `b < a` 而 a 为 0 就必然失败。

**怎么用**：写进 lint 规则和评审清单：grep `assert(.*randomize` 和 `void'(.*randomize`，全部改成 if；回归打开仿真器"randomize 失败即停"的开关。"只随机一个字段却失败"时，先打印其余变量的当前值，再查它们参与了哪些约束。

**相关**：constraint-not-taking-effect-checklist, config-object-single-get
