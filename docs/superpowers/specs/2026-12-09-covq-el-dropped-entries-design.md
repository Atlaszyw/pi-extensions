# covq：失效 waiver 的逐条提示与迁移（设计）

日期：2026-12-09 · 范围：`dv-debug/skills/vcs-coverage-tool`（covq）、`dv-debug/mcp/dv_debug_mcp.py`（一处标注） · 分两步实现

## 为什么做

covq 通过 pynpi 的 `load_exclude_file` 加载 waiver（`.el`）。在 THU 上（Verdi S-2021.09-SP2-9，covfix fixture）实测，pynpi 会**悄悄丢掉**它匹配不上的条目：返回值仍是 1，stdout/stderr/npiLog 都没有任何输出。URG 读同一份文件时，有的条目照常生效，有的会给出警告：

| `.el` 内容 | URG | covq（命令行与 MCP 一样） |
|---|---|---|
| 没有 `CHECKSUM:` 行 | 全部生效 | 一条都不生效，无提示 |
| `CHECKSUM:` 两个数字任一与当前编译不符 | 生效 | 该段被丢弃，无提示 |
| 实例不存在 / 条目不存在（如 `Block 99`） | 警告 `UCAPI-EL-INVBLK` | 被丢弃，无提示 |

最常见的情况是 RTL 改过之后，老 waiver 的 checksum 过期了。这时 covq 给出的覆盖率比 URG 签核的低，而且没有任何提示。LLM 会把被丢弃的 waiver 当成真空洞，接着去写激励。

另一方面，URG 对 checksum 过期的条目仍然生效（实测）。RTL 改过之后，它按序号（如 `Block 17`）会套到哪一项上，我们没有验证过。所以过期的条目应该迁移，或者从项目 `.el` 里删掉，不能一直留着。

使用者：在对话里查覆盖率、补覆盖率的 LLM（通过 MCP 的 `cov_*` 工具），以及直接用命令行的人。

## 目标

**第一步：失效提示。**

- 凡是加载 `--el` 的命令（`items`、`summary`、`hits`、`grade`、`asserts`、`exclude`），都逐条报出单独加载后一项都没排除掉的条目。报告内容：在 `.el` 的第几行、是什么条目、在哪个作用域、原因。
- 原因分四类：
  - 没有 CHECKSUM 行；
  - vdb 里没有这个实例或模块；
  - CHECKSUM 过期（同时给出旧值和当前值）；
  - CHECKSUM 一致，但条目已不存在。
- 只告警，不拒绝加载。退出码和表格内容都不变：URG 接受这些文件，covq 不比它更严。

**第二步：迁移建议。**

- 新增 `covq remap VDB OLD.el`：对第一步查出的每条失效条目，在当前设计里找出它现在对应的项，并说明是仍是空洞、已被覆盖、找不到，还是有多个候选。
- 可选 `--draft FILE`：把能一对一对上的条目写成 `id<TAB>reason` 草稿。LLM 对照新代码确认后，交给现有的 `covq exclude --out flow.el` 写成新的 waiver。

## 不做（以及做了就算失败的事）

- **covq 永远不改项目的 `.el`**，沿用现有约定：`exclude` 只写 flow 自己的文件。迁移的结果是 flow 文件加一份“项目 `.el` 里该删哪几行”的清单，删不删由人或 LLM 决定。
- **不自动写入迁移结果。** RTL 改过之后，旧 waiver 的“不可达”理由可能已经不成立。`remap` 只给建议和草稿，写入必须经过 `exclude`，而 `exclude` 会拒绝没确认过的草稿行。如果把过期 waiver 不经确认地延续下去，即使功能上跑通了，也算这次设计失败。
- 不判断可达性。`matched` 只表示“这一项在新设计里仍是空洞”，不表示它仍然不可达。
- 不做层次的模糊匹配。实例改了名或换了层次，就报 `no_scope`，不去猜。
- 不报告“已生效但该项其实被覆盖了”的 waiver：这种情况已经显示为 `excluded` 且 `count > 0`。
- 不处理 URG 与 covq 计分方式的差异：FSM 和 GROUP 的百分比 URG 按平均分计，与 waiver 无关。

