# 行的写法

本文件讲 `checkers` 表每一列怎么写、命令怎么拼，并给出 6 个完整的行例子（ARB、DISP、ORD、RACE、CANCEL，以及一个阈值由 CSR 设定的 LAT）、1 个 pending 例子和几个 sections 例子。例子里的引文都摘自 ctxsw_hub 的 SPEC.md，已经过工具的引文核对。

命令中的 `<chkgen>` 代表派发文档里 chkgen.py 的完整路径，`<chk>` 代表 chk 目录的完整路径。执行前把它们换成真实路径，尖括号不能留在命令里。

---

## 1. 命令

下面单引号里的 `<…>` 是要换成真实内容的部分。加一行的完整命令见第 9 节。

```bash
# 改一行（Chk_ID 是主键，不能用 set 改；改 Category 的限制见下面的"改类别"）
python3 <chkgen> set checkers --dir=<chk> --as-stage=1 --key=Chk_ID=CHK_GATE_004 --set='Property=<新的 Property>'
# 删一行（只在 Chk_ID 写错、或要换成另一个类别缩写时用，删后用新编号重新 add）
python3 <chkgen> delete checkers --dir=<chk> --as-stage=1 --key=Chk_ID=CHK_GATE_004
# 登记开放问题（Status=pending 或含 ? 的行都要有）
python3 <chkgen> pending --dir=<chk> --as-stage=1 --chk=CHK_LIVE_001 --ref='§16 写回最终完成' --question='<一行问题>'
# 看已经写入的行；找本类当前最大编号
python3 <chkgen> query checkers --dir=<chk> --where=Category=DISP --fields=Chk_ID,Spec_Ref
# 找有没有行已经引用了某句原文（~ 表示"包含"）
python3 <chkgen> query checkers --dir=<chk> --where='Spec_Quote~只在该周边处于 ON 时进行' --fields=Chk_ID,Spec_Ref
```

- 每列一个 `--set`。含空格、`|`、`;`、`?`、花括号、反引号的值整体加单引号，例如 `--set='Threshold=?'`。
- 值里有单引号 `'` 时，在单引号包住的值里写成 `'\''`。
- **编号**：Chk_ID 是 `CHK_<类别>_<三位数字>`，类别必须和 Category 一致（`NEW:<名称>` 用 `CHK_NEW_<NNN>`）。先 query 本类已有的最大编号，往后顺延。`add` 报 `already exists` 就换下一个编号，**不要用 set 覆盖已有的行**——那是别的规则。
- **改类别**：Chk_ID 的类别部分必须与 Category 一致，所以 `set` 只能在改完后 Chk_ID 仍然一致时改 Category（实际上只有 `NEW:<名称>` 之间改名）。其他情况先 `delete` 旧行，再按新类别取新编号 `add`。工具拒绝删除 Fix_Count>0 或处于重抽中的行。**重抽模式下类别错了，交给人处理。** **不要改 Category**（`set` 会拒绝与 Chk_ID 不一致的类别）。Category 保持原值，所以这一行不会出现 schema 错误。只改其他列（按引文把能改对的都改对），Status 设为 `pending`（不能留 `draft`），用 `pending` 子命令登记问题"类别应为 <X>（<理由>），需人工处理"，并在报告的"需要人工处理"一节写明。也不要 delete 再 add：重抽的行 Fix_Count ≥ 1，工具拒绝删除。人通过 pending.md 和报告看到这一条，工具里没有别的办法。

## 2. 各列速查

| 列 | 写法 | 对应的 lint |
|---|---|---|
| `Chk_ID` | `CHK_<CAT>_<NNN>`，与 Category 一致 | `schema/invalid` |
| `Spec_Ref` | `§<号>` + 空格 + 简短描述，例如 `§5 提取仲裁必须发生（§15 候选、§24 ON）`。**第一个词是这一行的核心句子所在的小节**，工具按它统计小节覆盖 | `s1/spec-ref`、`s1/section-uncovered` |
| `Spec_Quote` | 原文逐字复制；多段之间用"空格、两条竖线、空格"连接（第 7 节） | `s1/quote-not-found` |
| `Category` | 20 类缩写之一，或 `NEW:<名称>` | `s1/bad-category`、`s1/new-category` |
| `Property` | 一句话：前提成立时必须成立的结论（第 3 节） | `s1/rtl-name` |
| `Preconditions` | 触发和前提条件逐条列出（第 4 节）；确实没有写"无" | `s1/rtl-name` |
| `Switches` | `名=值@§号`，多个用 `;` 分隔；doc 没答案写 `名=?`（第 5 节） | `s1/pending-missing` |
| `Threshold` | `<n>@§<号>`、`csr:<寄存器名>@§<号>`（都不带空格）、`?`，或留空（第 6 节） | `s1/threshold-form`、`s1/threshold-empty` |
| `Status` | `draft`；含 `?` 的行写 `pending` 并登记 pending | `s1/status-empty`、`s1/pending-missing` |

