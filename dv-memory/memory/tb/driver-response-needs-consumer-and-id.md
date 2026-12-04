---
name: driver-response-needs-consumer-and-id
description: driver 回 rsp 就必须有人 get_response，且先 set_id_info，否则溢出或挂死
category: tb
tags: [uvm, driver, sequence, ral]
source: 通用经验
---

**规则**：driver 用 `item_done(rsp)` 或 `put_response(rsp)` 回响应时，sequence 必须对应 `get_response()`，或启用 `use_response_handler`。回送前必须 `rsp.set_id_info(req)`。流水线协议用 `get()` + 稍后 `put_response()`，或 `item_done()` 不带 rsp。

**原因**：sequence 的响应队列有深度上限（默认 8），没人取会报 "Response queue overflow, response is dropped"，RAL adapter 场景尤其常见，因为 adapter 不取响应。rsp 缺 id 信息就无法路由回发起的 sequence，`get_response` 永远阻塞，表现为挂死。

**怎么用**：看到 response overflow，先查 driver 是否回了 rsp 而上层不收。RAL 场景下总线不需要响应就让 driver 不回，adapter 设 `provides_responses = 0`。
