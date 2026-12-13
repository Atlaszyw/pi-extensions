# 映射方法

本文件讲 `signal_map` 每一列怎么定、信号怎么找，并给出一个完整的映射例子、一个 pending 例子和 lint 代码表。例子取自 ctxsw_hub（`rtl/ctxsw_hub.sv`，公共定义在 `common/ctxsw_hub_pkg.sv`），行号都核对过。

命令中的 `<chkgen>`、`<chk>`、`<rtl>`、`<env>` 代表派发文档里 chkgen.py 的完整路径、chk 目录、RTL 目录和环境目录。执行前换成真实路径，尖括号不能留在命令里。

---

## 1. 列概念与命名

**一个概念 = checker 要在波形上看的一样东西。** 对每一行逐项问：

| 行里的内容 | 要的概念 |
|---|---|
| 事件（"选中""接纳""取消""第 t 拍 prb_x=1"） | 表示该事件发生的那个信号 |
| 握手（"完成握手""出队"） | valid、ready 两个概念（例如 `trc_valid`、`trc_ready`） |
| 状态（"静默状态为 RUN""引擎空闲""周边处于 ON"） | 保存该状态的信号；doc 没给编码的多值状态，把编码写进名字（见下） |
| 取值（tid、slot 号、lane 号） | 携带该值的信号（例如探针的 `prb_*_slot`） |
| 由 CSR 设定的条件或阈值（`CTRL.PREEMPT_EN=1`、Threshold `csr:TMO@§5`） | `CSR <NAME>` 或 `CSR <NAME>.<字段>`（第 9 节） |
| Switches 里点名的量（`rate_gate=tokens@§15`、`power=on_only@§24`） | 那个量（tokens、周边电源状态） |
| 几个条件的"且"（"RUN 且 ctrl_pause=0"） | 每个条件一个概念，组合由 checker 做 |

`sample=t_start` 这类只说采样时刻的开关不产生概念。

**命名**：

- doc 写出了信号名的（端口、探针）：Concept 就用这个名字，例如 `ext_cancel`、`prb_sch_pick`。按周边、lane、slot 编号的向量只要一个概念，名字里不写下标。
- CSR：整个寄存器写 `CSR <NAME>`（`CSR TRC_DROP`），一个字段写 `CSR <NAME>.<字段名>`（`CSR CTRL.TRC_EN`）。NAME 和字段名照 doc 的 CSR 表写。
- 其他概念用 doc 的原词：`静默状态`、`提取引擎忙`、`tid 队头`。
- RTL 用了 doc 没有规定的编码（枚举、独热码）：把编码写进名字末尾的括号，让裁判看得懂信号值。例如假设某个 RTL 用 `mode_q` 存 doc 的"工作模式"，`typedef enum {M_IDLE=0, M_BUSY=1, M_FLUSH=2}`，概念写 `工作模式（IDLE=0 BUSY=1 FLUSH=2）`。doc 自己规定了编码的（例如 `SLOT_STATE` 的"0 空闲 1 EXTRACT … 6 DONE"）不用写。
- 名字里不能有 `;`（它是 Map_Keys 的分隔符）。空格可以有。
- 写之前 `python3 <chkgen> query signal_map --dir=<chk>` 看已有的概念。含义相同就复用，Map_Keys 里的名字必须与 signal_map 中的 Concept **一字不差**（包括全角括号和空格）。

## 2. 找信号：命令

**rtlq**（只读；slang 编译 env.toml 的 `build.compile`，给出编译器认定的事实，比 grep 准）。`rtlq` 是 dv-tools 包的命令（装好 dv-tools 后就在 PATH 上；也可以用 MCP 工具 `rtl_*`）。在环境目录下运行，`C` 是 env.toml 的 `build.compile` 原样（`{CHK_F}` 会被忽略）；env.toml 还没写好时，把 `--cmd "$C"` 换成 RTL 目录（`<rtl>`，DUT 就成了顶层，名字前缀是模块名而不是 `dut_path`）：