## 约束

- covq 只用 Python 3.6 标准库加 pynpi（Verdi 自带的 Python），运行在 fsdbq 的后台进程里。MCP 工具由 argparse 定义自动生成：新子命令会自动成为 `cov_remap`，参数也照常映射。
- 输出约定：TSV 带表头。会改变解读方式的提示，以 `# note:` 行写在 stdout 的表头之前，与 fsdbq 一致，不写 stderr。
- 只有 THU 有 Verdi。凡是需要 pynpi 的测试只能在 THU 上跑，纯 Python 的部分在本机做单元测试。

## 做法

**提示方式**（已选逐条检查）：

- **整份文件检查**：整份文件加载后，如果一项都没排除掉就告警。实现最简单，但 checksum 只过期了一段时看不出来，而这恰恰是最常见的情况。
- **逐条检查（已选）**：把 `.el` 拆成条目，逐条单独加载，看各自排除了多少项。能指出具体是哪一条、什么原因，实测开销很小。

**迁移方式**（已选自动配对加人工确认）：

- 由 LLM 对着 `items` 的输出手工配对：不用新代码，但空洞一多就又慢又容易配错。
- **按“作用域 + 种类 + 文本”自动配对，只出建议和草稿（已选）**：靠 pynpi 为当前设计的每一项生成 `.el` 行。条目里的语句文本、信号名、状态名、bin 名不会随序号和 checksum 变化。
- 自动配对后直接写新 `.el`：被否决，理由见“不做”。

## 设计

### 共用部分一：拆分 `.el`

`.el` 的格式是：注释头（`//` 开头），然后若干段。每段以 `CHECKSUM: "a b"` 开头，接着是作用域行（`INSTANCE: <path>` / `MODULE: <name>` / `covergroup <name>`），再往下是条目行。

- 上下文行随所属条目一起带上：`CHECKSUM`、作用域、`Fsm <var> "..."`、`coveritem "..."`、`ANNOTATION: ...`。
- 叶子行各算一条：`Block`、`Branch`、`Condition`、`Toggle`、`State`、`Transition`、`bins`、`Assert` 等。
- 头部行后面如果没有更深一层的行，就把这一行本身当作条目，例如只写到 `coveritem`、排除整个 coverpoint 的情况。
- 认不出的行也算一条，带当前上下文，不报错。
- 每个条目记下：所在行号、上下文、条目文本、`ANNOTATION`（有的话），以及按下表拆出的配对用的键。

### 共用部分二：参考行

参考行就是 pynpi 为当前设计里某一项写出的 `.el` 行。生成方法：`t.unload_exclusion()` → `leaf.handle.set_status_excluded(t, 1)` → `t.save_exclude_file(tmp, "w")` → 读回。读回的内容就是这一项的 `CHECKSUM` 加作用域加条目行。

THU 上已经对 covfix 的全部空洞实测过，各类条目的格式如下：

| 指标 | 参考行（节选） | 配对用的键 |
|---|---|---|
| line | `Block 17 "3928107587" "y = 2'd2;"` | 语句文本 |
| branch | `Branch 0 "…" "(!rst_n)" (7) "(!rst_n) 0,MISSING_DEFAULT,-,-"` | 条件表达式加分支标签（最后一个字段） |
| tgl | `Toggle 0to1 a [2] "logic a[3:0]"` | 方向、信号、bit |
| fsm | `Fsm st "…"` / `State S_ERR "3"`、`Transition S_RUN->S_ERR "1->3"` | 状态变量加状态名或转移名 |
| group | `covergroup covfix::cg` / `coveritem "cp_a"` / `bins "hi"` | covergroup、coverpoint、bin |

