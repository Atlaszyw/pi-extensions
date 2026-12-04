---
name: monitor-new-object-per-transaction
description: write() 只传句柄：每笔事务 create 新对象，订阅者要改先 clone
category: tb
tags: [uvm, monitor, scoreboard, tlm]
source: https://verificationacademy.com/forums/t/analysis-tlm-fifo-only-gets-latest-trans/36271 ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：monitor 每识别一笔事务就 `type_id::create` 新对象再 `ap.write(t)`；订阅者要改字段必须先 `clone()`。参考模型往外 write 预测事务时同样遵守。

**原因**：`write()` 只传句柄。同一个对象被反复 write，队列/analysis fifo 里所有表项都指向同一个对象，内容全变成最后一笔。一个 port 有多个订阅者时，一个订阅者改了对象，其他订阅者都会看到。Verification Academy 上的案例里，根因是参考模型 write 前忘了 clone。

**怎么用**：scoreboard 里出现"所有期望值都一样"、比对莫名其妙自己通过/失败时，先查 monitor 和 model 是否复用了对象。