```bash
cd <env>; R=rtlq; C='<build.compile>'
$R tree tb_top.u_dut --cmd "$C"                          # DUT 的实例层次：Scope 就是实例路径去掉 dut_path
$R ports tb_top.u_dut --cmd "$C"                         # 端口：方向、位宽、tb 接的信号
$R signals tb_top.u_dut --match 'trc|drop' --cmd "$C"    # 候选：kind、位宽（Width 照抄）、writer（ff@posedge clk / comb / assign …）
$R drivers tb_top.u_dut.t_cnt_q --cmd "$C"               # 给 t_cnt_q 赋值的每条语句
$R loads tb_top.u_dut.trc_drop_q --cmd "$C"              # 读它的语句：CSR 读出多路选择器那一行在这里
$R params tb_top.u_dut --cmd "$C"                        # 参数值（参数下标换成数字时用）
$R fsm tb_top.u_dut --cmd "$C"                           # 状态机：状态、复位态、转移
```

rtlq 的 `file:line` 相对环境目录（`rtl/ctxsw_hub.sv:653`）；写 Evidence 时改成相对 RTL 目录（`ctxsw_hub.sv:653`）。writer 帮你判断 Align：`ff@…` 是寄存器，`comb`/`assign` 是组合逻辑。用法细节见 `$DV_TOOLS/fsdb-tool/rtlq.md`。`lint --stage=2` 用同一个设计检查 Signal 是否存在、Width 是否与声明一致、Evidence 是否与该信号有关（第 12 节）。

**grep**（slang 不可用时，或者找 CSR 地址名、注释这类文字；在 RTL 目录下运行，输出的路径就是 Evidence 要的相对路径）：

```bash
cd <rtl>
grep -rn "^\s*module" .                                        # RTL 里有哪些模块
grep -nE "\b(input|output|inout)\b.*\btrc_ready\b" ctxsw_hub.sv   # 端口声明
grep -nE "(^|[^.[:alnum:]_])t_cnt_q(\[[^]]*\])*[[:space:]]*(<=|=)[^=]" ctxsw_hub.sv   # 给 t_cnt_q 赋值的每一行
grep -n "A_TRC_DROP" ctxsw_hub.sv                               # CSR 读出多路选择器里的那一行
sed -n '2300,2322p' ctxsw_hub.sv                                # 读驱动语句所在的块
```

找到驱动行后一定读它所在的块（`sed -n`）：要看清它是在 `assign`、`always_comb` 还是 `always_ff` 里，以及右边算的是什么。

**层次**：DUT 由多个模块组成时，`rtlq tree` 直接列出实例路径；没有 slang 时 `grep -n "<子模块名>" <顶层文件>` 找实例化语句，记下实例名（不是模块名），逐级往下。

## 3. 优先级

| 级 | 是什么 | ctxsw_hub 的例子 | 用法 |
|---|---|---|---|
| ① | DUT 端口上的事务 | `trc_valid`/`trc_ready`、`ext_cancel`、`cpl_valid`/`cpl_ready` | doc 写的就是端口行为时，直接用端口 |
| ② | doc 承诺的观测点 | 探针端口 `prb_*`（doc 各节逐个写出）；状态 CSR（`STATUS`、`SLOT_STATE`）和配置 CSR（`CTRL`、`TMO`）背后的寄存器；调试读口 `DBG_SEL`/`DBG_DATA` | doc 说"决策结果在 prb_x 上可见"、"状态可经某 CSR 读出"时，用它 |
| ③ | RTL 内部信号 | 引擎忙、FIFO 占用、仲裁器输入端的资格和优先级 | 只在 ①② 都没有时用；报告中说明理由 |

- doc 点名了端口或探针的事件，一律用端口或探针。例如"调度选择拍"用探针 `prb_sch_pick`，不用内部的 `sch_pick`，哪怕 `assign prb_sch_pick = sch_pick;` 让两者取值相同：doc 承诺的观测点不随 RTL 改名，也不把 RTL 的内部理解带进 checker。
- CSR 不是一根线：checker 读的是 CSR 读出时返回的那个寄存器。找 CSR 读出多路选择器（`case (csr_addr)`）里该地址那一行，它读出谁就映射谁（第 9 节）。
- 调试读口（`DBG_SEL` 选择、`DBG_DATA` 读出）同理：映射读出值背后的信号，Evidence 指向读出那一行（ctxsw_hub 是 `A_DBG_DATA: csr_rd_val = dbg_word;`，`ctxsw_hub.sv:670`）。

