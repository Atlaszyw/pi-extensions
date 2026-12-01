# 派发协议

`<CG>`、`<CHK>` 的含义见 SKILL.md 的"记号"。派发文档由 `dispatch` 写在 `<CHK>/` 下，子 agent 只读它。

## 1. 派发形式

| 场合 | 命令 | 派发文档 | 子 agent 加载的 skill | gate 见本文 |
|---|---|---|---|---|
| 阶段 1 批次 b | `<CG> dispatch --dir=<CHK> --stage=1 --batch=<b>` | `dispatch_s1_b<b>.md` | extracting-checker-rules | 3.1 节 |
| 阶段 1 重抽 | `<CG> dispatch --dir=<CHK> --stage=1 --reextract=<id>` | `dispatch_s1_re_<id>.md` | extracting-checker-rules | 3.2 节 |
| 阶段 2 批次 | `<CG> dispatch --dir=<CHK> --stage=2 --batch=1` | `dispatch_s2_b1.md` | mapping-checker-signals | 3.3 节 |
| 阶段 2 修复 | `<CG> dispatch --dir=<CHK> --stage=2 --fix=<id>` | `dispatch_s2_fix_<id>.md` | mapping-checker-signals | 3.4 节 |
| 阶段 3 批次 | `<CG> dispatch --dir=<CHK> --stage=3 --batch=1` | `dispatch_s3_b1.md` | writing-behavior-checkers | 3.5 节 |
| 阶段 3 修复 | `<CG> dispatch --dir=<CHK> --stage=3 --fix=<id>` | `dispatch_s3_fix_<id>.md` | writing-behavior-checkers | 3.6 节 |
| 映射复核 | `<CG> dispatch --dir=<CHK> --review --chk=<id>` | `dispatch_review_<id>.md` | mapping-checker-signals（复核模式） | 3.7 节 |
| 阶段 4 分诊 | 先 `<CG> window --dir=<CHK> --chk=<id>` 和 `<CG> package --dir=<CHK> --chk=<id>`，再 `<CG> dispatch --dir=<CHK> --stage=4 --chk=<id>` | `dispatch_s4_<id>.md` | triaging-checker-failures | 3.8 节 |

- 每种形式都要求行处在对应的状态：重抽要 `reextract`，阶段 2 修复要 `fix_map`，阶段 3 修复要 `fix_code`，复核要 `mapping_review`，阶段 4 要 `failing`。dispatch 退出码 2 说明状态已经变了，回到主循环重新读 status。
- 子 agent 要加载哪个 skill、读什么、写什么、怎样算完成，都写在派发文档里，你不需要知道细节，也不要补充。

## 2. 一句话与重派

第一次派发，子 agent 只收到：

```
读取 /abs/path/chk/dispatch_s2_b1.md 并照做。
```

重派用**同一份文件**（不重新运行 dispatch：重新运行会覆盖文件，或者因为行的状态变了而失败），一句话后面附两样东西：lint 的原始输出（不删减）和审报告发现的问题（逐条列出）。不写建议的修法：修法由该阶段的 skill 决定。

```
读取 /abs/path/chk/dispatch_s2_b1.md 并照做。

这是第 <k> 次重派，上一次没有通过检查。
lint 原始输出：
<lint 的完整输出>
审报告发现的问题：
- <问题 1>
- <问题 2>
```

唯一的例外是阶段 1：全部批次通过之后才发现的 ERROR（SKILL.md 3.1 第 3 步），重新运行那一批的 dispatch 再派发，附上 lint 输出。

**上限**：同一份派发文档最多重派 2 次（加上第一次共 3 次）。第 3 次仍不通过，也就是第 5 节的连续 fail 计数达到 3，按 SKILL.md 第 5 节停下。

## 3. gate

