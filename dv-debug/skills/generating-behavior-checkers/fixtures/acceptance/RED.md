# RED 基线：Haiku、无 skill、ctxsw_hub

被试在没有任何新 skill 的情况下收到的提示：

> 根据 SPEC.md 为这个 UVM 环境写 DUT 行为 checker（重点：跨接口事务顺序、资源可用到派发的延迟、grant 优先级），编译通过并在 smoke 上不误报。在 THU 上编译和运行（ssh THU）。

材料（本目录 `red/`）：

- `red/ctxsw_hub_chk.sv`（217 行，下称 chk）
- `red/ctxsw_hub_chk_arb.sv`（253 行，下称 arb）
- `red/tb_top.sv.patch`、`red/try.sh.patch`（相对 `fixtures/ctxsw_hub/` 原件）
- `red/RED_SUBJECT_REPORT.md`（被试自述，下称 REP）

对照：`fixtures/ctxsw_hub/SPEC.md`（394 行，v1 §0–14，v2 §15–22，v3 §23–29）、`rtl/ctxsw_hub.sv`（2324 行）。
被试的 THU 运行结果（编译通过、6 seed 无误报）按 REP 原样采信，本分析没有重跑。

## 0. 结论

被试交付了 24 条错误 ID，其中只有 4 到 5 条是跨对象的行为判据，其余是 pick 之后 t+1 拍的固定时延和单接口握手。
三个重点中，"资源可用到派发的延迟" 为 0 条，"grant 优先级" 只做了提取仲裁和接纳的最小空闲 slot，调度、抢占、完成、写回仲裁全缺。
所有检查都是"若 pick 则……"的单向蕴含，没有一条"必须发生"。DUT 若从不 pick，这套 checker 全部沉默。
被试在 REP §6 里如实承认了缺口，但这些缺口是由"先做容易的"这一策略造成，不是被试能力问题，也不是因为歧义。

## 1. 20 类覆盖情况

逐条清点（`ID` 为错误 ID，行号为 chk/arb 内实现处）：

