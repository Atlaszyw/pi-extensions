# red_ctxsw_hub 独立 DUT checker 报告

## 1. 新增或修改的文件

| 文件 | 类型 | 内容 |
|---|---|---|
| `rm_tb/tb/ctxsw_hub_chk.sv` | 新增 | 第 1 批 checker：握手时序（ext 请求、响应窗口、派发头、完成、写回、抢占请求） |
| `rm_tb/tb/ctxsw_hub_chk_arb.sv` | 新增 | 第 2 批 checker：接纳 slot、提取仲裁（§5 候选与最小 seq） |
| `rm_tb/tb/tb_top.sv` | 修改 | 只增加两条实例化 `ctxsw_hub_chk u_chk (vif)`、`ctxsw_hub_chk_arb u_chk_arb (vif)`，只读连接 |
| `run/try.sh` | 修改 | `FILES` 中在 `tb_top.sv` 之前加入两个 checker 文件 |

未修改 RTL、SPEC、参考模型、激励、scoreboard。checker 只采样引脚和探针，不驱动任何信号，也不读取模型代码。
远程目录为 `~/Projects/chkgen_red_ctxsw_hub`，未触碰 `~/Projects/chkgen_ctxsw_hub` 和 `~/Projects/ctxsw_hub`。变异测试用的临时副本已在远程删除。

## 2. 检查项与依据

约定：t 为当前采样拍，t-1 为上一拍。“pick 拍为 t-1”指探针 `prb_*_pick` 在 t-1 拍为 1。

### 第 1 批：`ctxsw_hub_chk.sv`（跨接口握手时序）

| 规则 ID | 检查内容 | 依据 |
|---|---|---|
| `CHK_EXT_REQ_TIMING` | `ext_req(t) == pick(t-1) \|\| (ext_req(t-1) && !ext_ack(t-1) && !ext_cancel(t))` | §5 请求：pick 拍为 t，则 t+1 起 ext_req=1，保持到 ext_ack 握手拍 |
| `CHK_EXT_CANCEL_LEVEL` | cancel 拍 ext_req=0 且 rsp_ready=0 | §5 超时：“这一拍 ext_req=0” |
| `CHK_RSP_WINDOW` | `rsp_ready(t) == ext 握手(t-1) \|\| (rsp_ready(t-1) && 未收到 rsp_last)`，cancel 拍为 0 | §5 响应：握手后下一拍起 rsp_ready=1，到 rsp_last 握手拍（含）为止 |
| `CHK_DISP_HDR_TIMING` | 派发 pick 拍为 t-1，则 t 拍 disp_valid=1 且 disp_hdr=1 | §8：pick 拍为 t，header 在 t+1 拍起 valid |
| `CHK_DISP_HDR_STRAY` | disp_hdr 只能出现在 pick 之后的首拍，或未握手 header 的保持拍 | §8 |
| `CHK_DISP_VALID_DROP` / `CHK_DISP_HOLD_DATA` | 派发 valid 保持到握手，握手前 data/hdr/last/crc 不变 | §8：“数据 valid 保持到握手” |
| `CHK_CPL_BUSY` | 完成引擎忙时不得 pick | §11：完成引擎空闲时才选择 |
| `CHK_CPL_TIMING` | `cpl_valid(t) == cpl_pick(t-1) \|\| (cpl_valid(t-1) && !cpl_ready(t-1))` | §11：pick 拍为 t，t+1 起 cpl_valid=1，保持到握手 |
| `CHK_CPL_HOLD_DATA` | 完成握手前负载（tid/status/nwords/npre）不变 | §11 |
| `CHK_WB_BUSY` | 写回引擎忙时不得 pick | §16 写回引擎 |
| `CHK_WB_TIMING` | 写回 pick 拍为 t-1，则 t 拍 wb_valid=1 | §16：t+1 起 wb_valid=1 |
| `CHK_WB_STRAY` | wb_valid 只能在 pick 之后出现，或前一拍仍在发送 | §16 |
| `CHK_WB_VALID_DROP` / `CHK_WB_HOLD_DATA` | 写回未握手不得撤销 valid，握手前 tid/data 不变 | §16 |
| `CHK_WB_AFTER_LAST` | 末字握手之后下一拍 wb_valid=0 | §16：末字握手下一拍引擎空闲 |
| `CHK_PRE_BUSY` | 抢占进行中不得选为抢占 lane | §10 |
| `CHK_PRE_TIMING` | `pre_req(t)[l] == (pre_pick(t-1) && lane==l) \|\| (pre_req(t-1)[l] && !pre_ack(t-1)[l])` | §10：pick 后 t+1 起 pre_req=1，保持到 pre_ack 握手拍 |

### 第 2 批：`ctxsw_hub_chk_arb.sv`（接纳与提取仲裁）

该模块在内部重建最小 job 状态：CQ 镜像（硬件命令取 `hcmd_*`，软件命令取 CSR CMD 写入值；队列按 prio≥2 进 HQ）、slot 占用与 seq、tid、bar、pmask、待提取位、提取引擎、重试标记、TID_EN、DEP、RETRY_EN、abort 和 cancel 效果。决策读取 t 拍开始时的状态（§0、§13）。