## 4. Evidence

`<rtl 目录下相对路径>:<行号>`，例如 `ctxsw_hub.sv:653`、`core/sched.sv:120`。不带列号，不带 `rtl/` 前缀（路径相对 RTL 目录本身）。lint 会核对文件存在、行号在范围内。按概念的类型选这一行：

| 概念类型 | Evidence 取哪一行 |
|---|---|
| DUT 端口（输入、输出、探针） | 端口声明行（`ports` 给出的行号） |
| CSR 或 CSR 字段 | CSR 读出多路选择器中该地址那一行（它证明"读这个 CSR 得到的就是这个寄存器"） |
| 内部信号 | 决定这个概念的那条赋值语句：`assign` 行，或 `always` 块里给它赋值的那一行（多处赋值时取置位那一行，例如 `e_cancel_q[p] <= 1'b1;`，而不是复位行） |

## 5. Align

Align 写的是"信号在第 t 拍的值"相对"doc 中该概念在第 t 拍的含义"差几拍。取值 `comb`、`reg+N`、`reg-N`（N 为正整数）。

- **端口和探针一律 `comb`。** doc 规定的就是这个端口在第 t 拍的值，不管 RTL 里它由寄存器还是组合逻辑驱动。
- **内部信号，doc 概念是第 t 拍发生的事件或决策**（选中、接受、握手）：
  - 由 `assign` 或 `always_comb` 从当拍状态和输入算出 → `comb`。例：doc 第 12 节"读在第 t 拍接受"，`assign csr_rd = csr_valid & ~csr_write;`（`ctxsw_hub.sv:550`）在第 t 拍为 1 → `comb`。
  - 由 `always_ff` 把事件打一拍存下 → `reg+1`，每多一级加 1。例：`rvalid_q <= csr_rd;`（`ctxsw_hub.sv:704`）在第 t+1 拍才为 1 → `reg+1`。（这个概念其实有端口 `csr_valid`、`csr_write`，按优先级应该用端口；这里只用来说明 Align。）
- **内部信号，doc 概念是第 t 拍开始时的状态**（CSR 当前值、静默状态、slot 状态、引擎忙）：
  - 就是保存该状态的 `always_ff` 寄存器本身 → `comb`：第 t 拍读它，得到的正是第 t 拍开始时的值。例：`trc_drop_q`、`ctrl_q`。
  - 是它的下一状态组合信号（`x_n`，在 `always_ff` 中 `x_q <= x_n`）→ `reg-1`。一般改用寄存器本身。
  - 是它再打一拍的副本 → `reg+1`。

## 6. Scope、Signal、Width

- **Scope**：信号所在实例相对 DUT 实例的层次路径。信号在 DUT 顶层模块里（包括全部端口）时为空。在子模块实例里时写实例名路径，例如 `u_sched` 或 `u_core.u_arb`。工具把 `dut_path`、Scope、Signal 用 `.` 连起来得到全路径（`tb_top.u_dut.trc_drop_q`），所以 Scope 不含 `dut_path`，也不以 `.` 开头或结尾。
- **Signal**：该实例里的信号名，或带数字的位切片，必须匹配 `^[A-Za-z_]\w*(\[\d+(:\d+)?\])?$`：`trc_drop_q`、`ctrl_q[3]`、`ext_req[2:0]`。不能写表达式（`a && b`、`x == 3`、`~y`），不能用参数名作下标（`ctrl_q[C_TRC_EN]` 要写成 `ctrl_q[3]`，参数值从 package 或 RTL 的 `localparam` 读）。
- **Width**：位宽，十进制数字（`trc_drop_q` 是 `8`，`ctrl_q[3]` 是 `1`）。unpacked 数组写 `<元素位宽>x<元素个数>`，例如 `logic [3:0] ext_tid [NPERI]` 写 `4x4`。

### 按编号的对象（每周边、每 lane、每 slot）