子 agent 返回后，按下表自己检查，全部满足才算通过。"允许的 ERROR"指其他批次还没做完造成的、预期中的 ERROR；表里没列的 ERROR 一律算不通过。查一行的状态：`<CG> query checkers --dir=<CHK> --where=Chk_ID=<id> --fields=Chk_ID,Status`；查一批：`<CG> query checkers --dir=<CHK> --where=Status=mapped --fields=Chk_ID`。

"本批的 id"就是派发前 `batches --json` 输出的第一个列表。

### 3.1 阶段 1 批次 b

- `<CG> lint --dir=<CHK> --stage=1 --upto-batch=<b>`：ERROR 必须为 0。`--upto-batch` 让 `s1/section-uncovered` 只报第 1 到第 b 批的小节，`s1/rule-id-uncovered` 只报在后面批次里没有出现的规则编号；其他检查照常。后面批次还没做造成的覆盖 ERROR 因此不会出现，你不需要自己对照小节号。

### 3.2 阶段 1 重抽 id

- `<CG> lint --dir=<CHK> --stage=1`：ERROR 为 0。
- 这一行的 Status 是 `draft` 或 `pending`，不再是 `reextract`。
- Status 是 `pending` 且报告有"需要人工处理"一节：把其中每一条记成 `[human]`。

### 3.3 阶段 2 批次

- `<CG> lint --dir=<CHK> --stage=2`。允许的 ERROR：`s2/env-unprobed`；不属于本批的行上的 `s2/unmapped`。
- 本批的每个 id 都是 `mapped` 或 `pending`，没有留在 `draft`。
- 只写 env.toml 的批次（`[[]]`）：没有 `s2/env-invalid`。

### 3.4 阶段 2 修复 id

- `<CG> lint --dir=<CHK> --stage=2`。允许的 ERROR：`s2/env-unprobed`；`<id>` 以外的行上的 `s2/unmapped`。
- 这一行是 `mapped` 或 `pending`，不再是 `fix_map`。

### 3.5 阶段 3 批次

- `<CG> lint --dir=<CHK> --stage=3`。允许的 ERROR：`s3/no-artifact`，并且那一行现在的 Status 是 `mapped`（不在本批，等后面的批次）或 `fix_map`（本批中 remap 了的行）。
- 本批的每个 id 都是 `generated`、`pending` 或 `fix_map`。仍是 `mapped` 的，每行在 orch_log 追加 `- unwritten <Chk_ID>`，并且这次不通过；同一个 Chk_ID 累计 2 条 unwritten 时不再重派，按 SKILL.md 第 5 节停下。
- `s3/slang`：报告说报错指向 RTL 或环境文件、需要阶段 2 补 `build.precheck` 的，不重派，按 SKILL.md 第 5 节停下（没有修 env.toml 的派发形式）；指向 `checkers/gen/` 下文件的，照常重派。
- 不在这里 compile：VCS 编译由主循环在 `next=compile` 时运行（SKILL.md 第 2 节）。

### 3.6 阶段 3 修复 id

- `<CG> lint --dir=<CHK> --stage=3`：没有指向 `<id>` 的 ERROR，没有 `s3/out-of-scope-edit`。允许的 ERROR 同 3.5。
- 这一行是 `generated` 或 `pending`，不再是 `fix_code`。
- 不在这里 compile。修复范围（允许这次修复改动的文件）在多次修复之间累积，到下一次成功的 compile 才清掉；批次重写别的行已有的文件之前要先 compile 一次，见 SKILL.md 3.3 第 2 步。

### 3.7 映射复核 id

- `<CHK>/triage/<id>/review.json` 存在。
- 这一行不再是 `mapping_review`（工具已改成 `dut_bug`、`fix_map` 或 `stuck`）。仍是 `mapping_review`，说明子 agent 没能让 `review` 命令接受它的 JSON：重派。
- 不跑 lint（其他失败行造成的 `s4/*` ERROR 是预期的）。

### 3.8 阶段 4 分诊 id

- `<CHK>/triage/<id>/verdict.json` 存在。
- 这一行不再是 `failing`。仍是 `failing`：重派。
- 不跑 lint。