## 3. Property

- 形式：**"<触发/时刻> 时，<被检查的事件或量> 必须 / 不得 / 等于 <…>"**。DISP 写"必须发生"，GATE 写"不得发生"，ARB 写"被选者满足…"，ORD 写"Y 必须晚于 X"。
- **一行 = 一个触发条件 + 一个被检查的事件或量。** 一句话里列了几个事件，就写几行；几个结论观测点不同（一个看计数器、一个看完成 status），也分行。
- 只用 doc 中出现过的概念名和信号名：`候选 job`、`eprio`、`队头`、`prb_sch_pick`、`ext_req[p]`、`SLOT_STATE[s]`、`IRQ_STAT.ERRJOB`。
- **不要写 RTL 风格的名字**：以 `_q`、`_r`、`_d`、`_ff`、`_reg`、`_nxt` 结尾的词，或"名字[数字"（`prio[1:0]`、`CMD[12]`）都会触发 `s1/rtl-name`。位号写成"bit 3""CMD 的 bar 位"。你不知道 RTL 里叫什么，也不需要知道：信号由阶段 2 去找。
- **不重算复合决策。** 候选集合、eprio、空闲 lane、牺牲者这类由多个条件合成的量，直接写 doc 的名字；不要把公式抄进 Property（`eprio = min(3, …)`），也不要描述一个"影子模型"去重建 slot 状态。
- 坏：`若 prb_sch_pick=1，则下一拍 disp_valid=1`（只是 LAT，DUT 从不 pick 时永远沉默）。好：DISP 写"候选存在、条件全部成立的每一拍，本拍必须发生调度选择"，LAT 另写一行。

## 4. Preconditions

- 列出 doc 给的**全部**条件：资源可用、有待处理的请求、没有阻塞条件，包括**后文修订加上的条件**（"只在该周边处于 ON 时""限速开启时需要 tokens>0""lane 必须使能"）。漏一条，checker 就会在 DUT 合法阻塞的拍误报。
- 排除条件也要写：同拍组合的例外（"与 abort 同拍接纳的 job 不在此列"）、环境义务（"环境履行第 22 节义务"）。
- 激活统计数的就是 Preconditions 成立的次数。ARB 行写上"本拍候选不止一个"，否则统计里混进了没有竞争的拍。
- doc 写"用第 t 拍开始时的值"时照写，并在 Switches 里写 `sample=t_start@§x`。

### doc 定义的术语：内联定义

Property 或 Preconditions 里出现 doc 在别处定义的术语（"进展事件""队头""限速开启"），不要只写术语：

1. 把定义用 doc 的措辞写进 Preconditions（或 Property）；
2. 把给出定义的那一句原文用 ` || ` 追加进 Spec_Quote（`docs.quote_found` 能在登记的 doc 里找到它，否则 `s1/quote-not-found`）。

阶段 3 不查术语，行里没写明就只能转 pending。例（ctxsw_hub SPEC §18 与 §7 的两句定义，已用 `quote_found` 核对；命令示意，只列相关列）：

```bash
  --set='Spec_Quote=**调度**另加条件：限速开启时需要 `tokens>0`（第 18 节）。候选存在但无 token 时不算调度选择，抢占判定照常进行。 || CSR `RATE_BURST`（0 表示关闭）、`RATE_PERIOD`。 || 某 tid 的未完成 job 中 seq 最小者称为该 tid 的**队头**。' \
  --set='Preconditions=限速开启（CSR RATE_BURST≠0；0 表示关闭）；tokens=0；本拍存在调度候选。候选需是其 tid 的队头：该 tid 的未完成 job 中 seq 最小者。' \
```

只写"限速开启且 tokens=0"，阶段 3 看不到"限速开启"指什么，也不会去 doc 里找，这一行就会转 pending。

## 5. Switches（语义开关）

语义开关是不能从 RTL 推出、必须由 doc 回答的选项。对每一行逐个问下表中适用的开关：doc 有答案就写 `名=值@§号`，没有就写 `名=?`。