- 按编号成组的东西（`ext_req[p]`、`ext_tid[p]`、每个 slot 的状态、每个周边的引擎忙）用**一个整体概念**：Concept 和 Signal 都不写下标（`ext_req`、`ext_tid`），Width 写整个向量或数组（`4`、`4x4`）。checker 按元素取用，每个编号各自的状态由 checker 自己维护。
- 事件涉及哪一个编号，由携带编号的端口或探针给出（`prb_ext_slot`、`cpl_tid`、`abort_tid`）：映射那个端口或探针，不为每个编号各建一个概念。
- 按编号的计数（每周边的字数、每 lane 的忙拍数）属于第 10 节第 3 种：不映射计数器，由 checker 从带编号的事件自己数（`rsp_valid[p]` 和 `rsp_ready[p]` 同为 1 就是周边 p 收到一个响应字）。
- 例外：本行 Property 检查的就是某个按编号的 CSR 的值（例如"PERI_WORDS 不因这些字增加"）。这时该 CSR 是被检查的观测点，必须映射。RTL 有它专用的数组时，映射整个数组；它与别的计数共用一个数组、按偏移存放时（ctxsw_hub 的 `pc_q[IC_PW + p]`），每个编号一个概念（`CSR PERI_WORDS[0]` … `CSR PERI_WORDS[3]`，下标照 doc），Signal 写算好的数字元素（`IC_PW = IC_LB + NLANE = 4`，所以是 `pc_q[4]` … `pc_q[7]`），Evidence 取读出多路选择器里算下标的那一行（`ctxsw_hub.sv:566`），Confidence `inferred`。
- 只有没有任何信号携带这个编号时（没有带编号的端口、探针，也没有按编号的数组），才 `ambiguous` + pending。"表达不了第 p 个"不是 pending 的理由：用整体概念。

### 结构体成员和 generate 块

Signal 只能是名字或数字位切片，Scope 只能是 `.` 分隔的实例名，所以结构体成员（`st_q.valid`）和 generate 块里的路径（`g_lane[2].u_eng`）写不出来。RTL 里有把它摊平的普通信号（例如 `assign st_valid = st_q.valid;`，或一个普通实例里的同义信号）就映射那个信号，Evidence 指向摊平的那一行，Confidence `inferred`；没有就 `ambiguous` + pending，问题里写出 RTL 中的原路径。

## 7. Confidence

| 值 | 什么时候用 |
|---|---|
| `certain` | doc 直接点名了这个信号（端口、探针），或 CSR 读出那一行原样读出这个寄存器（字段位号与 doc 的 CSR 表一致）；位宽、编码都对得上 |
| `inferred` | doc 没有点名这个信号，你读了驱动语句，它算出的东西与 doc 的定义一致（报告里写出是哪条语句、怎么对上的） |
| `ambiguous` | 有几个候选读了驱动也分不清；或者驱动只部分符合 doc 的定义（少一个条件、多一个条件），又找不到更合适的信号；或者按第 10 节第 2 条映射的灰盒信号，驱动里含本行正在检验的条件；或者第 6 节说的写不出来的结构体成员、generate 路径 |

- `ambiguous` 的概念不能被非 pending 的行使用：用到它的行设 `Status=pending` 并登记 pending。
- 驱动只部分符合 doc 定义时，先找 doc 定义里各组成部分各自的信号（拆开映射）；拆开也找不到才是 `ambiguous`。不一致之处写进报告的"疑似不一致"，不据此判断 DUT 对错。

## 8. Observability

- `port`：这一行的每个概念都是 DUT 顶层端口（Scope 为空，且出现在 `ports` 的输出里）。探针端口也是端口。
- `internal`：只要有一个概念是内部信号（包括 CSR 背后的寄存器）。

lint 对"internal 行用了 inferred 概念"给 WARN（`s2/inferred-internal`），在报告的 inferred 清单里逐个说明即可。

## 9. CSR 概念与 `csr:<NAME>` 阈值

Threshold 写成 `csr:<NAME>@§x` 的行，界由 CSR `<NAME>` 在运行时设定，checker 要读它的当前值。这一行的 Map_Keys **必须**包含概念 `CSR <NAME>`（NAME 与 Threshold 里的一字不差），像别的概念一样映射：

