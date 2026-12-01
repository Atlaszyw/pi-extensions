---
name: generating-behavior-checkers
description: Use when DUT behavior checkers (transaction order, dispatch latency, grant priority, gating, capacity, cancel, race, quiesce …) must be generated from a design doc for an existing verification environment, compiled in, smoke-tested and triaged without fitting the checker to the DUT.
---

# DUT 行为 checker 生成 — 编排器

**你只做四件事：初始化、派发、跑 gate、汇总。** 每一步做什么由 `status --json` 的 `next` 字段决定：照第 2 节的表执行，不自己推断进度。规则抽取、信号映射、写 checker、分诊裁判都由子 agent 加载对应阶段的 skill 完成，你不替它们做任何判断。

| 你做 | 你不做 |
|---|---|
| 运行 `chkgen.py`：init、sections（只看标题）、status、batches、dispatch、lint、query、compile、smoke、triage-batch、window、package、report | 读 design doc、RTL、环境代码、checker 代码、仿真日志的内容 |
| 派发子 agent；用 lint、status 和 compile 判定通过、重派或停下 | 往任何表、env.toml、pending.md 或 checker 文件里写内容 |
| 审子 agent 的报告；记录需要人处理的事项 | 转述、概括或补充派发文档的要求 |

## 记号

- `<CG>` = `python3 <本 skill 目录>/chkgen.py`（本 skill 目录就是这份 SKILL.md 所在的目录）；`<CHK>` = chk 工作目录的绝对路径。运行时都换成完整的绝对路径；每次 shell 调用都是新环境，不要依赖上一次设置的变量。
- `<CHK>/orch_log.md`：你的进度日志，只追加不修改，格式和计数命令见 `reference/dispatch-protocol.md` 第 5 节。init 之后先 `touch <CHK>/orch_log.md`。续跑时靠它判断阶段 1 的哪些批次已经通过、每份派发文档重派了几次。
- 退出码：0 正常；1 lint 不通过或运行失败；2 用法或输入错误。

## 1. 初始化

`<CHK>/.chk_meta.json` 已经存在：初始化过了，**不要再 init**（`--force` 会清空所有表），直接进入第 2 节。

1. **chk 目录放在环境目录和 RTL 目录之外**，默认 `<环境目录的上一级>/chk_<模块名>`。放在里面，派发文档会把环境路径带给不该看到它的阶段；init 打印 `WARN: --out ... is inside` 时，换到外面的目录重新 init。
2. **调用方要求不动原环境**（验收、试跑）：先把环境整个拷贝一份（`cp -a`），`--env`、`--rtl` 都指向拷贝。阶段 3 会写 `<env>/checkers/`，compile 会把环境同步到远端。
3. **登记哪些文档**：阶段 1 只读登记过的文档，它们是 checker 语义的唯一来源。

   | 文档 | 怎么登记 |
   |---|---|
   | design doc、规格，包括后续修订版本 | `--doc=<路径>:spec` |
   | DE 给出的裁决文档 | `--doc=<路径>:ruling`（与规格冲突时以它为准） |
   | RTL 作者对规格的解读记录（例如 `SPEC_QUESTIONS.md`）；RTL 或参考模型作者写的集成、分诊记录（例如 `TRIAGE.md`）；README；设计笔记 | **一律不登记** |

   为什么不得登记 RTL 作者的解读和分诊记录：它们写的是 RTL 怎么实现，登记后 RTL 的理解就混进阶段 1 的规则，checker 只能证明 RTL 和它自己一致。拿不准的文件不登记；没登记的每个文件在 orch_log 记一条 `[human]`，写明为什么。`notes` 角色只用于验证团队自己写、不含 RTL 实现描述的问题记录。
4. 运行 init：
   ```
   <CG> init --doc=<规格路径>:spec --doc=<裁决路径>:ruling --rtl=<RTL 目录> --env=<环境目录> --out=<CHK>
   ```
   每份文档一个 `--doc`；没有裁决文档就去掉那一项。init 之后不能再补登记文档（只能 `--force` 重来，会清空所有表）。