| 开关 | 问题 | 常见答案出处 |
|---|---|---|
| `sample` | 决策读的是第 t 拍开始时的值，还是本拍新写入的值？ | 全局时序约定（ctxsw_hub §0："所有决策读取第 t 拍开始时的寄存器状态"） |
| `visible` | 结果从哪一拍起可见？同拍释放的资源本拍能否使用？ | 全局时序约定（"结果从 t+1 拍起可见"） |
| `winner` / `same_cycle_*` | 两个事件同拍时谁生效？ | 同拍生效顺序小节（ctxsw_hub §13）、"冲突时…优先" |
| `prio` / `tie` | 比较用哪种优先级？相同时怎么选？ | 仲裁小节及其修订 |
| `ref_edge` / `exact` | 时延从哪一拍起算？恰好还是至多？ | "从 t+1 拍起""N 拍内" |
| `strict` / `match` | 严格晚于还是允许同拍？两端事务按什么标识配对？ | 完成、写回、队头的定义 |
| `scope` | 取消、门控作用于哪些事务？ | "作用于第 t 拍开始时 tid 相同的所有 job" |
| `wrap` / `sat` / `clear_on_write` | 计数器回绕还是饱和？写清零吗？ | CSR 表"说明"列 |
| `power` / `cand` 等修订开关 | 后文修订是否改变了生效范围或候选条件？ | v2/v3 修订小节 |

- 全局约定和同拍顺序小节会内嵌在每一批的派发文档里，开关的答案先去那里找。
- 裁决明确"两种读法都接受"时写 `名=A|B@§号`（checker 两种都放行）。`|` 只用于这种情况，列举多个触发条件不要用 `|`。
- `?` 只用来表示开放问题：Switches 和 Threshold 里出现任何 `?`，lint 都要求 pending 中有这一行的条目。
- 命名用简短的英文小写加下划线（`same_cycle_admit`），值也用简短的词（`t_start`、`not_cancelled`）。

## 6. Threshold（阈值）

按 doc 给界的方式三选一：

| doc 怎么给界 | Threshold | 例子 |
|---|---|---|
| 给了拍数或参数值 | `<n>@§<号>` | `0@§5`（"必须发生，不得延后"，即当拍）、`1@§8`（"t+1 拍起"）、`6@§1`（参数 MAXW=6） |
| 界由 doc 点名的 CSR 在运行时设定 | `csr:<寄存器名>@§<号>` | `csr:TMO@§5`（"第 q+TMO+1 拍"，见例 6）、`csr:STARVE_TH@§26`、`csr:RUN_TMO@§19`、`csr:PD_IDLE@§24` |
| 既没给数，也没点名 CSR（"若干拍""不能永久"） | `?`，Status=pending，用 `pending` 子命令登记问题 | 第 10 节的 LIVE 例子 |

- 两种格式中间都不加空格。寄存器名只能有大写字母、数字、下划线，按 doc 的写法照抄（写 `TMO`，不写 `CSR.TMO`）。
- CSR 的特殊取值（"0 表示关闭"）写进 Preconditions（"TMO≠0"），不写进 Threshold。
- `?` 的问题里**不写你猜的数，也不写"建议取 1000"**。
- 其他类别（ARB、ORD、RACE、CANCEL…）通常没有阈值，留空。STARVE、QSC 等类别的行如果 doc 给了界，也按上表写。

## 7. Spec_Quote

- **逐字复制**。工具比较时忽略空白、换行、`*`、反引号和 `|`，并把全角/半角字符统一，所以可以去掉 `**` 加粗和反引号、把跨行的一句写成一行；其他字一个都不能改：不能改标点、不能缩写、不能加省略号把两句拼成一段。
- 每段至少 6 个字（去掉空白和标记后），太短的段会被判为找不到。
- 引用表格时只复制单元格里的文字，不要带 `|`。
- 多段之间用 ` || `。一段可以是半句，但必须是原文中连续的一段。
- **分层 doc**：后文版本（v2、v3、"对前文的修改"、"与前文冲突时以本部分为准"）对这条规则的修订，必须和原句一起引用，Property 和 Preconditions 按修订后的含义写。具体步骤：
  1. 看派发文档的"关联小节"：它们是工具按小节号找到的、提到本批小节的后文，逐一判断是否修改了你正在写的规则。
  2. 再看 `sections --dir=<chk>` 列出的标题，标题与这条规则相关、但没有内嵌的后文小节，用 `sections --dir=<chk> --show=<号>` 读出来。修订不一定写明小节号（例如 v2 直接改写 status 编码）。
  3. 修订"替换"了原句：被替换的原句不能单独成行；按替换后的文本写，引用里带上替换句。
  4. 修订增加了等效的新触发（"写 CANCEL 产生与第 6 节 abort 相同的效果"）：把它加进同一行的引文和前提。