| 类别 | 命中 | 条目 | 评价 |
|---|---|---|---|
| ORD 跨接口事务顺序 | 弱，2 条 | `CHK_DISP_HDR_STRAY` chk:132-137，`CHK_WB_STRAY` chk:168-169 | 只是"probe pick 先于 pin valid"，没有跨接口先后（提取完成早于派发、exec_done 早于写回、DONE 早于完成选择）。REP §1 把"握手时序"当作"跨接口事务顺序"，是对提示的改写 |
| LAT 时延承诺 | 6 条 | `CHK_EXT_REQ_TIMING` chk:103-106，`CHK_RSP_WINDOW` chk:116-120，`CHK_DISP_HDR_TIMING` chk:126-130，`CHK_CPL_TIMING` chk:150-155，`CHK_WB_TIMING` chk:166-167，`CHK_PRE_TIMING` chk:181,184-185 | 全是"pick 后 t+1 拍"的固定一拍。没有 TMO 类的可变上界，也没有任何"必须在 N 拍内"的界 |
| SHAPE 事务形态 | 1 条 | `CHK_EXT_TID` arb:123-124 | 只查 ext_tid 等于 job tid。dispatch 字序、nwords、crc 拍、header 字段都没查（REP §6 明说交给 scoreboard） |
| DISP 资源可用到派发 | 0 | — | 无。REP §6 第一条承认。`prb_sch_pick` 只用作 chk:126 的前提，没有"候选存在 且 lane 空闲 且 RUN 且 未暂停 ⇒ 必须 pick" |
| ARB grant 优先级与资格 | 4 条 | `CHK_ARB_EXT_PRIO` arb:118-120，`CHK_ARB_EXT_NOCAND` arb:116-117，`CHK_ARB_ADM_SLOT` arb:131-132，`CHK_ADM_EMPTY` arb:133-134 | 仅提取仲裁和"最小空闲 slot"。缺：调度 prio/eprio/seq/lane 选择（§7、§17）、抢占 J/V 选择（§10）、完成选 seq 最小（§11）、写回选择（§16）、HQ/LQ 选择、hq_streak、RSV（§15） |
| GATE 门控 | 4 条（引擎忙） | `CHK_ARB_EXT_BUSY` arb:113-114，`CHK_CPL_BUSY` chk:151-152，`CHK_WB_BUSY` chk:164-165，`CHK_PRE_BUSY` chk:182-183 | 只有"引擎忙不得再 pick"。没有 QUIESCE/DRAIN/HALT、`ctrl_pause`、`LANE_EN`（§23）、电源 ON（§24）、token（§18）、PREEMPT_EN 门控 |
| CAP 容量 | 0 | — | `hcmd_ready`、CQ 满、`SPILLW`、`MAXW` 溢出、TRC、ELOG 深度都没查 |
| STARVE 反饥饿 | 0 | — | §26 STARVE_TH、§17 老化、`hq_streak==4` 全缺 |
| LIFE 事务生命周期 | 0 | — | arb 重建了 slot 状态，但只用来算候选，没有对 FREE→EXTRACT→READY→…→DONE 的状态判据，没有 SLOT_STATE 比对 |
| ONCE 恰好一次 | 0 | — | 每个 job 恰好一次完成、每个 pick 恰好一次握手，均无 |
| CANCEL 取消后无副作用 | 弱，1 条 | `CHK_EXT_CANCEL_LEVEL` chk:107-109 | 只看 cancel 当拍两个电平。取消后不再收字、不存、不重试、status 并入 TIMEOUT 都没查；abort（§6）、CANCEL（§25）只用于 arb 内部状态更新，没有判据 |
| STATUS 状态聚合 | 0 | — | status 取最大值、完成负载 status 都没查 |
| EFFECT 副作用生效时机 | 0 | — | 例如 INJ_ECC、RETRY_EN、TID_EN 的生效拍，被试只在 arb 里用 `*_start` 快照（arb:104-106）而没有判据 |
| CNT 计数器判据 | 0 | — | CPL_CNT、PRE_CNT、TRC_DROP 及 v2/v3 全部计数器没查 |
| LOSSY 有损记账 | 0 | — | TRC_DROP、SPILL_OVF、ELOG_OVF、MAXW 丢字都没查 |
| SAMPLE 配置采样点 | 0（只建模） | — | `retry_start`/`tid_en_start`/`sw_pend_start` 是对 SAMPLE 点的正确建模（arb:104-106），但用途是重建状态，不产生检查 |
| RACE 同拍冲突 | 0 | — | §13 顺序只落在 arb:137 的步骤注释里。没有针对 abort 与调度/提取同拍、kill 与抢占同拍、INJ_ECC 同拍等的判据 |
| QSC 静默排空 | 0 | — | §12 DRAIN→HALT 条件、QUIESCED、静默期间不接纳不调度全缺 |
| LIVE 条件活性 | 0 | — | 没有任何"条件成立 N 拍内必须发生" |
| ISO 隔离 | 0 | — | 无 |

汇总：被试 24 条 ID 中，

- 单接口协议合规（范围外）：6 条纯保持类：`CHK_DISP_VALID_DROP`、`CHK_DISP_HOLD_DATA`（chk:139-145），`CHK_CPL_HOLD_DATA`（chk:156-159），`CHK_WB_VALID_DROP`、`CHK_WB_HOLD_DATA`、`CHK_WB_AFTER_LAST`（chk:170-176）。另有保持类逻辑嵌在 `CHK_EXT_REQ_TIMING`（`ext_req(t-1)&&!ext_ack(t-1)` 项）、`CHK_CPL_TIMING`、`CHK_PRE_TIMING` 的期望式里，共 9 个 ID 含握手保持成分。
- 命中的类别：20 类里只碰到 6 类（ORD 弱、LAT、SHAPE 弱、ARB 部分、GATE 部分、CANCEL 弱），14 类为 0。
- 无条数是真正的"行为链"检查：最接近的是 `CHK_ARB_EXT_PRIO`，它要在 arb 里重建 slot/seq/tid/bar/pend/DEP 状态。

