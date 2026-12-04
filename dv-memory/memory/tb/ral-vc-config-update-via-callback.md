---
name: ral-vc-config-update-via-callback
description: 寄存器写入改变 agent 协议参数时，在 env 里注册 post_predict callback
category: tb
tags: [ral, callback, agent, reuse]
source: https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf
---

**规则**：DUT 寄存器写入改变某 agent 应使用的协议参数（数据宽度、模式）时，由 env（同时持有 regmodel 和 agent config 的那层）定义并注册 `post_predict` callback，在其中调 agent config 的 setter。不在 sequence 里改 agent config，也不让 monitor 自己嗅探总线去改。

**原因**：在 sequence 里改，passive 时失效；monitor 嗅探总线，backdoor 写入时又看不到。callback 由 env 注册，regmodel 和可复用 VC 互不引用，两者封装都保持完整。

**怎么用**：这类 callback 集中放一个文件，由 env import；寄存器值到枚举的转换也在 callback 里做。

**相关**：ral-side-effects-post-predict-on-field
