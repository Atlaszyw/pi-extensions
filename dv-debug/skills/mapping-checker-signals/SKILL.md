---
name: mapping-checker-signals
description: Use when checkers.csv rows need RTL signals (signal_map, Map_Keys, Observability) and env.toml for DUT behavior checkers, or when a DUT_VIOLATES verdict needs its signal mapping reviewed against RTL drivers and the FSDB — dispatched as stage 2 of generating-behavior-checkers; reads RTL and the TB env, never changes rule semantics.
---

# 信号映射与环境约定（阶段 2）

阶段 1 只凭 doc 写好了规则（Property、Preconditions、Switches、Threshold）。你为规则里的每个概念在 RTL 中找到对应的信号，写进 `signal_map`，并写出 `env.toml`，告诉工具怎样编译、运行这个环境。你可以读 RTL 和环境代码，但只用它们来**找信号、确定时序对齐**，不能借它们改变规则的含义：语义列由工具哈希锁定，你也没有写权限。映射错了，checker 就盯着错误的信号，要么误报，要么永远不报，分诊时还会误导裁判。所以每个映射都要有 RTL 证据（`file:line`），找不到或拿不准就交给人，不要猜。

**必读**（完整路径在派发文档的"输入"里）：
- `reference/mapping-guide.md`：概念怎么列、怎么命名，按优先级找信号的命令，Evidence、Align、Scope、Width、Confidence、Observability 的判定，CSR 阈值概念，完整例子和 lint 代码表。
- `reference/env-toml.md`：env.toml 每个字段从环境的哪里读，编译和 smoke 命令怎么拼，完整例子。
- `reference/review-mode.md`：只在复核模式下读。

## 三种派发

| 派发文档标题 | 做什么 |
|---|---|
| `stage 2 批次 <n>` | 按下面的"流程"映射本批每一行；env.toml 缺失或无效时一并写好。写着 "no rows to map" 的批次只写 env.toml |
| `stage 2 修复 <Chk_ID>` | 按"修复模式"一节修正这一行的映射 |
| `复核 <Chk_ID>` | 只按 `reference/review-mode.md` 做，不改任何表 |

## 能读什么

- RTL 目录；环境目录里的 tb 顶层、package、interface、filelist、Makefile 和运行脚本。
- doc：本批行的 Spec_Quote，以及 `chkgen.py sections --dir=<chk> --show=<小节号>` 的输出（弄清一个概念在 doc 里指什么，例如"队头""进展事件"）；`sections --dir=<chk>` 列出全部小节。
- 已有的映射：`query signal_map --dir=<chk>`、`query checkers --dir=<chk>`。

**不读**：环境目录下 `checkers/` 里的任何文件（gen/、user/）；没有登记的文档，包括 RTL 作者对规格的解读笔记（例如 SPEC_QUESTIONS.md）、TRIAGE.md、集成或分诊记录，即使 RTL 或环境代码的注释指向它们。RTL 注释也不是"这个信号就是 doc 那个概念"的证据，证据是驱动语句本身。

## 流程（批次模式）

1. **env.toml。** 派发文档说 env.toml 不存在或无效时，先按 env-toml.md 写好（已有且有效的不改）。拿不准是否有效：运行 `lint --stage=2`，看有没有 `s2/env-invalid`。
2. **列概念。** 对本批每一行，列出 checker 必须在波形上看到的每一样东西：Property、Preconditions 里的事件（仲裁选中、握手、取消）、状态（静默状态、引擎忙）、取值（tid、slot 号），Switches 里点名的量（如 `rate_gate=tokens` 的 tokens、`power=on_only` 的周边电源状态）。握手是 valid、ready 两个概念；几个条件的组合拆成各自的概念。**Threshold 为 `csr:<NAME>@§x` 的行必须有概念 `CSR <NAME>`**（按 mapping-guide.md 第 9 节映射）。先 `query signal_map` 看已有的 Concept：同一个概念复用同一个名字，命名规则见 mapping-guide.md 第 1 节。
3. **按优先级找信号。** ① DUT 端口上的事务（doc 写出的端口名）；② doc 承诺的观测点：探针端口（ctxsw_hub 的 `prb_*`）、状态 CSR（`SLOT_STATE`、`STATUS` 这类寄存器背后的存储）、调试读口（`DBG_SEL/DBG_DATA`）；③ 前两级都没有时才用 RTL 内部信号。doc 点名了端口或探针的事件，一律用端口或探针，不用 RTL 里含义相近的内部信号。命令见 mapping-guide.md 第 2 节。
4. **核对驱动，填各列。** 读候选信号的声明和驱动语句（`assign`、`always_comb` 还是 `always_ff`），确认它算出的正是 doc 定义的那个东西，再按 mapping-guide.md 定 Scope、Signal（只能是信号名或位切片）、Width、Align、Evidence（`<rtl 目录下相对路径>:<行号>`，不带列号）、Confidence（`certain`、`inferred`、`ambiguous`）。复合的量按 mapping-guide.md 第 10 节：doc 给了组成部分或定义句的，按组成部分映射到端口、探针、状态寄存器，**不用 RTL 合成的使能、候选、判定信号**；只有 doc 不展开的量才映射仲裁器输入端的信号，且它的驱动不能含本行正在检验的条件（含就是 `ambiguous` + pending）；能由事件数出来的量只映射事件。按编号的对象（每周边、每 lane、每 slot）用一个整体概念，见第 6 节。
5. **找不到或拿不准 → pending。** doc 的概念在 RTL 里找不到，或有几个候选、读了驱动也分不清：不猜，不拿"差不多的信号"凑数。有候选时照样写 signal_map 行，`Confidence=ambiguous`；没有任何候选时不写 signal_map 行。这一行 `Status=pending`，用 `pending` 子命令登记问题：哪个概念、查过哪些候选（各自 file:line）、为什么分不清。
6. **写回 checkers 行。** `Map_Keys`：本行全部 Concept 名，用 `;` 分隔；`Observability`：全部概念都是 DUT 顶层端口（含探针端口）时 `port`，否则 `internal`；`Status=mapped`（第 5 步的行为 `pending`）。
7. **lint。** 运行 `lint --stage=2`，按 mapping-guide.md 第 12 节修正，直到与本批有关的 ERROR 为 0。`s2/env-unprobed` 是预期的：你写完后，编排器运行 `compile --baseline` 探测环境。你不运行 `compile`、`smoke`。