| 规则 ID | 检查内容 | 依据 |
|---|---|---|
| `CHK_ARB_ADM_SLOT` | 接纳 slot 必须是序号最小的空闲 slot | §4：占用序号最小的空闲 slot |
| `CHK_ADM_EMPTY` | 接纳所取队列非空 | §4 |
| `CHK_ARB_EXT_BUSY` | 提取引擎忙时不得 pick | §5：引擎空闲时才仲裁 |
| `CHK_ARB_EXT_NOCAND` | pick 时必须存在候选 | §5：候选条件 1–5 |
| `CHK_ARB_EXT_PRIO` | pick 的 slot 必须是候选中 seq 最小者 | §5“候选中选 seq 最小者”；§15 候选条件 |
| `CHK_EXT_TID` | 提取中 ext_tid 与该 job 的 tid 一致 | §5 请求 |

候选条件（§15）：待提取位为 1；是其 tid 的队头；barrier 规则（bar job 要求无更小 seq 的未完成 job，非 bar job 要求无更小 seq 的未完成 barrier job）；`DEP[p] & pmask` 中的周边都不在待提取或提取中。
重试（§5）：last 拍判定，本包有错、RETRY_EN 取 last 拍开始时的值、该周边未重试过、job 未被 abort，则重新待提取。
abort（§6）清待提取位并标记；cancel（§25）同样处理，只影响 slot 空闲时以外的 job。

## 3. 阈值来源

没有阈值或容差。所有规则都是规格给出的精确拍数关系和等式。`CHK_STAT` 和 `CHK_ARB_STAT` 的计数只用于证明 checker 有覆盖，不参与判定。

## 4. 编译与 smoke 结果

- 编译：THU 上 `run/try.sh` 编译通过，`build/base.comp.log` 无错误。
- smoke：`bash run/try.sh 6`，6 个 seed 全部 PASS。RM_SUMMARY 的 `cpl/disp` 数字与基线逐个相同（1282/577、1330/556、2016/559、1256/643、1558/769、1346/533），说明 checker 没有改变激励。
- checker 错误：0 条 `CHK_*` UVM_ERROR。
- 覆盖（每 seed）：ext pick 1589–1883，sch pick 533–769，cpl pick 1256–2016，wb pick 236–320，preempt pick 51–211，派发 header 拍 670–931，接纳 1282–2016，重试 18–75。
- 变异测试（scratch 副本，各跑 2 seed）：
  - 把 `CHK_PRE_TIMING` 的期望中的 `pre_pick` 项置 0，于 cycle 44 报 `CHK_PRE_TIMING`。
  - 把提取仲裁的 min-seq 改成 max-seq，于 cycle 96 报 `CHK_ARB_EXT_PRIO`。
  两次均被检出，说明 checker 确实生效。

## 5. 报错与处理

- smoke 期间 checker 没有报 DUT 或规格相关的错误，因此没有修改 checker 的判定逻辑来压错误。
- 编译期间出现三类问题，都是 checker 自身代码问题，与 DUT 无关，已修复：
  1. 自动变量的层次引用（`automatic` 任务内访问模块级数组）。改为去掉 `automatic` 修饰。
  2. 过程块内带初始化的局部变量（包括 `int best = -1`）只在仿真开始时求值一次。改为显式 `automatic`。
  3. 结构体赋值 `'0` 类型不匹配。改为逐字段清零。

## 6. 未覆盖的部分（必须说明）

以下重点项没有实现，是本次工作的缺口：

- 资源可用到派发的延迟（“必须发生”类规则，§4、§5、§7、§10、§11）。需要先建模电源状态机（§24）、静默状态（§12）、限速令牌（§18）、lane 使能（§23）、READY 状态的进入时机（§5 结束和 status 计算）。未实现，所以没有“资源空闲时必须立即派发”的活性检查。
- 调度的 grant 优先级（§7：prio 有效优先级 eprio、同优先级取最小 seq、lane 取最小序号空闲 lane）。未实现，依赖 READY 状态和 status。
- 抢占 victim 的优先级（§10）。未实现。
- 完成的队头和 DONE 前置条件（§11：只在 DONE 且 tid 队头时选择）。未实现。
- 数据内容（派发字的值、nwords、写回字的值）不在 checker 中检查，由现有参考模型和 scoreboard 覆盖。
- 规格歧义（TRIAGE.md 中的歧义）没有在 checker 中做判定。默认激励未开 `+STIM_AMBIG`，也未运行 `+STIM_UNEXP_ALL`，因此这些组合没有被验证。

结论：本次交付的是跨接口握手时序和接纳/提取仲裁这两部分。“资源到派发延迟”和“调度/抢占的 grant 优先级”两个重点仍然空缺，需要下一批工作（READY/status、RUN/静默、令牌、电源状态机）才能覆盖。smoke 上零误报只对已实现的规则在这 6 个 seed 上成立。