1. `grep -n "A_<NAME>\|<NAME>" <rtl 文件>` 找 CSR 读出多路选择器中该地址那一行，例如 ctxsw_hub 的 `A_STARVE_TH:  csr_rd_val = DW'(starve_th_q);`（`ctxsw_hub.sv:663`）。
2. 读出的寄存器就是 Signal（`starve_th_q`）。核对它的写入行（`A_STARVE_TH: starve_th_q <= csr_wdata[11:0];`，`ctxsw_hub.sv:747`）和位宽（doc：`[11:0]`）。
3. Width 取寄存器位宽（12），Align `comb`（第 t 拍读到的就是第 t 拍开始时的 CSR 值），Evidence 取第 1 步那一行，Confidence `certain`。
4. 读出时做了变换（拼接、取反、按别的寄存器选择）就不是原样读出：找变换前的信号映射，Confidence `inferred`，报告写明。

CSR 字段同理：`CTRL` 的 bit 3 是 `TRC_EN`（doc 的 CSR 表），读出行 `A_CTRL: csr_rd_val = DW'(ctrl_q);`（`ctxsw_hub.sv:638`）原样读出 `ctrl_q` → 概念 `CSR CTRL.TRC_EN`，Signal `ctrl_q[3]`，Width 1。

## 10. 复合的量：映射哪一个信号

规则里常有由别的东西合成的量。先看 doc 有没有说清它由什么组成，再按下面三种处理：

1. **doc 给出了组成部分或定义句**（"候选 job 需同时满足：处于 READY、是其 tid 的队头、`lmask` 中存在空闲 lane"；Preconditions 里的"RUN 且 ctrl_pause=0"）：把组成部分逐个映射到端口、探针或保存状态的寄存器（slot 状态、slot 的 tid、seq 这类只存值的寄存器），由 checker 组合。RTL 里把这些部分合在一起的信号——使能（`xx_en = A && B`）、候选向量、"有效""可接收""已存入"之类的判定——不能顶替其中任何一个，也不能顶替它们的组合，**哪怕它的驱动看起来与 doc 的定义一致**。组成部分本身又是由 doc 定义的复合量（例如"队头"＝某 tid 未完成 job 中 seq 最小者），对它再套用本条，直到落到端口、探针或状态寄存器。
2. **doc 只给了名字、没有说怎么算**（例如 doc 不展开计算方法的有效优先级）：才映射仲裁或选择逻辑输入端承载它的那个信号（灰盒），checker 不重算它。Confidence 最多 `inferred`。另外两条硬要求：
   - 读它的驱动语句。驱动里含有本行 Property、Preconditions 或 Switches 正在检验的条件（忽略、abort、取消、kill、同拍先后、丢弃、溢出、门控）时，这个信号**不能用**：用它，checker 只是复述 RTL 对这些条件的处理。写 `Confidence=ambiguous`，该行 pending，问题写明驱动里含哪个被检验的条件（file:line）。
   - 每个按本条映射的概念都写进报告的"§10.2 灰盒输入清单"：概念、信号、驱动行、驱动里用到的全部条件，供人审查。
3. **能从已映射的事件数出来的量**（无进展拍数、等待拍数、FIFO 占用、每周边的字数、某计数 CSR 的预期值）：只映射那些事件，由 checker 自己数。**不映射 RTL 自己的计数器，也不映射 RTL 算好的超时、丢弃、违例判定**——checker 要检查的正是它们算得对不对，取它们，checker 就只是在复述 RTL。（Property 检查的就是某个计数 CSR 的值时，那个 CSR 是被检查的观测点，要映射，见第 6 节"按编号的对象"。）

反例（ctxsw_hub）：`e_wst[p] = e_rfire[p] && !e_ign[p] && (e_wcnt_q[p] < CNT_W'(MAXW));`（`ctxsw_hub.sv:1489`）是 RTL 的"本拍存入一个响应字"。它的驱动里含 abort 后的忽略（`e_ign`）和 MAXW 溢出判断；一条检查"abort 后响应不存"或"超过 MAXW 不存"的行用它，就只是在复述 RTL。这类行要的是 doc 的组成部分：响应字接收是端口握手（`rsp_valid`、`rsp_ready`），"存入"由 doc 承诺的观测点（计数 CSR、调试读口）看。同样，`e_cand[p][s]`（`ctxsw_hub.sv:1445`）是 RTL 的提取候选向量，而 doc 第 15 节列出了候选的条件，所以按第 1 条拆开映射，不用它。