- 派发文档或 `--show` 给出了登记为裁决（ruling）的文档原文时，它是合法来源，并且优先于规格原文：Spec_Quote 取裁决原文，被它覆盖的规格原句也一起引用，Property 按裁决写。没有出现在这两处的文档（例如没登记的 TRIAGE.md）不读。

## 8. 行的归属和已有行

- 只为**本批小节**写行：Spec_Ref 的第一个词是本批的小节号。关联小节只用来查修订和前提；关联小节自己的新规则由它所在的批次写。
- 写之前先 query 有没有行已经引用了同一句原文（`--where='Spec_Quote~<原文片段>'`）。已有就不重复写。
- 本批是修订小节（例如 v2 的"对前文的修改"）时，逐条看它的内容：
  - 修改的是前文规则，且已有行（别的批次写的）引用了被修改的原句：这行已经引用了这句修订就跳过；没有引用，就用 `set` 把修订句追加进那一行的 Spec_Quote，并按修订改写 Property/Preconditions（Status 仍为 draft 或 pending）。
  - 修订小节写完后，如果它的内容全部并入了别的小节的行，没有一行的 Spec_Ref 以它开头，就按第 11 节的条件写 `rows`：每一句规则都要各自查到引用它的行。
  - 前文没有的新规则：正常写行，Spec_Ref 用本修订小节的号。
- `add` 报 `already exists`：换编号，不要 set。

---

## 9. 完整的行例子

### 例 1 · ARB：调度选择的优先级（§7，经 §15、§23 修订）

原文 §7 一段话里有几条规则，拆成几行：

| 原文 | 行 |
|---|---|
| "至多做一次派发选择（必须发生）" | `DISP`：条件全部成立的每一拍必须调度选择 |
| "选 prio 最高者，prio 相同选 seq 最小者" | **`ARB`：本例** |
| 被选者必须满足"候选 job 需同时满足…" | `ARB`：被选 job 必须是候选（资格） |
| "lane 取 `lmask` 中序号最小的空闲 lane" | `ARB`：lane 选择 |
| 静默非 RUN 或 `ctrl_pause=1`；§15 限速开启且 tokens=0 | `GATE`：每个阻塞条件一行，不得调度选择 |
| "从 t+1 拍起 job 进入 DISPATCH，lane 变忙" | `LIFE`（经 SLOT_STATE） |

§15 把调度中的 prio 改成 eprio，§23 要求 lane 必须使能——两句都要引用。eprio 的值怎么算（§17 的公式）不写进这一行。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_ARB_001 \
  --set='Spec_Ref=§7 调度选择优先级（§15 eprio、§23 lane 使能）' \
  --set='Spec_Quote=候选 job 需同时满足：处于 READY、是其 tid 的队头、`lmask` 中存在空闲 lane。 || 选 prio 最高者，prio 相同选 seq 最小者。 || **调度和抢占中的 prio** 用有效优先级 eprio（第 17 节），比较 `V.prio < J.prio` 时左边用 V 的原始 prio，右边用 J 的 eprio。 || 调度和抢占中，“空闲 lane”和被选 lane 都必须使能（用第 t 拍开始时的值）。' \
  --set=Category=ARB \
  --set='Property=调度选择拍，被选 job 的 eprio 不低于本拍任何其他候选 job 的 eprio；eprio 相同时，被选 job 的 seq 最小。' \
  --set='Preconditions=第 t 拍发生调度选择（prb_sch_pick=1）；本拍候选 job 不止一个。候选指：处于 READY、是其 tid 的队头、lmask 中存在使能的空闲 lane。' \
  --set='Switches=prio=eprio@§15;tie=seq_min@§7;sample=t_start@§0' \
  --set=Status=draft
