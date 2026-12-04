---
name: valid-ready-handshake-only-valid-and-ready
description: 握手只看 VALID && READY，VALID 不依赖 READY，并绑定稳定性断言
category: bugs
tags: [valid-ready, axi, handshake, deadlock, assertion]
source: https://zipcpu.com/formal/2019/04/16/axi-mistakes.html
---

**规则**：接收端判断"事务被接受"只能用 `VALID && READY`，不能再叠加别的条件；不能接收就把 READY 拉低。发送端的 VALID 不能依赖 READY，VALID 拉高后握手完成前不能撤销，payload 在此期间保持不变。同一拍可能同时发生的多个握手（例如 AW 和 B）不要写在 else-if 链里。

**原因**：ZipCPU 称最常见的 AXI bug 是 `if (AWVALID && AWREADY && something_else)`：对端看到 VALID&&READY 就认为事务已完成，本端却没有处理，事务就丢了。作者在 Cyclone-V 上遇到过这类丢事务把系统锁死、只能断电恢复。VALID 等 READY、READY 又等 VALID 则是死锁。

**怎么用**：给每个 valid/ready 接口绑定断言：
```systemverilog
a_hold: assert property (@(posedge clk) disable iff (!rst_n)
  valid && !ready |=> valid && $stable(payload));
```
再加"本地接受条件恒等于 valid && ready"的检查（formal 可证）。激励上必须有随机 backpressure：READY 长时间为低、READY 先于 VALID、背靠背传输。

**相关**：driver-response-needs-consumer-and-id
