---
name: fatal-on-failed-get-randomize-cast
description: get vif/config 失败报 fatal；randomize/$cast 用 if 检查，别塞进 assert
category: tb
tags: [uvm, randomize, lint]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：`config_db::get` 取 vif/config 失败报 `uvm_fatal`，不要只报 error。`randomize()` 和 `$cast()` 写成 `if (!...) `uvm_fatal`，不要写 `assert(obj.randomize())`。

**原因**：只报 error 则仿真继续，之后在 null 句柄处崩溃，离根因更远。约束冲突时 randomize 默认不打印，变量保持旧值，结果一直在发同一笔事务。放在 assert 里的 randomize，一旦有人为"提速"关断言，就根本不会被调用，是静默的致命 bug。

**怎么用**：写进 lint 规则和评审清单；回归打开仿真器"randomize 失败即停"的开关。
