# E-RESP：响应服务（slave，单接口）

## 结构

```
receive  ← monitor/driver 回传观测到的请求（slave 模式下由 sequencer 的请求通道或 analysis port 送入）
schedule ← 维护待响应队列，按策略决定"何时响应、先响应哪一笔"
decide   ← 按策略决定响应内容和类型，调用 slave L1 原子 seq 构造响应
```

服务由 base vseq 启动一次，然后常驻。场景只通过 `POLICY <service> preset=… | knob=…` 改变它的行为。

## 策略 knob（按需选用，名字写进 Policies）

| knob | 示例范围 | 重点 dist |
|---|---|---|
| `latency` / `<item 的 TIMING 字段>` | [0:64] | 0、最大值、略大于 DUT 超时门限的值 |
| `order` | {IN, OOO} | IN 为主 |
| `ooo_window` | [1:8] | 1、最大值 |
| `bp_mode` | {NONE, RANDOM, BURST, STUCK} | NONE、BURST |
| `bp_ready_delay` | [0:64] | 0、64 |
| `rsp_kind_rate` | 错误响应比例 0..100 | 0 |
| `data_src` | {RANDOM, MEMORY_MODEL, PROGRAMMED} | MEMORY_MODEL |
| `err_kind` | 对应 item 的 INJECT 字段，作为注入通道 | NONE |

## 注入通道

- `item:<Item>.<INJECT 字段>`：决策部分按错误率选择违例；
- 协议允许的错误响应（SLVERR 等）属于 RSP 取值，不需要注入通道，但错误 profile 需要它。

## 与数据内容的关系

描述符、读数据这类内容由 `data_src` 决定。数据内容错误的场景（例如非法 opcode）通过 `data_src=PROGRAMMED`，或者对数据字段做约束收窄来实现，不需要协议注入。

## 示例

```
Infra_ID=mem_svc Kind=service Entry=E-RESP Interfaces=dma
Policies=rsp_delay:[0:64]:0 and 64 weighted;order:{IN,OOO}:IN;ooo_window:[1:8]:1;data_src:{RANDOM,MEMORY_MODEL,PROGRAMMED}:MEMORY_MODEL
Injection_Channels=item:mem_item.err_kind
Uses_L1=mem_rsp_seq
```