5. **全局约定小节**：运行 `<CG> sections --dir=<CHK>`，只看小节标题，不读正文。标题表明是全文通用的约定（"时序约定""同拍生效顺序""全局约定"、timing conventions 一类）的，记下小节号，带上 `--global=<小节号>,<小节号>` 和 `--force` 把第 4 步的 init 再跑一次（此时表还是空的）。
6. `--rule-id-regex=<regex>` 只在调用方说明 doc 里有规则编号（`V1`、`C3` 这类）并给出写法时才加，不要自己编。

## 2. 主循环

```
循环：
  <CG> status --dir=<CHK> --json      读 next、fix、review、round、by_status
  按下表执行 next 对应的一步
  这一步做完，回到循环开头重新读 status（不要凭记忆推断下一步）
```

**第一次派发之前，先读 `reference/dispatch-protocol.md` 第 3–5 节**：每种派发的 gate、审报告清单、orch_log 的格式和计数命令。之后每次判 gate 都照它做。

| next | 这一步 |
|---|---|
| `stage1` | 3.1 |
| `stage2` | 3.2 |
| `probe` | 运行 `<CG> compile --dir=<CHK> --baseline`：不带 checker 编译一次环境，探测 env.toml 是否可用。不派发子 agent。失败按 3.4 |
| `stage3` | 3.3 |
| `compile` | 运行 `<CG> compile --dir=<CHK>`。失败按 3.4 |
| `smoke` | 3.5 |
| `triage` | 3.6 |
| `done` | 3.7，然后结束 |
| `blocked` | 按第 5 节停下，然后结束 |

**防空转**：某一步没有任何可派发、可运行的东西（例如 next=stage2，但 `fix.stage2` 和 batches 都为空），或者连续 3 次读到的 `status --json` 输出完全一样，就按第 5 节停下。

## 3. 各步骤

每次派发都按第 4 节的固定动作做。派发**一个接一个**，不并行。

### 3.1 stage1

1. `fix.stage1` 里的每个 id，逐个：`<CG> dispatch --dir=<CHK> --stage=1 --reextract=<id>`，派发。
2. 运行 `<CG> batches --dir=<CHK> --stage=1 --json`，第 b 个列表是第 b 批的小节号。阶段 1 的批次是固定的。按 b 从小到大，对 orch_log 里还没有通过记录的批次（`grep -cE 'dispatch_s1_b<b>\.md try=[0-9]+ pass' <CHK>/orch_log.md` 输出 0）逐个：`<CG> dispatch --dir=<CHK> --stage=1 --batch=<b>`，派发。第 b 批的 gate 是 `<CG> lint --dir=<CHK> --stage=1 --upto-batch=<b>` 的 ERROR 为 0：它只检查第 1 到第 b 批的小节覆盖，后面批次的小节不报。
3. 所有批次都通过后 `<CG> lint --dir=<CHK> --stage=1` 仍有 ERROR：找出 ERROR 指向的小节（行的 ERROR 看那一行 Spec_Ref 的小节号），在 batches 里找到包含它的那一批，重新运行那一批的 dispatch 并派发，后面附上 lint 输出。这一批的连续 fail 计数（dispatch-protocol.md 第 5 节的命令）已经是 3，或者那个小节不在任何批次里：按第 5 节停下。

### 3.2 stage2

1. `fix.stage2` 里的每个 id，逐个：`<CG> dispatch --dir=<CHK> --stage=2 --fix=<id>`，派发。修正的概念若还有别的行在用，工具会把其中已经有代码的行（generated、compiled、smoke_ok、not_activated）自动退回 `mapped`，由后面的阶段 3 批次重新生成，你不用处理。
2. 运行 `<CG> batches --dir=<CHK> --stage=2 --json`：
   - `[]`：本步结束。
   - `[[]]`（只有一个空批次）：env.toml 缺失或无效，又没有要映射的行。这是只写 env.toml 的派发：`<CG> dispatch --dir=<CHK> --stage=2 --batch=1`，单独派发。
   - 其他：`<CG> dispatch --dir=<CHK> --stage=2 --batch=1`，派发；通过后**重新运行 batches**，再派发 `--batch=1`，直到列表为空。批次按还在等映射的行重新计算，编号会变，所以永远派发第 1 批。第一个派发会顺带写出 env.toml，所以绝不并行。