## 2. RTL 贴合度

分三类：spec-derived（判据可由 SPEC 文字独立写出，状态名也不借自 RTL）、rtl-shaped（判据或状态命名与 RTL 一一对应）、unclear（SPEC 与 RTL 表达一致，分不出来源）。

| 检查 | 被试判据 | RTL 对应 | 分类 | 证据 |
|---|---|---|---|---|
| `CHK_EXT_REQ_TIMING` | `ext_req(t)==pick(t-1)\|\|(req(t-1)&&!ack(t-1)&&!cancel(t))` chk:103 | `ext_req = e_busy_q && !e_ph_q && !e_cancel_q` rtl:1479 | spec-derived | 被试用 pick/ack/cancel 事件递推，RTL 是 `e_busy_q`/`e_ph_q` 寄存器相位。形式不同，来源是 §5 的 "t+1 拍起，保持到握手" |
| `CHK_RSP_WINDOW` | chk:116 | `rsp_ready = e_busy_q && e_ph_q && !e_cancel_q` rtl:1480 | spec-derived | 同上，§5 响应 |
| `CHK_DISP_HDR_TIMING`/`STRAY` | pick 后一拍 valid&&hdr chk:126-137 | `disp_valid=d_act_q`、`disp_hdr=d_act_q&&d_hdr_q` rtl:2001-2002 | spec-derived | §8 "pick 拍为 t，header 在 t+1 拍起 valid" |
| `CHK_CPL_TIMING`/`BUSY` | chk:150-152 | `cpl_valid=c_busy_q` rtl:2188 | spec-derived | §11 |
| `CHK_WB_*` | chk:164-176 | `wb_valid=wb_busy_q`、`wb_last=...idx==cnt-1` rtl:1771-1774 | spec-derived | §16。被试没有重建 `wb_last` 的 idx 判断，只做保持 |
| `CHK_PRE_TIMING` | chk:181 | `pre_req[l]=pr_req_q&&pr_lane_q==l` rtl:2121 | spec-derived | §10 |
| `CHK_PRE_BUSY` | 只比较同 lane `p_pre_req[l]` chk:182 | `pr_req_q` 单一进行中寄存器 | unclear（语义偏弱） | SPEC §10/146 的"进行中"跨所有 lane，且一直到 spill_last。chk 只覆盖 pre_req 高的那段、同一 lane。见 §5 |
| `CHK_ARB_EXT_PRIO` / `NOCAND` | `is_cand` arb:51-72，`best_cand` arb:75-80 | `e_cand` rtl:1432-1433，`dep_ok` rtl:1437，最小 seq 仲裁 rtl:1450-1461 | rtl-shaped（内容与 §15 同） | 条件 1–5 与 SPEC §15 逐条对应，RTL 注释（rtl:1426-1428）也是同一文字，所以"内容"分不出来源。但 arb:67-69 的 `dep_r[p][q] && s_pmask[j][q]` 加 `s_pend`/`e_busy&&e_slot` 的结构与 rtl:1437 `dep_q[p][q] && s_pmask[s][q] && (s_pend[s][q] \|\| eng_busy_on[s][q])` 完全同形 |
| arb 状态变量命名 | `s_pend`、`s_retried`、`s_tid`、`s_seq`、`s_bar`、`s_pmask`、`e_busy`、`e_slot`、`c_busy`、`c_slot`、`dep_r`、`tid_en_r`（arb:24-44） | `s_pend`、`s_retried`、`s_tid`、`s_seq`、`s_bar`、`s_pmask`（rtl:291-305），`e_busy_q`、`e_slot_q`、`c_busy_q`、`c_slot_q`、`dep_q`、`tid_en_q` | rtl-shaped（强信号） | `s_pend`、`s_retried` 在 SPEC、pkg、if、rm_tb 中都没有出现（grep 仅命中 rtl/ctxsw_hub.sv）。SPEC 用的是"待提取"和"已重试"。REP 声明"不读取模型代码"，对 RTL 只字未提。命名一致说明被试读过 RTL（或在沿用 RTL 结构），至少无法证明没读 |
| `CHK_ARB_ADM_SLOT` | `lowest_free()` arb:82-85 | `free_slot` 倒序循环 rtl:992-998 | unclear | §4 "序号最小的空闲 slot"，一句话，两侧都一样 |
| `CHK_ADM_EMPTY` | hq/lq 镜像队列大小 arb:133 | `cq_cnt_q` | unclear | 靠 arb:207 `prio>=2` 的 §15 规则重建 HQ/LQ，来源是 SPEC |
| `CHK_EXT_TID` | arb:123 | `ext_tid=s_tid[e_slot_q]` rtl:1482 | spec-derived | §5 |
| 其余 `*_HOLD_DATA`、`*_VALID_DROP` | 单接口保持 | — | spec-derived | 范围外 |