第 11 节的例子里，"FIFO 满"属于第 3 种：checker 从入队、出队事件自己数占用，不映射 RTL 的 `t_cnt_q`，更不映射 RTL 的丢弃判定 `trc_drop_ev`。

## 11. 完整例子：跟踪事件丢弃（ctxsw_hub §12）

假设有这样一行（ctxsw_hub 第 12 节）：

- Spec_Quote：`调度选择拍若 CTRL.TRC_EN=1（用该拍开始时的值）产生一个事件：FIFO 满且本拍没有出队时丢弃，TRC_DROP+1（饱和于 255）；否则入 FIFO。`
- Property：调度选择拍、TRC_EN=1、跟踪 FIFO 满且本拍没有出队时，该事件被丢弃，TRC_DROP 加 1（饱和于 255）。

列概念、按优先级找信号：

| 概念 | 级 | Signal | Width | Align | Evidence | Confidence | 依据 |
|---|---|---|---|---|---|---|---|
| `prb_sch_pick` | ② 探针 | `prb_sch_pick` | 1 | comb | `ctxsw_hub.sv:98` | certain | doc 第 7 节点名的探针；端口声明行 |
| `CSR CTRL.TRC_EN` | ② CSR | `ctrl_q[3]` | 1 | comb | `ctxsw_hub.sv:638` | certain | 读出行原样读出 `ctrl_q`；doc 表 CTRL[3]=TRC_EN |
| `trc_valid` | ① 端口 | `trc_valid` | 1 | comb | `ctxsw_hub.sv:83` | certain | 出队握手的 valid |
| `trc_ready` | ① 端口 | `trc_ready` | 1 | comb | `ctxsw_hub.sv:84` | certain | 出队握手的 ready |
| `CSR TRC_DROP` | ② CSR | `trc_drop_q` | 8 | comb | `ctxsw_hub.sv:653` | certain | 读出行原样读出 `trc_drop_q` |

"FIFO 满"不单列概念（第 10 节第 3 种）：深度 2 是 doc 给的，入队事件是 `prb_sch_pick` 且 TRC_EN=1 且未丢弃，出队事件是 `trc_valid && trc_ready`，checker 自己维护占用数。Scope 全为空（ctxsw_hub 只有一个模块）。有 CSR 寄存器，所以 Observability 为 `internal`；没有 inferred 概念，不会出 WARN。

命令（`Scope` 为空写 `--set=Scope=`）：

```bash
W="python3 <chkgen>"; D=<chk>
$W add signal_map --dir=$D --as-stage=2 --set=Concept=prb_sch_pick --set=Scope= --set=Signal=prb_sch_pick --set=Width=1 --set=Align=comb --set=Evidence=ctxsw_hub.sv:98 --set=Confidence=certain
$W add signal_map --dir=$D --as-stage=2 --set='Concept=CSR CTRL.TRC_EN' --set=Scope= --set='Signal=ctrl_q[3]' --set=Width=1 --set=Align=comb --set=Evidence=ctxsw_hub.sv:638 --set=Confidence=certain
$W add signal_map --dir=$D --as-stage=2 --set=Concept=trc_valid --set=Scope= --set=Signal=trc_valid --set=Width=1 --set=Align=comb --set=Evidence=ctxsw_hub.sv:83 --set=Confidence=certain
$W add signal_map --dir=$D --as-stage=2 --set=Concept=trc_ready --set=Scope= --set=Signal=trc_ready --set=Width=1 --set=Align=comb --set=Evidence=ctxsw_hub.sv:84 --set=Confidence=certain
$W add signal_map --dir=$D --as-stage=2 --set='Concept=CSR TRC_DROP' --set=Scope= --set=Signal=trc_drop_q --set=Width=8 --set=Align=comb --set=Evidence=ctxsw_hub.sv:653 --set=Confidence=certain
$W set checkers --dir=$D --as-stage=2 --key=Chk_ID=<Chk_ID> --set='Map_Keys=prb_sch_pick;CSR CTRL.TRC_EN;trc_valid;trc_ready;CSR TRC_DROP' --set=Observability=internal --set=Status=mapped
```

已经存在的概念（`add` 报 `already exists`）不再 add，直接在 Map_Keys 里引用。

### pending 例子