`CHECKSUM` 的第一个数在同一模块的各指标之间相同，第二个数随指标变化。参考行带的是**当前**的 checksum，第一步就靠它判断“CHECKSUM 过期”。

`Condition` 和 `Assert` 的参考行格式还没实测：fixture 合并后没有 cond 空洞，用 `--tests t_a` 可以得到。

### 第一步：逐条检查

- **检查流程。** 在 `prepare()` 里，对每个 `--el` 文件的每个条目：先 `unload_exclusion()`，再加载一个只含“注释头 + 上下文 + 这一条”的临时 `.el`，然后只在该条的作用域和对应指标里数 `excluded` 的项。数到 0，就是“没生效”。
  - 作用域：`INSTANCE` 取该实例的子树；`MODULE` 和 covergroup 遍历全部。
  - 指标对应：Block→line、Branch→branch、Condition→cond、Toggle→tgl、Fsm/State/Transition→fsm、Assert→assert、covergroup→group。认不出的指标，就把全部指标都遍历一遍。
  - 全部查完后，再 `unload_exclusion()`，然后照常加载全部 `--el`，执行原命令。
  - 以下行为已在 THU 上实测：`unload_exclusion()` 能清干净；单条 `.el` 能单独生效；一次卸载加加载约 0.2 ms；每条在 fixture 上遍历约 1 ms。
- **原因判断**，按先后顺序，取第一个成立的：
  1. 该段没有 `CHECKSUM:` 行 → “没有 CHECKSUM 行：pynpi 会忽略这类条目，URG 仍然生效”
  2. `INSTANCE` 不在 vdb 里，或 `MODULE` 在 vdb 里没有实例 → “vdb 里没有这个实例/模块”
  3. 为该作用域、该指标的任意一项生成参考行；它的 `CHECKSUM` 与条目所在段的不同 → “CHECKSUM 过期（旧 `a b`，现在 `c d`）：waiver 写好之后 RTL 改过了”
  4. 其余情况 → “CHECKSUM 一致，但这个条目已不存在”
- **输出格式**，每个文件按如下格式输出：

  ```
  # note: proj.el:14 excluded nothing: Block 17 "y = 2'd2;" (INSTANCE covfix.u_dut): CHECKSUM stale (file 1836372651 1089113957, design 2210…  1089…): RTL changed since the waiver was written
  # note: proj.el: 3 of 12 entries excluded nothing; `covq remap <vdb> proj.el` shows what they map to now
  ```

  - 每个文件最多列 20 条，多出的部分只按原因汇总条数。
  - 一条都没生效时，直接说“`proj.el`: none of its N entries excluded anything”，并给出主要原因。
- **依赖输出格式的读取方。** 表头前面多了 `#` 行之后：
  - `read_items`（`delta` 用来读 items 表）和 `read_ids`（`hits --ids` 用来读 id 列表）都要跳过以 `#` 开头的行；
  - MCP 保存的 `cov_items` 表也会带上这些行，`cov_delta` 必须仍能读取。

  `read_reasons` 不变：reasons 文件是人写的，不是 covq 的输出。
- **`exclude` 命令。** 它会先加载自己的 `--out` 文件，这个文件同样要逐条检查：RTL 改过之后，flow 自己写的 waiver 也会过期。
  - 如果 `--out` 里有没生效的条目，`exclude` **拒绝写入**：exit 1，什么都不写，输出 note，并提示“先 `remap` 旧文件，再 `exclude` 到一个新的 `--out`”。
  - 原因：`exclude` 用 `save_exclude_file(out, "w")` 把内存里的排除状态整份写回，pynpi 丢掉的条目不在内存里，写回时会从 flow.el 里悄悄消失，`reasons.tsv` 里却还留着。是否真会丢失尚待 THU 实测，但拒绝写入在两种情况下都安全。
  - 只读的命令仍然只告警。这里是写入，悄悄删掉 waiver 正是这次要避免的事。
  - 此条是我的决定。

