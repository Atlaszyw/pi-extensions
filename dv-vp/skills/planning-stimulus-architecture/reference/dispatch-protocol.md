# 派发协议

## 阶段与所有者

| 阶段 | skill | 写入 | 层所有权（R7） |
|---|---|---|---|
| 1 | classifying-stimulus-needs | stim_plan（分类列） | — |
| 2 | designing-transaction-layer | stim_items、seqlib L1 | L0、L1 |
| 3 | designing-stimulus-infrastructure | stim_infra、seqlib ENG | ENG、横切 |
| 4 | designing-sequence-library | seqlib L2、stim_ops_map | L2 |
| 5 | composing-scenarios | stim_compose、stim_scenarios、stim_plan（映射列） | L3、L4、L5 |
| 6 | auditing-stimulus-plan | 只读 | — |

工具按 `--as-stage` 校验所有权，越权写入会被拒绝。

## 派发一句话

```
读取 /abs/path/stim/dispatch_stage<N>.md 并照做。
```

重派时在这句话后面附上两样东西：lint 的原始输出（不删减）和你审报告时发现的问题（逐条列出）。不写建议的修法；修法由该阶段的 skill 决定。

## 重派上限

同一阶段最多重派 2 次。第 3 次仍不合格时停止推进，把 lint 输出和报告中的问题写入 `stim/escalation.md`，交给人工处理；无人值守运行时，在完成标志文件中注明。

## 回边（stim/requests.md）

下游阶段发现上游层缺少单元时，追加一行：

```
- [L1|ENG|L2] 需要什么 — 发起：stage<k>；相关 Feature_ID：…
```

编排器处理顺序：

1. 按目标层找到所有者阶段：L1→2，ENG→3，L2→4；
2. 重新 `dispatch --stage=<所有者>` 并派发，补充内容只限于这些请求；
3. 所有者阶段的 lint 通过后，在该行行首标 `[done]`；
4. 回到发起阶段重新派发。

同一条请求链最多来回 3 轮，超过后转人工处理。

## 增量模式

`diff-inputs` 的输出决定从哪一阶段开始：

| 变化 | 起点 | 范围 |
|---|---|---|
| vPlan：新增、删除，或分类相关列改动 | 1 | 只处理受影响的 Feature_ID，再沿依赖关系推进 2–6 |
| vPlan：只有其他列改动 | 不重跑 | 在 X.1 中注明 |
| agent 源码 | 2 | 只处理变化的 agent；scan 差异字段优先 |
| RTL | 2 | 复核合法范围；阶段 3 复核探针路径 |

处理完成后，运行 `diff-inputs --rebaseline`。