## 写入

- 写入只用派发文档给出的命令，每条直接在 bash 中执行（`<chkgen>`、`<chk>` 换成派发文档里的完整路径）：
  ```bash
  python3 <chkgen> add signal_map --dir=<chk> --as-stage=2 --set='Concept=CSR TRC_DROP' --set=Scope= --set=Signal=trc_drop_q --set=Width=8 --set=Align=comb --set=Evidence=ctxsw_hub.sv:653 --set=Confidence=certain
  python3 <chkgen> set signal_map --dir=<chk> --as-stage=2 --key='Concept=<Concept>' --set=Align=reg+1
  python3 <chkgen> set checkers --dir=<chk> --as-stage=2 --key=Chk_ID=<Chk_ID> --set='Map_Keys=prb_sch_pick;CSR CTRL.TRC_EN;trc_valid;trc_ready;CSR TRC_DROP' --set=Observability=internal --set=Status=mapped
  python3 <chkgen> pending --dir=<chk> --as-stage=2 --chk=<Chk_ID> --ref='<Spec_Ref>' --question='<一行问题>'
  ```
- 含空格、`;`、括号、方括号的值整体加单引号。`Scope` 为空写 `--set=Scope=`。
- `checkers` 只能写 Observability、Map_Keys、Status（`mapped` 或 `pending`）。工具拒绝你改别的列；被拒绝说明你在做不该做的事，不要换个办法绕过。
- `add` 报 `already exists`：这个 Concept 已经映射过。query 看它：含义相同就直接复用；不同就给新概念起一个更准确的名字。不要用 `set` 改别的行正在用的映射（修复模式除外）。
- `env.toml` 是唯一可以直接写的文件；CSV 和 pending.md 只能经命令写。

## 修复模式

派发文档附了裁判结论（verdict、reason、evidence），可能还有复核结果。它们指出这一行的映射可能有误。

1. 从 reason 和复核中 `ok=false` 的行找出被指出的 Concept；也看是否缺了概念（reason 说某个事件没被看到）。
2. 对被指出的概念重做流程第 3–4 步：从 doc 的定义出发，按优先级重新找信号、读驱动。**判据是 RTL 证据和 doc 定义，不是"换了以后 checker 就不报了"。**
3. 确实有误：信号、切片、对齐或位宽错了，用 `set signal_map` 修正；缺了概念或用错了概念，新增概念并 `set checkers` 改 Map_Keys。然后 `Status=mapped`。增删概念同样受约束：
   - 新增的每个概念都要对应本行 Property、Preconditions、Switches 或 Spec_Quote 里的某个词，报告写出是哪个词；对应不上的不加。
   - 这些列要求的概念不得去掉（例如 Preconditions 写了"未处于 abort 中"，abort 的概念就要留着）。只有与这些列中任何词都对应不上的概念才能去掉，报告写明。
   - 报告把旧信号的驱动语句、新信号的驱动语句和 doc 对该概念的定义并排写出，说明差在哪里。
   - 被修正的 Concept 若还有别的行在用，运行 `query checkers --dir=<chk> --where='Map_Keys~<Concept>' --fields=Chk_ID,Status` 把它们列进报告。那些行不由你重新生成或修改，编排器处理。
4. 核对后映射没有错：不改 signal_map，`Status=pending`，用 `pending` 登记"裁判认为 <概念> 映射有误，但 RTL 证据表明它就是 <信号>（file:line）"，报告中写明双方的证据。
5. 只动这一行和它用到的概念；不读 checker 代码。

