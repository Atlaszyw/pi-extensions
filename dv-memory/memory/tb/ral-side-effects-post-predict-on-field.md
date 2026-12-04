---
name: ral-side-effects-post-predict-on-field
description: 寄存器副作用用 post_predict callback 注册到 field，别用 post_write
category: tb
tags: [ral, callback, uvm]
source: https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf ; https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf
---

**规则**：字段联动（trigger 写使 buffer 生效、写某字段改变另一字段等）在 `uvm_reg_cbs::post_predict` 里实现，用 `uvm_reg_field_cb::add(field, cb)` **注册到 field**，不是 register。不要把联动写在派生类的 `pre_write`/`post_write` hook 里。字段自己的 post_predict 里不要再 predict 它自己。

**原因**：`pre/post_write`、`pre/post_read` 只在经模型 API 主动访问时调用，passive 场景（monitor + predictor）和 backdoor 都不触发。`post_predict` 在任何被观测到的访问后由 `uvm_reg_field::predict` 调用，只走 field 的 predict 路径，注册到 register 上等于永不调用。自己 predict 自己会递归。

**怎么用**：callback 里先判断 `if (kind == UVM_PREDICT_WRITE)`，再调**另一个**字段的 `predict()`。预定义 access policy 不够用（read-to-reset、write-key-to-set）时写自定义 policy。