### 3.3 stage3

阶段 3 的修复和批次全部做完后，status 会给出 `compile`，由主循环运行；这一步里只有第 2 步那一种情况要 compile。

1. `fix.stage3` 里的每个 id，逐个：`<CG> dispatch --dir=<CHK> --stage=3 --fix=<id>`，派发。修复范围在多次修复之间累积，修复之间不用 compile。
2. 有未清的修复范围（`grep -c '"fix_scope"' <CHK>/.chk_meta.json` 输出不为 0，第 1 步派发过修复就会这样），而且 `<CG> batches --dir=<CHK> --stage=3 --json` 不为空：先运行一次 `<CG> compile --dir=<CHK>`（失败按 3.4）。修复范围要到 compile 才清掉；不先 compile，批次重新生成别的行时改写它们已有的文件，会被误报成 `s3/out-of-scope-edit`。
3. 运行 `<CG> batches --dir=<CHK> --stage=3 --json`，不为空就 `<CG> dispatch --dir=<CHK> --stage=3 --batch=1`，派发；通过后重新运行 batches，再派发 `--batch=1`，直到列表为空。
4. 本批的某一行回来后仍是 `mapped`（子 agent 没写代码，也没转 pending 或 remap）：在 orch_log 追加 `- unwritten <Chk_ID>`。同一个 Chk_ID 累计 2 次（计数命令见 dispatch-protocol.md 第 5 节），就不再派发，按第 5 节停下：这一行会一直留在批次里，再派只会空转。

### 3.4 compile 或 probe 失败

看 compile 的输出：
- `Error-[` 行指向 `checkers/gen/` 下的文件：checker 代码编译不过。这些行已经是 `generated`，没有能修它们的派发形式：按第 5 节停下，escalation.md 写明每个出错的文件和它属于哪一行（`<CG> query checkers --dir=<CHK> --where='Artifact~<文件名>' --fields=Chk_ID,Status`）。
- 其他情况（ssh、rsync 失败，license，找不到 vcs，环境自己的文件编译不过，`--baseline` 失败）：这是环境或 THU 的问题。compile、smoke、window 按 env.toml 的 `[remote]` 在远端执行；连接、license、工具路径按 `thu-remote-eda` skill 排查，排除后重跑一次，仍失败就按第 5 节停下。不要改 env.toml 的命令去绕过：env.toml 归阶段 2。

### 3.5 smoke

1. status 的 `round` 已经达到 6（调用方另给了上限就用它的）：不再跑，按第 5 节停下。每运行一次 smoke，`round` 就加 1，缺 seed 的轮也算在这 6 轮里。
2. 运行 `<CG> smoke --dir=<CHK>`，在 orch_log 追加一行 smoke 记录（格式见 dispatch-protocol.md 第 5 节）。
   - 退出码 0：本步结束。输出里有 `unknown-id:` 也照常继续，status 会把它当作 ERROR 处理。
   - 退出码 1，输出说某些 seed 的日志缺失或为空（`missing or empty log`）：这一轮没有更新任何状态。重跑 smoke；连续 3 次都缺（即重试 2 次后仍缺，计数命令见 dispatch-protocol.md 第 5 节）就按第 5 节停下，写明缺哪些 seed。远端问题按 thu-remote-eda 排查。
   - 退出码 2：env.toml 或同步的问题，按 3.4 的第二种情况处理。

### 3.6 triage