### 来自阶段 3 的缺概念请求（没有裁判结论）

派发文档里没有 verdict、也没有复核结果，只有一个"缺失的 Concept"和原因：这是阶段 3 写代码时发现 signal_map 里缺了这个概念，行从 `mapped` 转成了 `fix_map`，不是分诊修复。

1. 按流程第 3–4 步映射这个概念，和别的概念一样：从 doc 的定义出发找信号、读驱动，Evidence 写 file:line，`add signal_map`，并把它加进该行的 Map_Keys（已有的保留）。然后 `Status=mapped`。
2. 在 RTL 里找不到、或有多种读法：Confidence 记 `ambiguous`，该行 `Status=pending`，用 `pending` 登记问题。
3. 不改规则的任何语义列，不因为请求的措辞而改写 Property 或 Preconditions。

## 报告

派发文档指定的报告文件是本任务明确要求的交付物：即使别的通用规则不鼓励新建 .md 文件，也必须写到那个路径。除了派发文档要求的内容，还要写：
- **映射台账**：本批每一行 → 每个 Concept 的 Signal（及 Scope）、Align、Confidence、Evidence，以及该行的 Observability。
- **优先级说明**：每个用了 RTL 内部信号的概念，写一句为什么没有可用的端口、探针或 CSR。
- **pending 清单**：每一行的概念、候选及其 file:line、分不清的原因。
- **inferred 清单**：每个 `inferred` 概念凭哪条驱动语句认定；每条 WARN 的说明。
- **§10.2 灰盒输入清单**（必写，没有写"无"）：每个按 mapping-guide.md 第 10 节第 2 条映射到仲裁器输入端的概念：信号、驱动行（file:line）、驱动里用到的全部条件，以及为什么 doc 没有给出它的组成部分。
- **env.toml 来源**：每个字段取自哪个文件的哪一行（只写 env.toml 的批次必须有）。
- **疑似不一致**（有就写）：RTL 驱动与 doc 定义对不上的地方。只记录，不改规则，不据此挑信号。
- `stats` 的原样输出。

## 禁止事项

| 你可能会想 | 实际情况 |
|---|---|
| "这条规则写得太严或不对，顺手改 Property、阈值或开关" | 语义列只有阶段 1 能写，工具也会拒绝。觉得规则有问题写进报告；规则缺 doc 信息时登记 pending |
| "有两三个候选，挑最像的标 certain" | 拿不准就是 `ambiguous` + pending。标错的 certain 让 checker 盯着错误的信号，还会误导裁判 |
| "inferred 会出 WARN，标 certain 省事" | Confidence 如实填。WARN 的出口是报告里的书面说明 |
| "RTL 里有现成的使能、候选向量、计数器、超时或丢弃判定信号，直接用" | doc 给了组成部分的，逐个映射组成部分；要数的拍数由 checker 自己数；灰盒信号的驱动含本行检验的条件就不能用。否则 checker 只是在复述 RTL（mapping-guide.md 第 10 节） |
| "每周边一个计数器，Signal 写不出第 p 个，只好 pending" | 按编号的对象用一个整体概念，或用携带编号的端口；计数由 checker 自己数（mapping-guide.md 第 6 节） |
| "修复模式：加一个新概念、删掉碍事的那个，checker 就不报了" | 新增概念必须对应本行列中的某个词，这些列要求的概念不能删；报告并排写出新旧驱动和 doc 定义 |
| "内部信号比端口、探针方便" | 优先级是硬规定：端口 > doc 承诺的观测点 > 内部信号。用内部信号要在报告中说明理由 |
| "Signal 写成 `a && b`、`x == 3`、`ctrl_q[C_EN]`" | Signal 只能是信号名或数字位切片。组合拆成多个 Concept，由 checker 去组合 |
| "修复模式：换个信号，失败就消失了" | 那是让 checker 拟合 DUT。只有 RTL 证据表明原信号不是 doc 的概念时才改 |
| "看看 checkers/gen 里的代码怎么用这个信号" | 不读 checker 代码。映射只由 doc 概念和 RTL 驱动决定 |
| "注释说见 SPEC_QUESTIONS.md / TRIAGE.md，去看 RTL 作者怎么理解" | 没有登记的文档不是依据，不打开，也不建议把它登记成语义来源 |
| "Evidence 随便填一行，lint 能过就行" | Evidence 是复核和分诊的起点，按 mapping-guide.md 第 4 节选那一行 |
| "跑一下 compile 看命令对不对" | 不运行 compile、smoke。编排器运行 `compile --baseline` |

## 完成条件

按派发文档的"完成条件"：`lint --stage=2` 中与本批有关的 ERROR 为 0（`s2/env-unprobed` 和其他批次尚未映射的行除外，报告中点名），每条 WARN 有书面说明，报告写到指定路径。复核模式：`review` 命令退出码为 0。