（假设的情形）某行要用"本次 READY 期间尚未标记"，RTL 里有两个候选：一个寄存器在进入 READY 时清零、标记时置位；另一个在离开 READY 时才清零。doc 没说"本次期间"从哪一拍算起，读了驱动也判断不了哪一个才是 doc 的概念。做法：

```bash
$W add signal_map --dir=$D --as-stage=2 --set='Concept=本次 READY 期间已标记' --set=Scope= --set=Signal=<候选 1> --set=Width=1 --set=Align=comb --set=Evidence=<候选 1 的 file:line> --set=Confidence=ambiguous
$W set checkers --dir=$D --as-stage=2 --key=Chk_ID=<Chk_ID> --set='Map_Keys=<全部概念>' --set=Observability=internal --set=Status=pending
$W pending --dir=$D --as-stage=2 --chk=<Chk_ID> --ref='<Spec_Ref>' --question='"本次 READY 期间已标记"在 RTL 中有两个候选：<候选 1>（<file:line>，进入 READY 时清零）和 <候选 2>（<file:line>，离开 READY 时清零），doc 没有规定标记从哪一拍起失效，请确认哪一个是 doc 的概念'
```

问题只写事实和候选，不写你倾向哪一个。

## 12. lint 代码（`lint --stage=2`）

| 代码 | 级别 | 含义 | 怎么改 |
|---|---|---|---|
| `s2/unmapped` | ERROR | 非 pending 的行 Map_Keys 或 Observability 为空 | 补上；本批以外的行是其他批次的事，报告中点名 |
| `s2/unknown-key` | ERROR | Map_Keys 里的名字不在 signal_map 中 | 名字要与 Concept 一字不差（全角括号、空格）；或者 add 这个概念 |
| `s2/ambiguous-used` | ERROR | 非 pending 的行用了 `ambiguous` 概念 | 这一行设 `Status=pending` 并登记 pending。只有找到新的 RTL 证据时才能改 Confidence |
| `s2/signal-form` | ERROR | Signal 不是信号名或数字位切片 | 拆成多个概念；参数下标换成数字 |
| `s2/bad-evidence` | ERROR | Evidence 不是 `file:line`、文件不在 RTL 目录下或行号越界 | 路径相对 RTL 目录，去掉列号和 `rtl/` 前缀 |
| `s2/env-invalid` | ERROR | env.toml 缺失、TOML 语法错或字段不合规 | 按 env-toml.md 改 |
| `s2/env-unprobed` | ERROR | 环境还没有探测 | 预期的；编排器运行 `compile --baseline`。你不处理 |
| `s2/inferred-internal` | WARN | internal 行用了 `inferred` 概念 | 报告中逐个说明凭哪条驱动语句认定 |
| `s2/no-signal` | ERROR | `dut_path.Scope.Signal` 不在 slang 按 `build.compile` 编出的设计里 | 消息给出同名信号所在的 Scope：按它改 Scope，或换成真实信号名（`rtlq signals`） |
| `s2/width` | ERROR | Width 与 RTL 声明不符：位切片按切片宽度，unpacked 数组按 `元素位宽x个数` | 照消息里的位宽改 |
| `s2/evidence-unrelated` | WARN | Evidence 那一行既不声明、驱动、读取，也不连接这个信号 | 换成驱动、读出或声明行（`rtlq drivers`/`loads`）；摊平行这类例外在报告中说明 |
| `s2/slang-skipped` | WARN | 没能对照设计检查：没有 slang、env.toml 还没写好、`build.compile` 编不出 `dut_path`、slang 在 RTL 文件里报错（常见是只在远程机器上存在的 include 目录）、编译命令里有 slang 不能套用的选项（`-pvalue+…`），或信号在一个 slang 没有源码的模块实例里 | 报告中写明原因；能补的（env.toml、缺的文件）补上后重跑 lint |
| `s1/pending-missing` | ERROR | 行设了 `Status=pending` 却没有登记 | 运行 `pending` 子命令登记 |
| `ext/external-write` | ERROR | 有 CSV 被命令以外的方式改过 | 你不能直接改 CSV；在报告中说明，不要自己 rehash |

lint 也会跑阶段 1 的检查。阶段 1 留下的其他 `s1/*` ERROR 不是你的问题，也不能靠改语义列消除，在报告中点名即可。