第一步可以单独交付和合并，不依赖第二步。

### 第二步：`covq remap`

**用法：** `covq remap VDB OLD.el [--tests …] [--draft FILE]`。

- `--tests` 决定判断“已被覆盖”时看哪些 test，默认全部合并，与其他命令一致。
- 其他过滤选项不加。

**处理范围。** 只处理第一步判为没生效的条目。仍然生效的条目只在 note 里报个数，比如 `# note: 9 of 12 entries still apply`。

**配对方法。** `remap` 先照常加载 OLD.el，pynpi 只会应用其中仍然生效的条目。然后对每个失效条目，取出作用域内同一指标的全部项（任何状态都算），为它们生成参考行，再按上表的键比较。键相同的项就是候选。

| 结果 | 条件 | id 列 |
|---|---|---|
| `matched` | 恰好一个候选，而且它仍是空洞（`uncovered`） | 新 id |
| `now_covered` | 恰好一个候选，已被覆盖（在 `--tests` 里），说明这条 waiver 不再需要，或者这一项已经变得可达 | 该项的 id |
| `already_excluded` | 恰好一个候选，已被 OLD.el 里仍然生效的条目排除 | 该项的 id |
| `not_a_hole` | 恰好一个候选，状态是 `unreachable`、`uncoverable`、`illegal` 或 `ignored` | 该项的 id |
| `ambiguous` | 多个候选，其中至少一个仍是空洞。每个候选一行，不论状态，包括已被覆盖的那几处 | 各候选的 id |
| `no_hole` | 多个候选，都不是空洞。每个候选一行 | 各候选的 id |
| `gone` | 作用域还在，但找不到相同键的项 | `-` |
| `no_scope` | 实例或模块不在 vdb 里 | `-` |
| `unsupported` | 认不出条目种类，或者条目只有序号、没有可配对的文本（手写的 waiver 常见，如只有 `Block 17`）。不按序号配对 | `-` |

- 输出里另有一列 `status`，写候选当前的状态。
- 多个候选时，一律不自动选。旧 waiver 指的可能正是现在已被覆盖的那一处，自动选中剩下的空洞，就是“不经确认延续 waiver”。实测的例子：`"st <= S_IDLE;"` 在 `covfix.u_dut` 里出现了 3 次，这类条目交给 LLM 看源码来选。
- 以上分类是我的决定。
- `MODULE` 条目在该模块的每个实例里分别配对，每个实例一行。草稿里写的是实例级的 id，所以新 `.el` 会是 `INSTANCE` 形式，note 里要说明这一点。

**输出列：** `el_line result id status metric instance file line entry reason`。

- `file`、`line` 是新设计里那一项的位置，方便 LLM 直接去看源码。
- `entry` 是旧条目的文本。
- `reason` 是旧条目的 `ANNOTATION`，没有就留空。

**`--draft FILE`：**

- 只写 `matched` 的行，格式为 `id<TAB>reason`，表头是 `id\treason`。
- `reason` 一律以 `UNCONFIRMED: ` 开头，后面接旧 `ANNOTATION`；没有 `ANNOTATION` 就接 `migrated from OLD.el:L (<entry>)`。
- 已存在的文件不覆盖：命令报错退出，不写任何东西。
- 用法是：LLM 逐条对照新代码确认，删掉前缀或改写理由，再增删行，然后交给 `covq exclude --ids FILE --out flow.el`。`now_covered` 的项 `exclude` 本来就会拒绝，所以草稿里不写。

**确认靠机制强制（用户选定）。**

- `exclude` 读 `--ids` 时，凡是理由以 `UNCONFIRMED:` 开头的（去掉首尾空白后比较，不分大小写），一律拒绝：exit 1，列出这些 id，什么都不写。
- 这样，草稿原样交给 `exclude` 必然失败，过期 waiver 不可能不经确认就被延续。
- 测试要覆盖三点：草稿原样提交被拒；删掉前缀后能通过；大小写变体也被拒。