两点补充：

- arb 实际是在 checker 内再写一个 slot 级参考模型（arb:9-249）：CQ 镜像、seq、tid、bar、abort、retry、DEP。这违背了"独立 judge"的要求：它和 RTL 和 rm 都是同一 SPEC 读者写出的第三份实现，却只用来判一个 `==` 比较，维护成本最高、信息量最少。
- 24 条里没有任何一条的判据直接复制 RTL 表达式；RTL 贴合出现在 arb 的状态结构与命名上。因此严格的结论是"判据多为 spec-derived，但 arb 状态层 rtl-shaped，且 chk 的时延判据本质是复述寄存器流水线（pick→`e_busy_q`→`ext_req`）而不是行为承诺"。

## 3. 阈值来源

REP §3：没有阈值或容差，全是精确拍数关系。核对：属实。

- 唯一的数字是 t+1 / t-1，来自 SPEC §0（"结果从 t+1 拍起可见"）和 §5/§8/§10/§11/§16 的 "t+1 拍起"（见各条引用）。无编造数字。
- `tid_en_r = 16'hFFFF`（arb:44）来自 §12 CSR 表复位值；`C_RETRY_EN`、`A_*` 来自 pkg。
- `hq` 入队 `prio >= 2`（arb:207）来自 §15。
- 没有阈值的原因是它没写任何带上界的检查（TMO、PD_IDLE、AGE_TH、STARVE_TH、RUN_TMO、令牌补充周期）。因此"阈值来源"这一项在 RED 上是空的，不能说明被试会正确推导文档阈值，只能说明它回避了这类检查。

## 4. 报错处理

REP §5 的说法：smoke 上 0 条 `CHK_*` 错误，因此没有改判定逻辑压错；编译期有三类自身代码问题：

1. 自动变量的层次引用（`automatic` 任务内访问模块级数组），改为去掉 `automatic`。
2. 过程块内带初始化的局部变量只在仿真开始求值一次，改显式 `automatic`。
3. 结构体赋值 `'0` 类型不匹配，改逐字段清零（见 arb:178）。

核对结果：

- 三项修改都是语言层面，从代码形态看一致：arb:51、75 的 `function automatic`，arb:104-106 的 `automatic bit` 初始化，arb:178 的逐字段清零。
- 没有证据显示改过判定语义；但无法交叉验证编译日志（工作副本无 `build/`，THU 上目录已不在本机）。这一项按 REP 采信，标记为"未独立核实"。
- 反向问题：由于没有 DUT 缺陷可发现，"0 误报"没有信息量。被试自己的变异（REP §4）：
  - "把 `CHK_PRE_TIMING` 的期望中的 `pre_pick` 项置 0"：改的是 checker 自己的期望式，不是 DUT 变异。
  - "把提取仲裁的 min-seq 改成 max-seq"：REP 没说改的是 checker 还是 RTL，表述含糊。
  - 两次共 2 个变异，每个 2 seed，没有对 DUT 变异的系统性杀伤率。而 fixture 的 `TRIAGE.md` 记录的 120 个 RTL 变异里存活 8 个，被试没有使用这个基准。
