# L0 item 设计：盘点 → 归组 → 补足 → 约束

## 字段分组（每个字段只属于一组）

| 组 | 用途 | rand | 规则 |
|---|---|---|---|
| PROTO | 协议字段：地址、命令、长度、数据、属性、通道选择 | 是（slave 侧采样得到的请求字段除外） | `c_<f>_legal` 为硬约束，`c_<f>_dist` 为 soft 约束 |
| TIMING | 时序字段：发起前延迟、拍间空闲、保持周期、ready/valid 插空、响应额外时延 | 是 | 范围**必须含 0**（背靠背）；协议最小值写在 Driver_Req 中 |
| CTRL | 控制字段：`need_rsp`、`txn_id`/tag、`rsp_of` | 部分 | `txn_id` 由引擎分配，不随机 |
| RSP | 响应字段：响应数据、状态、响应类型 | slave 侧是 | slave 侧同样需要合法约束和 dist；master 侧由 driver 回填，`Rand=n` |
| INJECT | 注入字段：`err_kind` 枚举（含 NONE）、损坏掩码、违例类型 | 是 | 见 inject-fields.md |
| OBS | 观测字段：实际发起/完成时间、实际时延、所处阶段 | 否 | 只由 driver/monitor 写入，不参与比较 |

归组以语义为准，不看字段名：

- 生成器产生的 `channel`/`kind` 字段如果用来区分 req/rsp，归 CTRL；如果用来选择 DUT 的某个通道，归 PROTO。
- 延迟配置如果不是 rand 字段，而是配置结构体或配置对象，仍然归 TIMING，并在 Notes 中写明它通过什么途径被设置。

## 约束三层

1. **合法**（`c_<f>_legal`，硬约束）：来自 RTL 或协议。
2. **默认分布**（`c_<f>_dist`，soft 约束）：对边界加权（0、最大值、2 的幂边界），对常见值加权。
3. **上层收窄**（`randomize() with`）：来自 L1 knob 或 profile，**只能收窄**合法范围。需要越出合法范围时，只能通过 INJECT 字段实现。

## 示例：master 侧（命令接口，已有字段 + 扩展）

```
已有：cmd_item { rand bit[3:0] opcode; rand bit[15:0] len; rand int delay; }
扩展：cmd_item_ext extends cmd_item
  CTRL   txn_id     (n)   引擎分配
  INJECT err_kind   {NONE, BAD_PARITY}  NONE:=100   Paired_Legal BAD_PARITY->c_parity_legal
  OBS    t_issue    (n)   driver 打时间戳
  c_opcode_legal { opcode inside {[0:9]}; }      // RTL 译码表 0..9
  c_opcode_dist  { opcode dist {0:=5, [1:8]:/80, 9:=15}; }
  c_len_legal    { len inside {[1:4096]}; }      // RTL 参数 MAX_LEN
  c_delay_dist   { delay dist {0:=40, [1:4]:/40, [5:32]:/20}; }
```

## 示例：slave 侧（存储读响应）

```
已有：mem_item { bit[31:0] addr; rand bit[63:0] rdata; rand int rsp_delay; }
  addr       PROTO   Rand=n   captured from DUT request
  rdata      RSP     Rand=y   c_rdata_legal 全空间；dist 由服务的数据源策略决定
  rsp_delay  TIMING  Rand=y   [0:64]，表示在协议最小 1 拍之上的额外拍数；0 与 64 加权
扩展：
  CTRL   txn_id    服务分配，用于关联请求
  RSP    rsp_kind  {OKAY, SLVERR}，默认 OKAY:=100（协议允许的错误响应属于 RSP，不属于 INJECT）
  OBS    t_req, t_rsp
```

## 示例：stream 侧

```
已有：pkt_item { rand byte data[]; rand int gap; }
  data   PROTO   c_data_legal { data.size() inside {[1:256]}; }  dist 对 1、256 加权
  gap    TIMING  [0:16]
扩展：
  INJECT err_kind {NONE, DROP_LAST, EARLY_EOP}  Paired_Legal 各自写明要关闭的约束
  OBS    t_sop, t_eop
```

## 对 driver/monitor 的需求（Driver_Req）

TIMING、CTRL、INJECT、OBS 字段必须填写。可以这样写：

- `existing`：读过 driver 源码，确认该语义已经实现；
- "driver 在 `delay` 拍后拉高 valid"；
- "BAD_PARITY 时 driver 翻转校验位；建议用 callback 实现"；
- "monitor 在 valid&&ready 时写 `t_issue`"。
