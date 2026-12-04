---
name: sva-disable-iff-for-reset-check-reset-separately
description: 复位用 disable iff 终止线程，不写进前件；复位行为另外检查
category: coverage
tags: [sva, reset, disable-iff, async-reset]
source: https://dvcon-proceedings.org/wp-content/uploads/asynchronous-behaviors-meet-their-match-with-systemverilog-assertions.pdf ; IEEE 1800-2017 §16.12 ; 通用经验
---

**规则**：同步断言统一写 `@(posedge clk) disable iff (!rst_n)`（用宏固化），不要写 `!rst && a |=> b`。要检查"异步复位后 Q==0"，不要用普通的复位上升沿前件：用 `@(posedge clk) !rst_n |-> q==0`，或把检查放到 program/expect 中的 immediate assert。

**原因**：复位写在前件里只能阻止新线程启动，已在跑的线程照样误报。`@(posedge rst) rst |-> q==0` 永远空成功，因为 preponed 采样到的 rst 还是 0；把前件改成 1 也没用，采到的 q 是复位前的旧值。disable iff 的条件不按采样值求值（见 IEEE 1800-2017 §16.12），写异步复位断言时要结合这一点。

**怎么用**：复位释放后的第一拍，`$past()` 取到的是复位期间的值，计数器类断言（`cnt == $past(cnt)+1`）要另加一拍保护。

**相关**：sva-vacuity-pair-assert-with-antecedent-cover