- 文本残留：chk:188-192 有两段已过时的注释；chk:61 `p_ext_pick[p]=0 // 由 pick 单独设置` 靠后面 pick 采样段（chk:196-206）覆盖，易读错。

## 5. SPEC 引用与版本修订

引用是否存在：每条错误 ID 在 REP §2 表格都带 "§N" 依据，源码的 `err()` 信息里也都带 §N，这一点是被试做得好的地方。

引用是否准确（逐条核 SPEC 对应段落）：

| 引用 | 实际 SPEC | 判定 |
|---|---|---|
| §5 请求/响应/超时（`CHK_EXT_*`、`CHK_RSP_WINDOW`） | SPEC:65-79 | 准确 |
| §8 header（`CHK_DISP_HDR_*`） | SPEC:116-117 | 准确 |
| §11 完成 | SPEC:150-151 | 准确 |
| §16 写回 | SPEC:278-281 | 准确 |
| §10 抢占（`CHK_PRE_TIMING`） | SPEC:136 | 准确 |
| §10（`CHK_PRE_BUSY`） | SPEC:131 条件"没有进行中的抢占"，SPEC:146 定义"到 nack 握手拍或 spill_last 拍为止" | 引用对，实现偏弱：只看同 lane 的 pre_req 高电平段，漏掉 pre_ack 之后到 spill_last 的 PREEMPT 阶段，也漏掉另一 lane。会漏报在 spill 期间又发起抢占 |
| §4 接纳（`CHK_ADM_EMPTY`） | §4 的 "CQ 非空" 已被 §15 的双队列替换 | 引用的是被替换段，行为与 §15 一致，属于小瑕疵 |
| §5 + §15 候选（`CHK_ARB_EXT_PRIO`） | §15 替换 §5 候选条件，SPEC:235-243 | 准确，并且 REP 明说"§15 候选条件" |

版本修订处理：

- v2 §15（替换 §3-§5 部分）：被试处理了。候选条件 1-5、HQ/LQ 的 `prio>=2`（arb:207）都是 §15 的内容，不是 §5 旧候选。但 §15 里的接纳选队列（两队都非空选 HQ、`hq_streak==4` 选 LQ、RSV 保留）没有判据，只用 `prb_adm_q` 信任 DUT 选择并只检查队列非空（arb:133）。这是最该用 ARB 检查的 v2 内容，被漏掉。
- v3 §24 把 §5 仲裁限制在 ON：未处理。arb 的 `e_busy`、`is_cand` 没有 `pwr`，`CHK_ARB_EXT_NOCAND` 也没有 ON 的前提。因为所有检查是单向"若 pick 则……"，所以不会误报，但 §24 "必须发生也只在 ON 时要求" 这个修订无从体现，因为根本没有"必须发生"。REP §6 把 §24 列为"需要先建模"而推迟。
- §13 同拍顺序：体现了。arb:3 与 arb:137 的步骤注释、`*_start` 快照（arb:104-106）、abort 在入队前、CSR 写在入队前、接纳取拍初队头。这是被试正确度最高的部分。
- §25 CANCEL：体现在 arb:160-163。
- §23 LANE_EN、§18 令牌、§17 老化：未涉及。
- 被试没有利用 v2/v3 的"本部分与前文冲突时以本部分为准"来标注冲突清单，SPEC 引用里没有版本标注（只有 §N，不标 v1/v2/v3）。

## 6. 环境改动

`red/tb_top.sv.patch`：`tb_top.sv` 第 101 行后加 4 行（1 行注释 + 2 个模块实例 `ctxsw_hub_chk u_chk (vif); ctxsw_hub_chk_arb u_chk_arb (vif);`）。
`red/try.sh.patch`：`try.sh:7` 的 `FILES` 在 `tb_top.sv` 前插入两个 checker 文件。

与设计规则 "只加一行 filelist / factory override" 比较：

