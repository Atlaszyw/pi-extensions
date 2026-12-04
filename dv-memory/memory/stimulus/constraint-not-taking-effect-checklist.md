---
name: constraint-not-taking-effect-checklist
description: 约束没生效：inline 名字解析、同名遮蔽、new 里 randomize
category: stimulus
tags: [constraint, inline, local, debug]
source: https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ; IEEE 1800-2017 §8.7、§18.6.1
---

**规则**：(1) inline 约束引用调用方变量必须加 `local::`，如 `t.randomize() with { addr == local::addr; }`；(2) 子类只加约束，不重新声明父类已有的 rand 字段；(3) 不要在 `new()` 里调用 `this.randomize()`。

**原因**：inline 约束里不带限定的名字先在被随机对象内部解析，`t.randomize() with {t.addr == addr;}` 实际是 t.addr == t.addr，恒真，sequence 的地址没传进去。子类重声明同名字段会产生两个变量，父类约束只作用于 `super.a`。`randomize()` 是虚方法，在构造函数里调用虚方法是合法的 SV，会分派到子类；但这时子类自己的成员还没初始化（要等基类 new() 返回后才初始化），基类 new() 里的 randomize 会拿未初始化的子类成员求解，随机出的子类字段随后还会被初始化覆盖。这几种情况都不报错。

**怎么用**：约束"没生效"时按顺序排查：inline 名字解析、同名遮蔽、soft 被覆盖、`constraint_mode` 被关。`uvm_do_with` 或 `randomize() with` 的 inline 约束里引用调用方（sequence）自己的字段时，一律写 `local::`。

**相关**：soft-constraint-needs-disable-soft, fatal-on-failed-get-randomize-cast
