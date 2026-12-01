# L1 原子 seq 设计

| 规则 | 内容 |
|---|---|
| 粒度 | 每个 agent 的**每种事务类型 × 每种角色**一个。master：发起一种请求；slave：构造一种响应，响应类型（正常、错误、重试）作为 knob |
| knob | 只能是 item 字段名（已有字段或扩展字段）的子集，名字保持一致，另加 `n_items`。**不得包含任何模块状态或场景知识** |
| item 类型 | `<item>_ext`，通过 factory override 生效 |
| master 职责 | 创建和随机化 item，然后交给发起引擎的 `issue()`。**不管理在途窗口，不回收响应**，这些是 ENG 的职责 |
| slave 职责 | 输入是一笔观测到的请求，输出一笔响应。**只由响应服务的决策部分调用**；场景和 L2 都不直接运行它 |
| 复用范围 | 一律为 `Reuse_Scope=agent` |
| 契约 | 没有 Pre/Post，没有资源占用 |

## 写法

```
Seq_ID=cmd_issue_seq Layer=L1 Agents=cmdq Item=cmd_item Role=master
Knobs=n_items:int:1:[1:64];opcode:bit[3:0]:0:[0:9];len:int:1:[1:4096];delay:int:0:[0:32]
Intent=随机化 n_items 条命令并交给 cmdq 发起引擎

Seq_ID=mem_rsp_seq Layer=L1 Agents=dma Item=mem_item Role=slave
Knobs=rsp_delay:int:0:[0:64];rsp_kind:enum:OKAY:{OKAY,SLVERR}
Intent=对一笔观测到的读请求构造一笔响应（由 mem 响应服务调用）
```

## 判断

- 两种请求只是某个字段取值不同，就用同一个 L1 加 knob，不要拆成两个。
- 多实例 agent（`agent[i]`）共用同一个 L1，实例由引擎选择。
- 同一个 agent 既有 master 又有 slave 角色时，两个 L1 都要有。