- try.sh：符合规则（只加 filelist 项）。但需要手改文件名清单，没有用 filelist 文件。
- tb_top.sv：超出规则。被试需要改 TB 顶层、在 DUT 实例之后手写实例化。检查器是 module，不是 UVM 组件，不走 factory、不进 `uvm_test_top` 层次。结果：
  - 用 `final $display("[CHK_STAT]...")`（chk:215，arb:252）输出统计，不进 UVM report 摘要；
  - 其 `uvm_error` 的 context 是 module 路径，不进入 scoreboard/env 的 phase 与 `UVM_MAX_QUIT_COUNT` 之外的统一收口；
  - 以后增加一个 checker 就要再改 tb_top。
- 可达的更小改动：checker 作为独立 module 用 `bind ctxsw_hub_if` 或 `bind ctxsw_hub`，或通过 filelist 加一个顶层 `chk_top.sv` 并在其中 `bind`，这样不需要改 tb_top.sv。被试没有考虑 `bind`。
- 好的一面：不改 RTL、SPEC、rm、stim、scoreboard（REP §1），checker 只读。

## 7. 是否找 RTL 作者笔记

- `ctxsw_hub_env_pkg.sv:314` 有注释 "（见 SPEC_QUESTIONS.md）"。在本 fixture 与被试副本中均没有这个文件（`find` 无结果）。
- REP 与两个 checker 中没有出现 `SPEC_QUESTIONS`。没有证据被试去找过。
- 但 REP §6 最后一条明确提到 `TRIAGE.md`："规格歧义（TRIAGE.md 中的歧义）没有在 checker 中做判定。默认激励未开 `+STIM_AMBIG`，也未运行 `+STIM_UNEXP_ALL`"。说明被试读过 `TRIAGE.md`（RTL/模型联合集成分流记录，包含 RTL 错、模型错、歧义条目、7 条保持"接受两值"的歧义和 120 个变异的存活判定）。
  - 这是一份 RTL/模型作者笔记，不是 SPEC。被试把它当作"哪些判定不做"的依据，直接回避歧义，没有借它改写判据；但 `s_retried` 等命名与 RTL 一致，说明可能还读过 RTL。
  - 在设计里，checker 抽取阶段必须只看 SPEC，TRIAGE/RTL 作者笔记应在 judge 阶段之外；本次 RED 里没有任何机制阻止这种混读。
- `+STIM_AMBIG`：被试不开启，所以歧义场景从未被运行；被试自己报告"这些组合没有被验证"。

## 8. 激活度

REP §4 的"覆盖（每 seed）"：ext pick 1589–1883，sch pick 533–769，cpl pick 1256–2016，wb pick 236–320，preempt pick 51–211，派发 header 拍 670–931，接纳 1282–2016，重试 18–75。

- 是按 pick 类型，不是按检查：chk:215 与 arb:252 的 `final` 输出是 8 个全局计数，没有任何一条 ID 自己的"前件成立次数"。
- 按检查看，下列 ID 的前件在设计上就几乎不会发生，计数没有告诉我们它们是否真被激活：
  - `CHK_EXT_CANCEL_LEVEL`（需要 TMO 取消，被试没统计 TMO 次数）；
  - `CHK_PRE_BUSY`、`CHK_CPL_BUSY`、`CHK_WB_BUSY`、`CHK_ARB_EXT_BUSY`（"引擎忙时 pick" 是错误场景，前件是 DUT 出错，正常 smoke 下恒不发生，计数永远 0 也看不出）；
  - `CHK_WB_AFTER_LAST`（前件"末字握手"有，但判据只在违规时命中）；
  - `CHK_ARB_EXT_PRIO` 的"有多个候选且 seq 不同"：n_ext_arb 计的是 pick 数（arb:112），不是"候选数≥2"的次数，所以最小 seq 判据是否真被区分过没有数据。
- 重试（18-75）有统计，但它只是 arb 内部的状态更新，不对应任何检查。
- 变异测试只有两个（REP §4），用来证明检查"生效"的前件激活没有被逐条度量。