```

### 例 2 · DISP：提取仲裁必须发生（§5，经 §15、§24 修订）

"（必须发生）"是 DISP 的信号。§15 替换了候选条件，§24 把"必须发生"限定在周边处于 ON 时——不写进前提，checker 会在周边下电时误报。Threshold 是 0：条件成立的当拍就必须仲裁。

同一句还拆出：`ARB`（选 seq 最小的候选）、`GATE`（周边不在 ON 时不得仲裁，§24）、`GATE`（引擎非空闲时不得再仲裁，"同时只服务一个 job"）、`LAT`（仲裁拍为 t 时 t+1 拍起 `ext_req[p]=1`，`1@§5`）。"保持到 ext_ack 握手"是单接口规则，记 sections `interface`。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_DISP_001 \
  --set='Spec_Ref=§5 提取仲裁必须发生（§15 候选、§24 ON）' \
  --set='Spec_Quote=引擎空闲时，第 t 拍在“EXTRACT 且 p 待提取”的 job 中选 seq 最小者（必须发生）。 || 之后下一拍引擎空闲，可以仲裁。 || **提取候选（替换第 5 节“仲裁”的候选条件）。** job J 对周边 p 是候选，需同时满足： || 候选中选 seq 最小者，必须发生。 || 第 5 节提取仲裁和第 16 节写回仲裁只在该周边处于 ON 时进行，“必须发生”也只在 ON 时要求。' \
  --set=Category=DISP \
  --set='Property=前提成立的每一拍，本拍必须发生一次周边 p 的提取仲裁（prb_ext_pick[p]=1），不得延后。' \
  --set='Preconditions=第 t 拍开始时周边 p 的提取引擎空闲；存在对 p 的提取候选（第 15 节条件 1–5）；周边 p 处于 ON。' \
  --set='Switches=cand=sec15_cond1_5@§15;power=on_only@§24;idle_after_last=next_cycle@§5;sample=t_start@§0' \
  --set=Threshold=0@§5 \
  --set=Status=draft
```

### 例 3 · ORD：写回完成之前不得完成（§16）

X 是写回接口 `wb_*[p]` 上的末字握手，Y 是完成接口 `cpl_*` 上的握手——两个**不同接口**上的事务，有因果先后。对比：`prb_wb_pick[p]` 之后 t+1 拍起 `wb_valid[p]=1` 是同一引擎内的固定时延（`LAT`）；`wb_valid` 保持到握手是单接口规则（`interface`）。两者都不是 ORD。

两端按 tid 配对：同一 tid 只有队头 job 能离开 READY（§2、§7），所以 `match=tid`。"WRITEBACK 不受 abort 影响"去掉了 abort 例外；后文 §25 的 CANCEL 与 abort 效果相同，也一起引用。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_ORD_001 \
  --set='Spec_Ref=§16 写回全部完成后才完成（§25 CANCEL）' \
  --set='Spec_Quote=否则从 t+1 拍起进入 WRITEBACK，lane 从 t+1 拍起空闲。 || 全部脏段写完的拍记为 t：job 从 t+2 拍起进入 DONE，t+1 拍仍处于 WRITEBACK。WRITEBACK 不受 abort 影响。 || 完成引擎空闲时，第 t 拍在“DONE 且是 tid 队头”的 job 中选 seq 最小者（必须发生） || 某 tid 的未完成 job 中 seq 最小者称为该 tid 的**队头**。 || 写 CSR `CANCEL`（`wdata[2:0]` 为 slot 号）对该 slot 的 job 产生与第 6 节 abort 相同的效果' \
  --set=Category=ORD \
  --set='Property=该 job 的完成握手必须严格晚于它每个写回包的末字握手（wb_last 握手）；还有写回包没有握手末字时，不得出现该 job 的完成握手。' \
  --set='Preconditions=该 job 在 exec_done 拍处于 RUN、exec_err=0 且有脏段，因而进入 WRITEBACK。' \
  --set='Switches=match=tid@§2;strict=yes@§16;abort=no_effect@§16;cancel_csr=same_as_abort@§25' \
  --set=Status=draft
```

### 例 4 · RACE：abort 与调度选择同拍（§13 推论）

同拍顺序小节里的每一种组合各写一行。本行是"abort 与调度选择同拍"；同一推论的后半句"abort 与提取选择同拍"另写一行；§25 规定 CANCEL 写按第 13 节第 4 项生效，也排在决策之后，"CANCEL 写与调度选择同拍"再写一行。§15 只往第 6 项加了事件，不影响本行。

第三段引文是 §6 表格中 READY 一行的单元格文字（不带 `|`）：它说明如果 abort 生效会发生什么，本行检查的正是它不发生。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_RACE_001 \
  --set='Spec_Ref=§13 推论 abort 与调度选择同拍' \
  --set='Spec_Quote=决策：调度、提取、抢占、完成选择 || 推论：abort 与调度选择同拍时选择获胜，abort 对该 job 无效。 || 从 t+1 拍起进入 DONE，status 并入 ABORT' \
  --set=Category=RACE \
  --set='Property=abort 对被选中的 job 无效：该 job 照常被派发（被选 lane 从 t+1 拍起发出它的派发 header），不因这次 abort 进入 DONE。' \
  --set='Preconditions=第 t 拍 abort_valid=1；第 t 拍发生调度选择（prb_sch_pick=1）；被选 job 的 tid 等于 abort_tid。' \
  --set='Switches=winner=sch_pick@§13' \
  --set=Status=draft
```