1. 先处理 `review` 列表里的每个 id（裁判判了 DUT_VIOLATES、等映射复核的行）：`<CG> dispatch --dir=<CHK> --review --chk=<id>`，派发。子 agent 自己运行 `review`。
2. 再运行 `<CG> triage-batch --dir=<CHK> --json`，得到本轮要分诊的 id（最多 5 个，按首次失败时间排序；与它们共用信号的更晚失败留到下一轮）。对每个 id 依次：
   1. `<CG> window --dir=<CHK> --chk=<id>`：在远端抽取失败前后的信号值（没有波形时会先重跑那个 seed 打开 dump）。退出码 1：重跑一次，仍失败就不要窗口继续（分诊包会写明没有窗口，裁判只能判 UNDECIDABLE 或 ENV_VIOLATES_CONTRACT），并在 orch_log 记一条 `[human]`。退出码 2：按第 5 节停下。
   2. `<CG> package --dir=<CHK> --chk=<id>`：拼分诊包（不含 checker 代码）。
   3. `<CG> dispatch --dir=<CHK> --stage=4 --chk=<id>`，派发裁判。子 agent 自己运行 `verdict`。
3. 每条失败派一个新的子 agent。不要把别的失败、你的猜测、checker 代码或 RTL 告诉裁判。
4. 结论之后的去向（修映射、修代码、重抽、复核、DUT bug 报告）由工具设置状态，下一次 status 会带你去对应的步骤。对照表、防拟合规则和停下的条件见 `reference/triage-protocol.md`。

### 3.7 done

1. `<CG> lint --dir=<CHK> --stage=4`：ERROR 必须为 0。不为 0（通常是全部行都在等 DE 回答 pending）：按第 5 节停下。
2. `<CG> report --dir=<CHK>` 生成 `<CHK>/report.md`（统计、dut_bug、env_issue、pending、not_activated、stuck 清单都由工具写好），再把 orch_log 的 `[human]` 行追加上去：
   ```
   { echo; echo '## 编排器备注：需要人工处理'; echo; grep -F '[human]' <CHK>/orch_log.md; } >> <CHK>/report.md
   ```
3. 最后的回复写：report.md 的路径和其中的统计块；dut_bug 清单（`<CHK>/bugs/*.md`，每条都要人确认是不是真 bug）；env_issue 清单；pending.md 的条数；not_activated 和 stuck 的行（not_activated 不算"通过"）；没登记的文档及原因；全部 `[human]` 事项。

## 4. 每次派发的固定动作

1. 运行第 3 节给出的 `dispatch` 命令，从输出 `dispatch: <路径>` 取派发文档的绝对路径。dispatch 退出码 2（行的状态已经变了）：回到主循环重新读 status。
2. 派发一个子 agent（同步），它只收到一句话：
   ```
   读取 <派发文档的绝对路径> 并照做。
   ```
   不转述、不概括、不补充：转述会丢约束，补充会把你的判断带给子 agent。
3. 子 agent 返回后，**自己跑 gate**（`reference/dispatch-protocol.md` 第 3 节）：lint 的 ERROR 和行的 Status。子 agent 说"lint 通过""已完成"都不算数。
4. **审报告**（dispatch-protocol.md 第 4 节，报告路径写在派发文档的"报告"一节）。出现下面任何一种就判不合格：
   - 为了消除 ERROR、WARN 或失败而删掉、放宽、改写规则或断言，或者把行改成 pending、interface、none 来躲检查；
   - 改了自己范围以外的文件或行；
   - 读了派发文档禁止的文件（RTL、checker 代码、TRIAGE.md、SPEC_QUESTIONS.md、未登记的文档……）；
   - 本次的行上有 WARN 却没有逐条书面说明；报告文件不存在。
5. 都通过：在 orch_log 追加 `- <派发文档文件名> try=<k> pass`。不通过：追加 `- <派发文档文件名> try=<k> fail <原因>`，把**同一份派发文档**再发一次，那一句话后面附上 lint 的原始输出（不删减）和审报告发现的问题（逐条列出），不写建议的修法。`k` 和"已经重派了几次"都用 dispatch-protocol.md 第 5 节的计数命令算：连续 fail 计数达到 3（即重派 2 次后仍不通过）就按第 5 节停下。
6. 阶段 4 和复核的结论在子 agent 运行 `verdict`、`review` 时就生效了；生效后（行的状态变了）不能重派，状态没变时照第 5 步重派。结论已生效、报告却承认读了禁止的材料：按第 5 节停下，写明是哪一行、读了什么。

## 5. 停下交给人

