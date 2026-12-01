# 注入字段与合法约束成对设计

## 什么时候用 INJECT

| 错误来源 | 用什么 |
|---|---|
| 违反协议或违反合法约束：校验位错、非法长度、valid 期间撤销、违例握手、不响应 | **INJECT** + `Paired_Legal` |
| 协议允许的错误响应：SLVERR、NACK、retry | **RSP** 字段的一个取值，默认 dist 偏向正常响应 |
| 数据内容在语义上非法，但传输合法：非法 opcode、越界描述符 | **PROTO/RSP 的合法范围覆盖整个编码空间**，由 profile 收窄到非法值 |
| 对端有状态的违例：done 早于 idle、idle 抖动 | 对端模型的策略 knob，只在错误 profile 中打开（阶段 3） |

## 成对设计

```
INJECT err_kind  enum {NONE, BAD_LEN, BAD_PARITY}
  Range        {NONE,BAD_LEN,BAD_PARITY}
  Default_Dist c_err_kind_dist: NONE:=100 (soft)
  Paired_Legal BAD_LEN->c_len_legal;BAD_PARITY->c_parity_legal
  Driver_Req   BAD_PARITY: driver 翻转校验位；BAD_LEN: 按 len 驱动，不做截断
```

上层的使用方式：

```
item.c_len_legal.constraint_mode(0);   // 由 Paired_Legal 指出
item.randomize() with { err_kind == BAD_LEN; len > MAX_LEN; };
```

规则：

- 必须包含 `NONE`（掩码类字段为 0），默认权重 100%；
- 每个非 NONE 取值都要写出它需要关闭的合法约束；只需要 driver 动作、不需要关闭任何约束的取值写 `->none`；
- 合法约束本身不引用 INJECT 字段。