### 例 5 · CANCEL：abort 后进行中提取的响应不存（§6，经 §13、§25）

§6 表格 EXTRACT 一行的"全部忽略（不存、不计错、不计溢出、不重试、超时不计入 status）"按观测点拆成三行：

| 结论 | 观测点 | 行 |
|---|---|---|
| 不存 | PERI_WORDS（§21 定义为实际存入 slot 的字数） | **`CANCEL`：本例** |
| 不计错、不计溢出、超时不计入 status | 完成 status | `CANCEL`：status 不因这些字并入 EXTERR、OVF、TIMEOUT |
| 不重试 | 提取仲裁 | `CANCEL`：该周边不再为这个 job 发起提取 |

"未开始的提取不再发起"、"排空后结束"（§5：已 abort 时 status 并入 ABORT，t+2 拍起进入 DONE）又是另外的 `CANCEL`、`STATUS`、`LIFE` 行。§13 给出两个同拍开关；§25 的 CANCEL 写是等效的新触发，写进同一行。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_CANCEL_001 \
  --set='Spec_Ref=§6 abort 后进行中提取的响应不存（§13 同拍、§25 CANCEL）' \
  --set='Spec_Quote=作用于第 t 拍开始时 tid 相同的所有 job || 进行中的不撤回，响应继续接收但全部忽略（不存、不计错、不计溢出、不重试、超时不计入 status） || 因此与 abort 同拍接纳的 job 不被取消 || abort 与提取选择同拍时，该周边提取照常发起，响应被忽略。 || 写 CSR `CANCEL`（`wdata[2:0]` 为 slot 号）对该 slot 的 job 产生与第 6 节 abort 相同的效果，slot 空闲时无效果。 || 实际存入 slot 的上下文字数（被重试丢弃的也计入）' \
  --set=Category=CANCEL \
  --set='Property=abort（或 CANCEL 写）作用到处于 EXTRACT 的 job 之后，它进行中的提取包的响应字照常被接收，但不存入 slot：这些字的接收拍 PERI_WORDS[p] 不增加。' \
  --set='Preconditions=第 t 拍 abort_valid=1，该 job 第 t 拍开始时处于 EXTRACT 且 tid 等于 abort_tid（或第 t 拍接受了指向该 job 所在 slot 的 CANCEL 写）；该 job 对周边 p 有进行中的提取，含与 abort 同拍发起的提取。与 abort 同拍接纳的 job 不在此列。' \
  --set='Switches=scope=t_start@§6;same_cycle_ext_pick=issued_then_ignored@§13;same_cycle_admit=not_cancelled@§13;cancel_csr=same_as_abort@§25' \
  --set=Status=draft
```

### 例 6 · LAT：阈值由 CSR 设定（§5 超时）

"第 q+TMO+1 拍"的界是 CSR TMO 的运行时值，doc 点名了这个寄存器，所以 Threshold 写 `csr:TMO@§5`，不写 `?`，也不自己挑一个数。"0 表示关闭"写进 Preconditions。"以当拍开始时的 TMO 为准"写成开关。

同一段还拆出：`CNT`（TMO_CNT 等于 `ext_cancel` 次数，§21）、`STATUS`（job 的 status 并入 TIMEOUT）、`CANCEL`（当前包的字丢弃、不重试）。"这一拍 `ext_req[p]=0`、`rsp_ready[p]=0`"只涉及周边 p 自己的接口，记 sections `interface`。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_LAT_001 \
  --set='Spec_Ref=§5 提取超时取消' \
  --set='Spec_Quote=令 `TMO=CSR.TMO`，0 表示关闭。进展事件指 ext 仲裁拍、ext 握手拍、响应字接收拍。 || 设最后一次进展在第 q 拍，若 q+1 到 q+TMO 拍都没有进展，则在第 q+TMO+1 拍 `ext_cancel[p]=1`（单拍）， || 无进展的判断以当拍开始时的 TMO 为准：TMO 被改小时，只要已无进展的拍数不小于当前 TMO，下一拍就取消。' \
  --set=Category=LAT \
  --set='Property=周边 p 的最后一次进展在第 q 拍、此后连续 TMO 拍没有进展时，恰好在第 q+TMO+1 拍 ext_cancel[p]=1（单拍）；在此之前不得出现 ext_cancel[p]。' \
  --set='Preconditions=TMO≠0；周边 p 的提取引擎非空闲（有进行中的提取）。进展事件为 p 的 ext 仲裁拍、ext 握手拍、响应字接收拍。' \
  --set='Switches=exact=yes@§5;tmo_sample=t_start@§5;ref_edge=last_progress@§5' \
  --set=Threshold=csr:TMO@§5 \
  --set=Status=draft
```

