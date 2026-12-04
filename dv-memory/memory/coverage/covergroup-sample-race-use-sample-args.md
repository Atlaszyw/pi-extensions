---
name: covergroup-sample-race-use-sample-args
description: sample() 读调用时刻的值，用 with function sample 传参防竞争
category: coverage
tags: [covergroup, sample, race, sampled-value]
source: https://verificationacademy.com/forums/t/coverage-sampling-race-condition/30154
---

**规则**：用 `with function sample(...)` 把值作为参数传入，或让 coverpoint 读 clocking block 的采样值或 `$sampled()`。不要在时钟沿的 always 块或断言 action block 里直接 sample 共享信号。

**原因**：在 `@(posedge clk)` 同一时刻调用 sample()，被采信号可能已被同一沿的 NBA 更新，采到"下一拍的值"。断言 action block 里调用 sample() 时，断言用 preponed 采样值而 covergroup 用当前值，两者不一致。

**怎么用**：
```systemverilog
covergroup cg with function sample(logic [3:0] op, logic err);
  cp_op : coverpoint op; cp_err : coverpoint err;
endgroup
cover property (@(posedge clk) $rose(req) ##0 (1, cg_i.sample(op, err)));
```
class 环境里最好在 monitor 组装好事务后对事务对象调用 sample，不要去读接口信号。
