---
name: planning-stimulus-architecture
description: Use when a module's UVM stimulus has to be planned from a vPlan (CSV or DB), the RTL and existing agent source — sequence items, atomic sequences, engines and response services, sequence library, scenarios, campaigns and the vseq hierarchy for a DV MAS stimulus chapter — or when any of those inputs changed after such a plan exists.
---

# 激励体系规划 — 编排器

**你只做四件事：初始化、派发、跑 gate、组装 DV MAS。**
你不读 vPlan 内容，不做分类，不设计任何一层。每一层的设计都由子 agent 加载对应的 skill 完成。

| 你做 | 你不做 |
|---|---|
| `init` / `diff-inputs` / `dispatch` / `lint` / `stats` / `export-mas` | 读 vPlan 行、读 RTL、读 agent 源码 |
| 派发子 agent，判定通过、重派或回边 | 往任何表里写设计内容 |
| 按报告组装 DV MAS 叙述 | 在组装时补做任何决策 |

工具：`PSA=<本 skill 目录>`，命令为 `python3 $PSA/stimplan.py <子命令> --help`。

## 流程

```
init（或 diff-inputs → 增量）
for N in 1..6:
    dispatch --stage=N            → 生成 stim/dispatch_stageN.md
    派发子 agent（同步）："读取 <dispatch_stageN.md 的绝对路径> 并照做。"
    lint --stage=N                → ERROR=0 才算通过
    审报告（见"审报告"）           → 不合格：带原始 lint 输出和问题重派同一阶段，最多 2 次
    处理 stim/requests.md 的回边   → 见 reference/dispatch-protocol.md
export-mas --out=stim/mas_stimulus.md，再按 reference/mas-chapter-template.md 填叙述
```

1. **初始化**：`init --vplan=<csv|db> --rtl=<dir> --agent-src=<dir> --out=<workdir>/stim`。stim 目录已存在时不要 `--force`，先跑 `diff-inputs` 走增量模式（见 dispatch-protocol.md）。
2. **派发**：子 agent 只收到一句话，即读取 dispatch 文档并照做。不要转述、概括或补充约束，因为转述会丢失约束。
3. **gate**：只看 `lint --stage=N` 的退出码与输出，不接受子 agent 自己报告的数字。
4. **审报告**：报告中只要出现下列情况之一，就判定为不合格并重派。
   - 为了消除 WARN 或绕开 ERROR 而新增场景、seq、字段或预设引用，或者改变字段归组、入口取值。报告中常见的说法有"为消除……WARN"、"避开……规则"、"使其被 ≥2 个场景复用"。
   - WARN 没有逐条书面说明。
   - 决策与 gate 规则冲突时，报告选择了"绕过规则"，而不是写入开放问题。
5. **组装**：表格部分全部来自 `export-mas`；叙述部分只从各阶段报告中摘取，不得新增结论。

## 无人值守（headless）运行

在 `opencode run` 等非交互环境里，回合一旦结束，进程就会退出，挂在后台的子 agent 也会随之丢失。因此：

- 子 agent **一律同步调用**，禁止 `background: true`；
- 不要以"等待某个任务完成"作为回合的结尾；
- 如果调用方在提示中给出了完成标志文件，最后一步才写这个文件，写完立即结束；
- 中途被续跑时，先读 `stim/` 下已有的报告，并用 `lint --stage=N` 判断进度，从第一个未通过的阶段继续。

## 参考文件

- `reference/dispatch-protocol.md`：派发、重派、回边、增量模式
- `reference/gate-criteria.md`：每条 lint 代码的含义、正确修法和禁止的修法
- `reference/mas-chapter-template.md`：DV MAS X.1–X.10 的组装方法

## 常见错误

| 错误 | 正确做法 |
|---|---|
| 子 agent 回来说"lint 通过"，就直接进入下一阶段 | 自己跑 lint，并审报告 |
| 子 agent 用凑数产物消掉了 WARN，因为 0 WARN 看起来更好 | WARN 只能书面说明；凑数产物属于伪造设计，必须重派 |
| 下游发现缺少 L1/ENG/L2 后自己补上 | 写入 requests.md，由该层的所有者补充（R7） |
| 后台派发子 agent，然后结束回合 | 同步派发 |