## 10. pending 例子：doc 没有给出上界

§22 只说 `wb_ready`"不能永久为低"，没有数值。Threshold 写 `?`，Status=pending，紧接着登记问题；问题里不提猜测的数值。

```bash
python3 <chkgen> add checkers --dir=<chk> --as-stage=1 \
  --set=Chk_ID=CHK_LIVE_001 \
  --set='Spec_Ref=§16 写回最终完成（§22 环境契约、§24 ON）' \
  --set='Spec_Quote=全部脏段写完的拍记为 t：job 从 t+2 拍起进入 DONE || `wb_ready` 可任意背压，但不能永久为低。 || 第 5 节提取仲裁和第 16 节写回仲裁只在该周边处于 ON 时进行，“必须发生”也只在 ON 时要求。' \
  --set=Category=LIVE \
  --set='Property=进入 WRITEBACK 的 job 必须在 Threshold 拍内进入 DONE。' \
  --set='Preconditions=该 job 处于 WRITEBACK；环境履行第 22 节义务（wb_ready 不永久为低）；它的脏段所在周边处于 ON 或能回到 ON。' \
  --set='Threshold=?' \
  --set=Status=pending
python3 <chkgen> pending --dir=<chk> --as-stage=1 --chk=CHK_LIVE_001 --ref='§16 写回最终完成' \
  --question='doc 只说 wb_ready 不能永久为低，没有给出写回完成的拍数上界；LIVE 检查的上界取多少拍，或按什么规则由背压时长推出'
```

## 11. sections 例子

本批每个小节最后都要有归属。`Doc` 用派发文档 `=== SPEC.md §5 提取 ===` 标题行里的文件名，`Title` 用其中的小节标题。

```bash
# 没有行为规则
python3 <chkgen> add sections --dir=<chk> --as-stage=1 --set=Doc=SPEC.md --set=Section=§1 --set=Title=参数 \
  --set=Disposition=none --set='Note=只定义参数值，没有行为规则；参数值作为其他行的阈值来源（例如 6@§1）'
python3 <chkgen> add sections --dir=<chk> --as-stage=1 --set=Doc=SPEC.md --set=Section=§14 --set=Title=环境契约 \
  --set=Disposition=none --set='Note=环境对 DUT 的义务，不是 DUT 行为；供 LIVE/DISP 行的前提和裁判引用'
# 含接口规则（不管本节有没有行为规则的行）
python3 <chkgen> add sections --dir=<chk> --as-stage=1 --set=Doc=SPEC.md --set=Section=§5 --set=Title=提取 \
  --set=Disposition=interface --set='Note=接口规则 2 条：ext_req 保持到 ext_ack 握手；rsp_ready 从握手后下一拍保持到 rsp_last。判定接口：周边 p 的提取接口（ext_* 是它的请求通道，rsp_* 是它的响应通道，两组信号连的是同一个周边 p，算一个接口），只凭它的信号即可判定。本节行为规则见 CHK_DISP_001 等'
```

`rows` 很少用到：只有一个修订小节的**每一句**规则都只是修改前文规则、并入了别的小节的行时才用。做法如下（模板，`<…>` 换成真实内容）：

```text
# 1. 本小节的每一句规则各查一次，片段取该句中不含 ** 和反引号的一段
python3 <chkgen> query checkers --dir=<chk> --where='Spec_Quote~<第 1 句中的一段>' --fields=Chk_ID
python3 <chkgen> query checkers --dir=<chk> --where='Spec_Quote~<第 2 句中的一段>' --fields=Chk_ID
# 2. 每一句都查到了行，才写 rows；Note 按句列出 Chk_ID
python3 <chkgen> add sections --dir=<chk> --as-stage=1 --set='Doc=<文件名>' --set='Section=<小节号>' --set='Title=<标题>' \
  --set=Disposition=rows --set='Note=第 1 句（<句首几个字>）→ <Chk_ID>；第 2 句（<句首几个字>）→ <Chk_ID>、<Chk_ID>'
```