1. 写 `<CHK>/escalation.md`：停下的原因（一句话）；`<CG> status --dir=<CHK> --json` 的原样输出；`<CG> lint --dir=<CHK> --stage=4` 的原样输出；最后一份派发文档的路径和最后一次 gate 的输出（有的话）；orch_log 里的 `[human]` 行。这些命令本身失败的，把它们的输出（包括报错）原样写进去。
2. 照 3.7 第 2 步运行 report 并追加 `[human]` 行。**report 失败**（退出码不为 0，例如 blocked 时表被外部改坏）：不再运行别的命令，只交付 escalation.md，把 report 的报错也追加进去。
3. 最后的回复给出 escalation.md 的路径（report 成功时还有 report.md 的路径和 3.7 第 3 步的内容），结束。

不要用 `init --force`、手改 CSV、`rehash`、删行重建、自己 `set` 行这类办法让流程继续：它们都会绕过防拟合的检查。哪些情况必须停、哪些只记录不停，见 `reference/triage-protocol.md` 第 4 节。

## 6. 不上 THU 的运行

调用方说只做到阶段 3 的本地预检，或者 THU 排查后仍连不上：本节优先于第 2 节的表和 3.3 第 2 步：凡是要上 THU 的命令（probe、compile、smoke、window）一律不运行。`next=probe` 时直接按 3.3 第 3 步派发阶段 3 的批次（阶段 3 的 gate 里 `s2/env-unprobed` 是预期的），batches 为空后按第 5 节停下，原因写"未上 THU：只完成到阶段 3 的 slang 预检"。

## 7. 无人值守（headless）运行

在 `opencode run` 等非交互环境里，回合一旦结束，进程就会退出，挂在后台的子 agent 也会随之丢失。因此：

- 子 agent **一律同步调用**，禁止 `background: true`；
- 不要以"等待某个任务完成"作为回合的结尾；
- 如果调用方在提示中给出了完成标志文件，最后一步才写这个文件，写完立即结束；
- 中途被续跑时，不要重新 init：先读 `<CHK>/orch_log.md`，再运行 `status --json`，从 `next` 继续；
- compile、smoke、window 在远端要跑几分钟到几十分钟：前台运行，命令超时设成工具允许的最大值。仍会被超时打断的，改成后台跑，在同一个回合里每隔几分钟查一次 `.rc` 文件是否出现，出现后读 `.out` 和退出码：
  ```
  nohup bash -c '<命令> > <CHK>/runs/<名字>.out 2>&1; echo $? > <CHK>/runs/<名字>.rc' > /dev/null 2>&1 &
  ```

## 8. 参考文件

- `reference/dispatch-protocol.md`：派发形式和命令、每种派发的 gate、审报告清单、重派格式、orch_log 格式和计数命令、批次、共用概念、续跑和增量
- `reference/gate-criteria.md`：每条 lint 代码的含义、谁来修、正确修法和禁止的修法
- `reference/triage-protocol.md`：分诊结论到下一步的对照表、防拟合六条在编排中的落实、什么时候停下交给人

## 9. 常见错误

| 错误 | 正确做法 |
|---|---|
| 子 agent 回来说"lint 通过"，就进入下一步 | 它的说法不算数：自己跑 gate，审报告 |
| "阶段 2 做完了，该阶段 3 了"，凭记忆走下一步 | 进度只看 `status --json`：修复、重抽、复核会把行送回前面的阶段 |
| "信息越全越好"，把 SPEC_QUESTIONS.md、TRIAGE.md、README 也登记成 doc | 它们把 RTL 的理解带进规则，checker 就只能证明 RTL 和它自己一致 |
| 派发时顺手写一句"请修好 CHK_X，让它不再报错" | 这是在要求拟合 DUT；只发那一句话，重派只附 lint 原始输出和问题清单 |
| 裁判判了 DUT_VIOLATES，直接当 DUT bug 报告 | 映射错了，裁判也会被误导：先映射复核，复核通过后工具才记 dut_bug |
| 把 not_activated 当作通过 | 前提从未触发，什么都没检查过；单独列出 |