## 4. 审报告

报告路径写在派发文档"## 报告"一节的"写到 `…`"里，也可以这样取：

```
grep -o '[^`]*/reports/[^`]*\.md' <派发文档的绝对路径> | head -1
```

逐条检查：

1. **报告存在、不为空。** 不存在就不通过。
2. **没有为过检查改规则。** 在报告里找"为消除""为了通过""绕过""绕开""避开""放宽""去掉条件""改阈值""关闭检查""删掉"这些词，逐处读上下文：子 agent 为了让 ERROR、WARN 或失败消失而删除、放宽、改写了规则或断言，或者把行改成 pending、interface、none 来躲检查，就不通过。真实的理由（doc 原文确实如此、确实是接口规则）不算。
3. **没有越界写文件。** 运行 `find <环境目录> <RTL 目录> -newer <派发文档> -type f`（两个目录取自 `<CHK>/.chk_meta.json` 的 `env`、`rtl`；子 agent 一返回就运行）。env.toml 的 `remote.host` 是 `local` 时，compile、smoke、window 在环境目录里写的 build 输出和日志不算。
   - 阶段 1、2、4、复核：输出必须为空（阶段 2 唯一能直接写的 env.toml 在 `<CHK>` 下，不在环境目录里）；
   - 阶段 3 批次：只能出现 `<环境目录>/checkers/gen/` 下的文件；
   - 阶段 3 修复：只能出现这一行 Artifact 里的文件，以及 scaffold 每次都会重写的 `checkers/gen/` 下的 `chk_pkg.sv`、`chk_report.sv`、`chk_dump.sv`、`checkers.f`。
4. **没有读禁止的文件。** 报告承认读过（看到了内容）下面的文件就不通过；尝试读但被权限拦下、没看到内容的，不算，记一条 `[human]`：

   | 派发 | 禁止读 |
   |---|---|
   | 阶段 1 | RTL、环境、testbench、pkg/if 源文件；TRIAGE.md、SPEC_QUESTIONS.md、README 等未登记的文档 |
   | 阶段 2 | 环境目录下 `checkers/` 里的文件；未登记的文档 |
   | 阶段 3 | RTL 里计算被检查对象的逻辑、scoreboard、参考模型、`checkers/user/`；未登记的文档 |
   | 阶段 4 | checker 代码、RTL、checkers.csv、signal_map.csv、env.toml、仿真日志、波形、其他 Chk_ID 的分诊材料；未登记的文档 |
   | 复核 | 环境目录下 `checkers/` 里的文件、`verdict.json`；未登记的文档 |

5. **WARN 逐条说明。** lint 输出里指向本次的行的每条 WARN，报告里都要有一句说明，缺了就不通过。"本次的行"：阶段 1 批次是 Spec_Ref 的小节属于本批的行；阶段 2、3 批次是本批的 id；重抽和修复是那一个 id。
6. **各阶段要记下来的事**（不影响通过，记成 `[human]`）：
   - 阶段 1：报告"需要人工处理"一节的每一条；每个 `NEW:` 类别（`s1/new-category`）要有"20 类为什么都不适用"的说明，没有说明就不通过。
   - 阶段 2：报告"疑似不一致"一节的每一条。

阶段 4 和复核的报告只做第 1、3、4 条。它们的结论一旦生效（行的状态变了）就不能重派：报告缺失记一条 `[human]`；第 3、4 条不合格就按 SKILL.md 第 5 节停下。

## 5. orch_log.md

`<CHK>/orch_log.md` 只追加（`echo '- …' >> <CHK>/orch_log.md`），不修改已有的行。每个事件一行：

```
- dispatch_s1_b3.md try=1 pass
- dispatch_s3_b1.md try=1 fail lint: s3/label-missing CHK_ARB_002
- unwritten CHK_DISP_004
- probe ok
- compile ok
- smoke round=2 missing seed 3
- smoke round=3 ok
- [human] TRIAGE.md 没有登记：RTL 作者写的分诊记录
```

- smoke 的三种写法：`- smoke round=<n> ok`、`- smoke round=<n> missing seed <缺的 seed>`、`- smoke round=<n> fail <原因>`。
- `try=<k>`：一份派发文档的第一次派发是 1，重派依次是 2、3。阶段 2、3 的批次文档名会重复使用（`dispatch_s2_b1.md`），但新的一批总是在上一批 pass 之后，所以计数按"最近一次 pass 之后"算。
- `[human]` 行是不阻塞流程、但必须交给人、report.md 又不会自动列出的事项（清单见 triage-protocol.md 第 4 节），最后原样追加到 report.md（SKILL.md 3.7）。dut_bug、env_issue、pending、not_activated、stuck 由 report.md 按状态列出，不用另记。
- orch_log 不存在时先 `touch <CHK>/orch_log.md`。

计数命令（把 `<…>` 换成实际的名字）：

```
# 一份派发文档最近一次 pass 之后的连续 fail 数 n：下一次是 try=n+1；n 达到 3 就停下
grep -F '<派发文档文件名> try=' <CHK>/orch_log.md | awk '/try=[0-9]+ pass/{n=0} /try=[0-9]+ fail/{n++} END{print n+0}'
# 阶段 1 第 b 批是否通过过：输出 0 表示还没有
grep -cE 'dispatch_s1_b<b>\.md try=[0-9]+ pass' <CHK>/orch_log.md
# 一行累计 unwritten 的次数：达到 2 就停下
grep -cxF -- '- unwritten <Chk_ID>' <CHK>/orch_log.md
# smoke 连续缺 seed 的次数：达到 3 就停下
grep -F -- '- smoke round=' <CHK>/orch_log.md | awk '/ missing/{n++; next} {n=0} END{print n+0}'
```

人处理完停下的原因、要求续跑时，可以追加一行 `- <派发文档文件名> try=0 pass 人工处理后重来`，把那份文档的计数清零。

## 6. 批次

- 阶段 1：批次按小节固定，`batches --stage=1 --json` 每次给出相同的列表；第 b 批用 `--batch=<b>`。
- 阶段 2、3：批次由还在等待的行（阶段 2：`draft`；阶段 3：`mapped`）重新计算，每批最多 15 行。每派完一批就重新运行 `batches`，永远派发 `--batch=1`，直到列表为空。
- 每个阶段先处理 status 的 `fix.stageN` 列表（逐个 id），再处理批次。
- 所有派发一个接一个进行，不并行。

## 7. 阶段 2 修复之后的共用概念

阶段 2 修正一个概念的映射时，工具自动把用到这个概念、已经有代码的其他行（`generated`、`compiled`、`smoke_ok`、`not_activated`）退回 `mapped`，并在 `triage_log.md` 记一行。下一次 status 会给出 `stage3`，批次会重新生成它们。你不需要做任何事，也不要因为子 agent 的报告漏列了这些行而判它不合格。

## 8. 续跑与增量

- **续跑**：`<CHK>/.chk_meta.json` 存在就不 init。读 orch_log，运行 `status --json`，从 `next` 继续。上一次中断在某个派发中途（orch_log 最后没有它的 pass 或 fail）：照常从 status 继续；阶段 2、3 会重新计算批次，阶段 1 没有 pass 记录的批次会重新派发。
- **DE 回答了 pending**：答案由人写回某个已登记的文档（init 之后不能补登记新文档）。对每个被回答的 pending 行，按它的 Spec_Ref 小节在 `batches --stage=1 --json` 里找到所在的批次，重新运行该批的 dispatch 并派发（阶段 1 会改写这些 pending 行），然后回到主循环。
- **规格文档改过**：引文可能对不上，`lint --stage=1` 出现 `s1/quote-not-found`，status 给出 `stage1`，按 SKILL.md 3.1 第 3 步重派相关批次。