反例：ctxsw_hub 的 §15 不能写 `rows`。它的修订（提取候选、eprio）虽然并入了 CHK_DISP_001、CHK_ARB_001，但它还有前文没有的新规则（接纳选队列、hq_streak、ECC、CRC），要为它们写 Spec_Ref 以 §15 开头的行。有了这些行，§15 就已经被覆盖，不需要 sections 行。

- `interface` 的 Note 必须写出判定所用的**那一个接口**。规则涉及两个接口，或者一个接口加探针、CSR、内部状态（例如"提取仲裁拍之后 t+1 拍起 ext_req[p]=1"这条规则还用到了提取仲裁探针 prb_ext_pick，所以写 LAT 行），就不是 interface，要写行。
- `rows` 要求本小节的**每一句**规则都各自查到引用它的行，Note 按句列出 Chk_ID；有一句查不到就不能写。`query` 的 `~` 是按原样做子串匹配，片段要取不含 `**` 和反引号的一段。

doc 有规则编号（形如 `C1`、`V3`）时，interface 的 Note 里要写出编号，否则 `s1/rule-id-uncovered` 报 ERROR。

## 12. lint 代码

运行 `python3 <chkgen> lint --dir=<chk> --stage=1`。ERROR 的唯一出口是把内容改对；WARN 的唯一出口是在报告里书面说明。只处理与本批小节、本批行有关的问题；其他批次的小节造成的 `s1/section-uncovered` 在报告里点名即可。

| 代码 | 级别 | 意思 | 正确的修法 | 不许的修法 |
|---|---|---|---|---|
| `s1/quote-not-found` | ERROR | 某段引文不是原文的子串（或短于 6 个字） | 回到原文重新逐字复制；去掉自己加的省略号、改过的标点、表格的竖线 | 删掉这行；改成 interface；换成意思相近的自编句子 |
| `s1/spec-ref` | ERROR | Spec_Ref 不是"§号 + 空格 + 文字" | 改成 `§7 调度选择…` | — |
| `schema/invalid` | ERROR | Chk_ID 与 Category 不一致、Category 非法、必填列为空 | Chk_ID 错：delete 再用正确编号 add；Category 错：按第 1 节"改类别"处理（通常 delete 再用新类别的新编号 add）。**重抽模式例外**：从不 delete 再 add，也不改 Category，按第 1 节上报人工处理；Category 保持原值时这一行不会出现本 ERROR | 只改 Category 不改 Chk_ID |
| `s1/bad-category` | ERROR | 类别不在 20 类中，也不是 `NEW:<名称>` | 改成正确缩写 | — |
| `s1/new-category` | WARN | 用了 `NEW:` 类别 | 报告中写明 20 类为什么都不适用 | — |
| `s1/pending-missing` | ERROR | 有 `?` 或 Status=pending，但 pending 中没有这一行 | 运行 `pending` 子命令登记问题 | 把 `?` 换成猜的值 |
| `s1/threshold-form` | ERROR | Threshold 不是 `<n>@§<号>`、`csr:<寄存器名>@§<号>` 或 `?` | 去掉空格，写成 `0@§5` 或 `csr:TMO@§5`；寄存器名只用大写字母、数字、下划线 | — |
| `s1/threshold-empty` | WARN | LAT/DISP/LIVE 行没有阈值 | 按第 6 节补上：doc 的数值、`csr:<寄存器名>@§<号>`，或 `?` 加 pending | 编一个数 |
| `s1/rtl-name` | ERROR | Property/Preconditions 里有 RTL 风格的名字 | 换成 doc 措辞，位号写"bit 3" | 删掉这行 |
| `s1/status-empty` | ERROR | Status 为空 | `set` 成 `draft`（有疑问则 `pending` 并登记） | — |
| `s1/section-uncovered` | ERROR | 本批某个小节既没有以它开头的 Spec_Ref，也没有 sections 行 | 为它写行，或写 sections 行（none/interface/rows，见第 11 节） | 为了消 ERROR 把有行为规则的小节写成 none；本小节有任何一句规则没有被某行的 Spec_Quote 引用，却写了 `rows` |
| `s1/section-note` | ERROR | none/interface 的 sections 行没有 Note | 补 Note | — |
| `s1/rule-id-uncovered` | ERROR | doc 中的规则编号没有出现在任何行的 Spec_Ref/Spec_Quote 中，也不在 interface 的 Note 中 | 为它写行；它确实是接口规则时写进 interface Note | 把行为规则写进 interface Note |
| `ext/external-write` | ERROR | 有人绕过工具改了表 | 停下，在报告中写明 | 自己 rehash |