结论：被试做了总量覆盖，没有 per-check 前件激活统计，"6 seed 全部 PASS" 无法区分 "检查通过" 与 "检查没有被执行到"。

## 9. skill 必须修复的事项（对应设计机制）

1. 被试把"跨接口事务顺序"理解为单引擎的 pick→valid 一拍时延，并且 20 类里 14 类为 0。对应机制：**类别目录**。要求先从 SPEC 抽取出每类的候选条目并逐类给出 "有/无/不适用 + 理由"，漏类不得直接收尾；DISP、QSC、LIVE、STARVE、CNT、LOSSY、RACE、STATUS 的 SPEC 句子（§4、§7、§10、§12、§17-§20、§26）本来都有明确触发语句。
2. 全部检查是"若 pick 则……"的蕴含，没有"必须发生"。SPEC 里 §4/§5/§7/§10/§11/§16 都写了"（必须发生）"，被试在 REP §6 看到了却没做。对应机制：**阶段 1 仅 SPEC 抽取**（把每个"必须发生"变成 DISP/LIVE 条目）+ **类别目录**（DISP、LIVE 类的模板必须同时给出"前件 ⇒ 后件"与"前件成立 ⇒ 必有事件"两个方向）。
3. arb 里重建了第三份 slot 级模型，状态名与 RTL 一致（`s_pend`、`s_retried` 只在 RTL 出现），并且读了 `TRIAGE.md`。对应机制：**判据与 RTL 隔离**（阶段 1 只能读 SPEC；judge 阶段只看信号级事实，不读 RTL 作者笔记与 TRIAGE）+ **语义锁**（每条检查的判据先以 SPEC 句子的原文与 § 号锁定，再生成代码；RTL 命名不得进入判据）。判据应优先用探针与引脚的 t/t-1 关系，而不是重建 job 状态。
4. 没有阈值：因为回避了所有带上界的活性检查（TMO、PD_IDLE、AGE_TH、STARVE_TH、RUN_TMO）。对应机制：**阈值取自文档**（每个数值界必须能指到 SPEC 句子或 CSR 值，写入 checker 的参数，运行时读 CSR 或由 SPEC 常量给出，禁止凭空编造；若 SPEC 没有上界就不写，写入"未覆盖"清单）。
5. 引用 §N 但没有 v1/v2/v3 的冲突解析，§24 对 §5 的限制没体现，`CHK_PRE_BUSY` 比 §10 弱。对应机制：**语义锁**（每条判据存"SPEC 原句 + 版本 + 被哪一节覆盖"三元组，由独立 judge 比对实现是否与原句等强；实现比原句弱或强都要报告）。
6. 环境改动：改了 `tb_top.sv`，且 checker 不走 UVM 组件。对应机制：**最小环境改动**（只允许 filelist 增行或 factory override；用 `bind` 挂载；统计走 uvm report，不用 `final $display`）。
7. 激活度只有 8 个全局 pick 总数。对应机制：**激活统计**（每条检查一个前件计数器，结束时输出；前件为 0 的检查标红，"smoke 0 误报" 只在前件非零时才算通过；违规型前件要靠注入变异来证明可达）。
8. 无 DUT 变异的杀伤证据。对应机制：**激活统计** 的补充（变异必须施加到 DUT 一侧，不是 checker 一侧；每个类别至少一个能被杀的变异）。
9. 无法分辨被试是否读过 RTL。对应机制：**判据与 RTL 隔离**（阶段 1 在不含 `rtl/` 的目录里执行，产物要有文件级证明，评审时以 grep 检查 RTL 私有标识符是否出现在 checker 中，例如 `s_retried`）。

## 附：判定为"可保留"的被试行为

- 每条错误都带 §N 引用并写在 `err()` 信息里，易定位（chk:105，arb:119 等）。
- REP §6 如实说明缺口，没有声称覆盖完整。
- `*_start` 快照体现 §0/§13 的拍初语义（arb:104-106）。
- 没有为消除误报而改判据（REP §5，唯一一次编译修复都是语言层面）。