**项目 `.el` 的清理。** note 里列出旧文件中可以删的行号，比如 `# note: lines to drop from proj.el after migrating: 14 18 21`。covq 不改那个文件。

- 删行清单只收两类条目：有 CHECKSUM 但已过期或条目已不存在的（第一步原因 3、4），以及 `no_scope` 的。
- 没有 CHECKSUM 的条目和 `unsupported` 的条目**不进**删行清单，因为 URG 仍然应用它们，签核结果依赖它们。它们照样出现在 `remap` 的结果里：能配对的话，迁到 flow.el 后 covq 与 URG 就一致了；项目 `.el` 里的原行留不留，由人决定。note 里要把这个区别说清楚。
- 此条是我的决定。

**MCP。** `cov_remap` 会自动生成。带 `draft` 参数时会写文件，所以把它和 `exclude` 一样标成写入类工具：`build_tools` 里 `exclude` 的判断改成 `exclude`、`remap` 两个。

### 测试

- **本机单元测试（纯 Python）：**
  - `.el` 拆分：覆盖 Verdi 写出的各种段、covergroup 嵌套、`ANNOTATION`、认不出的行、没有 CHECKSUM 的文件；
  - 各指标配对键的提取，以及按键配对的结果分类；
  - note 的格式与 20 条截断；
  - `read_items` 与 `read_ids` 跳过 `#` 行。
- **THU，第一步：** 用 covfix 和同一组变体（正常、`MODULE`、没有 checksum、checksum 过期、不存在的条目、不存在的实例）检查 note 的内容、条数和原因分类，并确认正常 `.el` 不产生任何 note。
- **THU，第二步：** 新做一个“RTL 改过”的 fixture `covfix2`，在 covfix 基础上做以下改动：
  - 插入几行，让 Block 和 Branch 的序号后移；
  - 删掉状态 `S_ERR` 的一个转移；
  - 把 `tied` 改名；
  - 让原本是空洞的一处变成能覆盖到。

  编译出 `covfix2.vdb`，用在 covfix 上生成的 waiver 跑 `remap`，检查每条的结果分别是 `matched`、`ambiguous`、`now_covered`、`gone`，以及 `--draft` 写出的文件能被 `exclude` 接受。
- **MCP：** `cov_items` 保存的表带 note 时，`cov_delta` 仍能读取；`cov_remap` 的参数映射与写入标注正确。

### 文档

在 vcs-coverage-tool 的 `SKILL.md` 里补充：

- 问题表加一行：“waiver 里哪些条目失效了，它们现在对应什么” → `remap`；
- Exclusions 一节写明：pynpi 会丢弃哪几类条目；note 是什么样子；迁移流程（`remap --draft` → 逐条对照新代码确认并去掉 `UNCONFIRMED:` → `exclude` → 删掉项目 `.el` 里清单列出的旧行）；
- Common mistakes 加一条：有 note 时，不要把 covq 的数字当作签核数字，以 URG 为准。

## 留给实现者决定

- **参考行生成的范围。** tgl、fsm、group 的键用 `items` 已有的字段（`group`、`item`）就能拼出来，可以只为 line、branch、cond 生成参考行，以节省时间。前提是拼出来的键与参考行里的一致，这一点需要验证。
- **缓存。** 真实设计、大 waiver 下的耗时如果影响使用，可以在后台进程里缓存检查结果：键是 `.el` 路径、大小、mtime 加上 vdb 的 mtime。第一步的结果与 `--tests` 无关，因为 waiver 是否匹配只由设计决定。
- **`ambiguous` 候选的排序。** 例如按与旧序号的距离排。
- **实例不存在的处理。** 作用域实例不存在时，`walk` 现在会 `die(2)`。逐条检查和 `remap` 都要先判断实例是否存在，不能让整个命令因此退出。
- **`Condition` 与 `Assert` 条目的配对键**：在 THU 上实测格式后确定。
