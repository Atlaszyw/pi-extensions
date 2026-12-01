# ctxsw_hub 规格

上下文切换控制中枢。接收切换命令，从周边模块提取上下文存入 slot，把 slot 内容派发给下游执行 lane，
并支持抢占：把运行中的低优先级 job 的现场回收到 slot，之后恢复执行。

这是可行性实验用的假设规格。公共定义在 `common/ctxsw_hub_pkg.sv`，全部信号在 `common/ctxsw_hub_if.sv`。

## 0. 时序约定（全局）

- 单时钟 `clk`，异步低有效复位 `rst_n`。
- “第 t 拍”指以第 t 个上升沿结束的周期。握手在 valid 和 ready 同为 1 的拍发生。
- **所有决策读取第 t 拍开始时的寄存器状态和第 t 拍的输入，结果从 t+1 拍起可见**，除非本规格另有说明。
- 同拍事件的生效顺序见第 13 节。

## 1. 参数

`NPERI=4`，`NSLOT=8`，`NLANE=2`，`MAXW=6`（每周边每 slot 最多字数），`SPILLW=4`（现场最多字数），
`CQ_DEPTH=4`，`MAXPRE=2`（一个 job 最多被抢占次数），`TID_W=4`，`DW=32`。

## 2. job 生命周期

```
空闲 → EXTRACT → READY → DISPATCH → RUN → DONE → 空闲
                   ↑                  ↓
                   └──── PREEMPT ─────┘
```

`seq` 是 job 被接纳时分配的递增序号，seq 小的 job 更老。slot 被占用的 job 称为未完成 job。
某 tid 的未完成 job 中 seq 最小者称为该 tid 的**队头**。

status 取 job 期间出现过的最大值：
`OK=0 < ABORT=1 < REJECT=2 < BADCMD=3 < EXTERR=4 < OVF=5 < TIMEOUT=6 < PARERR=7 < EXECERR=8`。

## 3. 命令入口

命令字段 `{tid, prio[1:0], pmask[NPERI], lmask[NLANE]}`，有两个来源：

- 硬件：`hcmd_valid/ready`。
- 软件：写 CSR `CMD`。若 `sw_pend=1`，本次写被丢弃并置 `ERR_STAT.SW_DROP`；否则从下一拍起 `sw_pend=1`。

入队（CQ，深度 `CQ_DEPTH`，FIFO）：

- CQ 未满且至少一个来源有命令时，第 t 拍入队一条。`prb_cq_enq=1`，`prb_cq_src`：0 硬件，1 软件。
- 两个来源同时有命令时，选上次入队者的另一方；复位后视为上次是软件，即硬件先。只有一个来源时直接入队，同样更新“上次入队者”。
- `hcmd_ready = CQ未满 且 本拍选中硬件`。
- CQ 未满的判定用第 t 拍开始时的计数，不考虑同拍出队。
- 入队的命令从 t+1 拍起可以被接纳。

## 4. 接纳

第 t 拍若 CQ 非空、存在空闲 slot、静默状态为 RUN，则 CQ 头部被接纳（必须发生，不得延后）：

- 占用**序号最小**的空闲 slot。`prb_adm_valid=1`，`prb_adm_slot`。
- 分配 seq，从 t+1 拍起进入 EXTRACT。
- `pmask==0` 或 `lmask==0`：status=BADCMD，从 t+1 拍起直接进入 DONE，不提取不派发。
- 否则若 `TID_EN[tid]==0`（用第 t 拍开始时的值）：status=REJECT，同样直接进入 DONE。

## 5. 提取

每个周边 p 有一个提取引擎，同时只服务一个 job。

**仲裁。** 引擎空闲时，第 t 拍在“EXTRACT 且 p 待提取”的 job 中选 seq 最小者（必须发生）。
`prb_ext_pick[p]=1`，`prb_ext_slot[p]`。该 job 的 p 位不再待提取，转为提取中。

**请求。** 从 t+1 拍起 `ext_req[p]=1`、`ext_tid[p]=tid`，保持到 `ext_ack[p]=1` 的握手拍。

**响应。** 握手后下一拍起 `rsp_ready[p]=1`，直到收到 `rsp_last[p]` 的那拍（含）。之后下一拍引擎空闲，可以仲裁。

一个响应包内：

- 字按到达顺序存入 slot 的第 p 段。超过 `MAXW` 的字丢弃，并记本包溢出。
- `rsp_err=1` 的字照常存储，并记本包出错。
- 在 last 拍判定本包：
  - 本包出错、`CTRL.RETRY_EN=1`（用 last 拍开始时的值）、本 job 的周边 p 尚未重试过：丢弃本包全部字和溢出记录，p 重新待提取，标记已重试。不改 status。
  - 否则：出错则 status 并入 EXTERR，溢出则并入 OVF。字保留。

**超时。** 令 `TMO=CSR.TMO`，0 表示关闭。进展事件指 ext 仲裁拍、ext 握手拍、响应字接收拍。
设最后一次进展在第 q 拍，若 q+1 到 q+TMO 拍都没有进展，则在第 q+TMO+1 拍 `ext_cancel[p]=1`（单拍），
这一拍 `ext_req[p]=0`、`rsp_ready[p]=0`，并从 q+TMO+2 拍起引擎空闲。job 的 status 并入 TIMEOUT，当前包的字丢弃，不重试。
无进展的判断以当拍开始时的 TMO 为准：TMO 被改小时，只要已无进展的拍数不小于当前 TMO，下一拍就取消。

**结束。** 记所有待提取和提取中都清空的那一拍为 t（last 拍、cancel 拍或 abort 拍）：

- 已 abort：status 并入 ABORT，从 t+2 拍起进入 DONE。
- status≠OK：从 t+2 拍起进入 DONE。
- 否则从 t+2 拍起进入 READY。t+1 拍 job 仍处于 EXTRACT。

## 6. abort

`abort_valid` 单拍脉冲，带 `abort_tid`。作用于第 t 拍开始时 tid 相同的所有 job：

| job 状态 | 行为 |
|---|---|
| EXTRACT | 未开始的提取不再发起；进行中的不撤回，响应继续接收但全部忽略（不存、不计错、不计溢出、不重试、超时不计入 status）；排空后结束 |
| READY | 从 t+1 拍起进入 DONE，status 并入 ABORT |
| 其他 | 无影响 |

## 7. 调度

第 t 拍，在静默状态 RUN 且 `ctrl_pause=0` 时，至多做一次派发选择（必须发生）。

候选 job 需同时满足：处于 READY、是其 tid 的队头、`lmask` 中存在空闲 lane。

- 选 prio 最高者，prio 相同选 seq 最小者。
- lane 取 `lmask` 中序号最小的空闲 lane。
- `prb_sch_pick=1`、`prb_sch_slot`、`prb_sch_lane`。从 t+1 拍起 job 进入 DISPATCH，lane 变忙。

lane 空闲指：没有 job 占用，且没有未结束的抢占请求（`pre_req[l]` 未完成握手）。

## 8. 派发

每个 lane 一个派发流 `disp_*[l]`，valid/ready，数据 valid 保持到握手。

- 第 1 拍：`disp_hdr=1`，数据为 `mk_hdr(tid, prio, resume, nwords)`。
- 之后按周边序号升序发送每段的全部字，同段内按存储序，然后发送现场字（如有）。
- `nwords` 是上下文字数加现场字数。末拍 `disp_last=1`。job 的上下文字数总大于 0。
- pick 拍为 t，则 header 在 t+1 拍起 valid。header 握手后下一拍起发送第 1 个数据字，数据字之间无强制空拍。
- 末拍握手的下一拍起 job 进入 RUN。

**奇偶校验。** 写 CSR `INJ_PAR` 后，下一个被存入 slot 的上下文字带错误校验（只作用一次；在 abort 忽略的字上不生效）。
带错误校验的字被**派发握手**时，job 的 status 并入 PARERR，派发继续，数据不变。现场字没有校验。
被重试丢弃的字如果带错误校验，错误随之消失，且注入已消耗。

## 9. 执行反馈

- `exec_done[l]` 单拍脉冲，带 `exec_err[l]`。lane 处于 RUN 时：job 从下一拍起进入 DONE；`exec_err=1` 则 status 并入 EXECERR；lane 从下一拍起空闲。
- lane 不处于 RUN 时收到 `exec_done`：忽略，置 `ERR_STAT.EXEC_UNEXP`。

## 10. 抢占

第 t 拍若同时满足：`CTRL.PREEMPT_EN=1`、静默状态 RUN、`ctrl_pause=0`、没有进行中的抢占、本拍没有调度选择，则：

1. 取 J：所有“READY 且是 tid 队头、`lmask` 中没有空闲 lane”的 job 中 prio 最高者，prio 相同取 seq 最小者。没有则不抢占。
2. 在 J 的 `lmask` 中找 lane：其上 job V 处于 RUN，`V.prio < J.prio`，`V.npre < MAXPRE`，且 V 没有收到本拍的 `exec_done`。没有则不抢占。
3. 多个候选时选 V.prio 最低者，相同选 V.seq 最大者。
4. `prb_pre_pick=1`、`prb_pre_lane`（必须发生）。从 t+1 拍起 `pre_req[l]=1`，保持到 `pre_ack[l]=1` 的握手拍。

下游回应：

- `pre_nack[l]=1`：下游在握手拍或之前已发出 `exec_done`，本次抢占作废。
- `pre_nack[l]=0`：下游停止执行，不再发 `exec_done`，并通过 `spill_*[l]` 送回 1 到 `SPILLW` 个现场字。job 从握手下一拍起进入 PREEMPT。超过 `SPILLW` 的字丢弃并置 `ERR_STAT.SPILL_OVF`。

`spill_ready` 恒为 1。收到 `spill_last` 的拍记为 t：新现场整体替换旧现场，`npre+1`，resume 置 1，`PRE_CNT+1`，
job 从 t+2 拍起进入 READY，lane 从 t+1 拍起空闲。PREEMPT 期间不受 abort 影响，回到 READY 后恢复受影响。

抢占进行中指从 pick 拍的下一拍起，到 nack 握手拍或 `spill_last` 拍为止。

## 11. 完成

完成引擎空闲时，第 t 拍在“DONE 且是 tid 队头”的 job 中选 seq 最小者（必须发生），`prb_cpl_pick=1`、`prb_cpl_slot`。
从 t+1 拍起 `cpl_valid=1`，保持到握手。负载：`tid`、`status`、`nwords`、`npre`。

- `nwords` 是该 job 最后一次派发 header 中的值，从未派发为 0。
- 握手拍为 t：slot 从 t+1 拍起空闲，引擎从 t+1 拍起空闲。`CPL_CNT+1`，模 2^16 回绕；
  status≠OK 时置 `IRQ_STAT.ERRJOB`；合并计数加 1，达到 `COAL_TH`（0 按 1 处理，用第 t 拍开始时的值）时置 `IRQ_STAT.COAL` 并清零计数。

## 12. 静默、跟踪、CSR

**静默。** 状态 RUN、DRAIN、HALT，复位为 RUN。

- `CTRL.QUIESCE=1` 时，RUN 在下一拍转 DRAIN。DRAIN 和 HALT 下不接纳、不调度、不发起新抢占；提取和进行中的抢占继续。
- DRAIN 下，若第 t 拍开始时没有 EXTRACT、DISPATCH、RUN、PREEMPT 状态的 job，没有 lane 忙，没有进行中的抢占，完成引擎空闲，且没有“DONE 且是 tid 队头”的 job，则 t+1 拍转 HALT，并置 `IRQ_STAT.QUIESCED`。
- `CTRL.QUIESCE=0` 时，DRAIN 或 HALT 在下一拍转 RUN。转移判定同拍冲突时，`QUIESCE=0` 优先。

**跟踪。** 深度 2 的 FIFO，输出 `trc_*`（valid/ready，负载 `{tid, lane, resume}`）。
调度选择拍若 `CTRL.TRC_EN=1`（用该拍开始时的值）产生一个事件：FIFO 满且本拍没有出队时丢弃，`TRC_DROP+1`（饱和于 255）；否则入 FIFO。

**CSR 接口。** `csr_valid` 拍接受命令，`csr_ready` 恒为 1。读在第 t 拍接受，读取第 t 拍开始时的值，`csr_rvalid=1` 和 `csr_rdata` 在 t+1 拍输出。
写在第 t 拍接受，从 t+1 拍起可见。

| 地址 | 名称 | 属性 | 复位 | 说明 |
|---:|---|---|---|---|
| 0x00 | ID | RO | 0xC7 | |
| 0x01 | CAP | RO | 见 pkg | `{NLANE[3:0], NSLOT[3:0], NPERI[3:0]}` |
| 0x02 | CTRL | RW | 0 | [0] RETRY_EN [1] PREEMPT_EN [2] QUIESCE [3] TRC_EN |
| 0x03 | TID_EN | RW | 0xFFFF | 按 tid 使能 |
| 0x04 | TMO | RW | 0 | 超时拍数，[11:0] |
| 0x05 | STATUS | RO | 1 | [0] 全空：无未完成 job、CQ 空、`sw_pend=0`；[1] HALT；[2] DRAIN；[15:8] slot 占用位图 |
| 0x06 | ERR_STAT | W1C | 0 | [0] SW_DROP [1] EXEC_UNEXP [2] SPILL_OVF [3] CSR_BAD |
| 0x07 | IRQ_STAT | W1C | 0 | [0] COAL [1] ERRJOB [2] QUIESCED |
| 0x08 | IRQ_MASK | RW | 0 | [2:0] |
| 0x09 | COAL_TH | RW | 1 | [7:0] |
| 0x0A | CPL_CNT | RO，写清零 | 0 | 16 位。同拍写和递增时结果为 1 |
| 0x0B | PRE_CNT | RO，写清零 | 0 | 16 位。同拍写和递增时结果为 1 |
| 0x0C | TRC_DROP | RO，写清零 | 0 | 8 位。同拍写和递增时结果为 1 |
| 0x0D | INJ_PAR | 写 | 读 0 | 写任意值，武装一次注入 |
| 0x10 | CMD | 写 | 读 0 | [3:0] tid [5:4] prio [9:6] pmask [11:10] lmask |
| 0x20+s | SLOT_STATE[s] | RO | 0 | [2:0] 状态：0 空闲 1 EXTRACT 2 READY 3 DISPATCH 4 RUN 5 PREEMPT 6 DONE；[7:4] tid |

其余地址：读 0，写无效，置 `ERR_STAT.CSR_BAD`。W1C 和写清零的寄存器，硬件置位优先于软件清除。未定义位读 0。

`irq = |(IRQ_STAT & IRQ_MASK)`，组合输出，与寄存器同拍变化。

复位后全部清空，所有输出为 0（`hcmd_ready` 按第 3 节计算），CSR 取复位值，硬件入队优先。

## 13. 同拍生效顺序

所有决策都读第 t 拍开始时的状态。同拍事件对模型状态的生效顺序：

1. CSR 读
2. 决策：调度、提取、抢占、完成选择
3. abort
4. CSR 写
5. 入队和接纳（因此与 abort 同拍接纳的 job 不被取消）
6. 响应字、ext 握手、派发握手、`exec_done`、抢占握手、现场字、完成握手

推论：abort 与调度选择同拍时选择获胜，abort 对该 job 无效。abort 与提取选择同拍时，该周边提取照常发起，响应被忽略。

## 14. 环境契约

- 周边：`ext_ack` 只在 `ext_req=1` 时有效。握手后至少返回 1 个字。看到 `ext_cancel` 后下一拍撤销 `rsp_valid`，不再发送该包。`rsp_valid` 保持到握手或 cancel。
- 下游：`exec_done` 至少晚于派发末拍 1 拍。每个 `pre_req` 回应一次 `pre_ack`。
  `pre_nack=0` 时第一个现场字至少晚于握手 1 拍。

---

# 规格 v2 扩展

本部分与前文冲突时以本部分为准。pkg 和 if 已同步更新。

## 15. 对前文的修改

**命令字段**增加 `bar`（1 位）：硬件 `hcmd_bar`，CSR `CMD[12]`。

**双命令队列（替换第 3、4 节的 CQ）。** 两个深度 `CQ_DEPTH` 的 FIFO：`prio>=2` 进 HQ，否则进 LQ。

- 来源有资格：有命令，且其命令的目标队列第 t 拍开始时未满。
- 两个来源都有资格时，选上次入队者的另一方；只有一方有资格时选它。规则和复位值同第 3 节。
- `hcmd_ready = 按 hcmd_prio 算的目标队列未满 且 (软件无资格 或 上次入队者是软件)`，与 `hcmd_valid` 无关。
- 接纳选队列：两队都非空时选 HQ；但若 `hq_streak==4` 选 LQ。选中的队因保留规则不能接纳时，改选另一队（若非空且可接纳）。
- 保留规则：LQ 头部需要 `空闲 slot 数 > RSV`，HQ 头部需要 `空闲 slot 数 > 0`。
- `hq_streak`：接纳 HQ 且该拍 LQ 非空时加 1；接纳 LQ 时清零；其他情况不变。
- `prb_adm_q`：0 LQ，1 HQ。接纳规则的其余内容同第 4 节，条件满足时必须发生。

**提取候选（替换第 5 节“仲裁”的候选条件）。** job J 对周边 p 是候选，需同时满足：

1. J 处于 EXTRACT 且 p 待提取；
2. J 是其 tid 的队头；
3. 没有 seq 更小的未完成 barrier job；
4. 若 J 是 barrier job，没有任何 seq 更小的未完成 job；
5. `DEP[p] & J.pmask` 中的周边对 J 都已提取完成（不处于待提取或提取中）。

候选中选 seq 最小者，必须发生。环境保证 `DEP` 无环。abort 后的 job 没有待提取项，不受这些条件影响。

**调度和抢占中的 prio** 用有效优先级 eprio（第 17 节），比较 `V.prio < J.prio` 时左边用 V 的原始 prio，右边用 J 的 eprio。header 和完成负载用原始 prio。

**调度**另加条件：限速开启时需要 `tokens>0`（第 18 节）。候选存在但无 token 时不算调度选择，抢占判定照常进行。

**派发（替换第 8 节的奇偶校验，并扩展 header）。**

- header 改为 `mk_hdr(tid, prio, resume, crc, nwords)`。`crc` 是 pick 拍开始时的 `CTRL.CRC_EN`。
- crc=1 时，全部数据字之后多发 1 拍 CRC，`disp_crc=1`、`disp_last=1`，数据低 16 位为 CRC，高 16 位为 0。`nwords` 不计 CRC 拍。
- CRC-16/CCITT：多项式 0x1021，初值 0xFFFF，不反射，无异或输出；按实际发送的数据字计算，每字从 bit 31 到 bit 0 依次移入。
- 上下文字以 SECDED 保护，现场字无保护。写 CSR `INJ_ECC` 武装一次注入：`wdata[0]=0` 单比特（翻转 bit 3），`wdata[0]=1` 双比特（翻转 bit 3 和 bit 17）。下一个实际存入 slot 的上下文字被翻转。abort 忽略的字不消耗注入；被重试丢弃的字已消耗。
- 同一拍多个周边存字时，按周边序号升序视为先后，序号最小者消耗注入。
- 第 t 拍存入的字只看第 t 拍开始时的武装状态和模式。同拍写 `INJ_ECC` 不影响本拍的字；若已武装且本拍有字存入，旧注入被消耗，新写入重新武装。已武装时再写，模式取后写的值。
- 派发握手单比特错的字：发送纠正后的数据，`ECC_CE_CNT+1`。双比特错的字：发送翻转后的数据，status 并入 ECCERR。

**静默。** DRAIN 转 HALT 的条件中，增加“没有 WRITEBACK 状态的 job”。

**同拍顺序。** 第 13 节第 6 项增加：结果字、写回握手、`kill_ack`。

**status 编码。** `OK=0 ABORT=1 REJECT=2 BADCMD=3 EXTERR=4 OVF=5 TIMEOUT=6 ECCERR=7 EXECERR=8 WBERR=9 KILLED=10`，取最大值。

## 16. 写回阶段

job 处于 RUN 时，下游可通过 `res_*[l]` 送回结果包，用于更新周边上下文。`res_ready[l]` 等于 lane 上的 job 处于 RUN。

- 每包属于一个周边：`res_peri[l]` 在包内不变，`res_last` 结束。字存入 job 的结果缓冲第 p 段，该段标记为脏。
- p 不在 `pmask` 中：整包丢弃，置 `ERR_STAT.RES_BAD`。超过 `MAXW` 的字丢弃，置 `ERR_STAT.RES_BAD`，已存的字保留。`RES_WORDS` 统计实际存入的字。
- 抢占握手 `pre_nack=0` 或 `kill_req` 拍：清除全部结果和脏标记。

`exec_done` 第 t 拍，lane 处于 RUN：

- `exec_err=1` 或没有脏段：按第 9 节进入 DONE，结果丢弃。
- 否则从 t+1 拍起进入 WRITEBACK，lane 从 t+1 拍起空闲。

**写回引擎。** 每周边一个。空闲时第 t 拍在“WRITEBACK 且 p 脏”的 job 中选 seq 最小者（必须发生），`prb_wb_pick[p]`、`prb_wb_slot[p]`。
从 t+1 拍起 `wb_valid[p]=1`，逐字发送结果缓冲的第 p 段，`wb_tid[p]`、`wb_data[p]`，末字 `wb_last[p]=1`，valid/ready 握手。末字握手拍采样 `wb_err[p]`，为 1 时 status 并入 WBERR。末字握手下一拍引擎空闲。`WB_WORDS` 统计握手字数。

全部脏段写完的拍记为 t：job 从 t+2 拍起进入 DONE，t+1 拍仍处于 WRITEBACK。WRITEBACK 不受 abort 影响。写回不修改 slot 里的上下文。

## 17. 老化

CSR `AGE_TH`，0 表示关闭。job 进入 READY 的第一拍为 r，第 t 拍 `eprio = min(3, prio + floor((t-r)/AGE_TH))`。离开 READY 后重新计算。

## 18. 限速

CSR `RATE_BURST`（0 表示关闭）、`RATE_PERIOD`。周期计数器自复位起逐拍运行，计到 `RATE_PERIOD-1` 时清零，并让 `tokens` 加 1（饱和于 `RATE_BURST`）；`RATE_PERIOD=0` 时不补充。
写 `RATE_PERIOD` 清零周期计数器，写 `RATE_BURST` 令 `tokens` 等于新值。开启时每次调度选择消耗 1 个 token，同拍补充和消耗相抵。写 `RATE_BURST` 与同拍的补充和消耗冲突时，写优先。写 `RATE_PERIOD` 只清周期计数器，同拍的补充和消耗照常作用于 `tokens`。

## 19. 运行看门狗

CSR `RUN_TMO`，0 表示关闭。job 进入 RUN 的第一拍为 r。第 t 拍若 `t >= r+RUN_TMO`，job 仍在 RUN，尚未发过 kill，lane 上没有未结束的抢占请求，且本拍没有 `exec_done`，则 `kill_req[l]=1`（组合输出，单拍），`KILL_CNT+1`。

发出拍及之后，job 不可被选为抢占牺牲者（kill 优先于同拍的抢占判定）。`kill_req` 拍到达的结果字照常存入并计入 `RES_WORDS`，随后被清除。下游在之后任意一拍回 `kill_ack[l]`，job 从下一拍起进入 DONE，status 并入 KILLED，lane 从下一拍起空闲。下游在 `kill_req` 之后不再发 `exec_done`、结果和现场字。

## 20. 错误日志

深度 4 的 FIFO。status>=EXTERR 的 job 完成握手时入队 `{status[3:0], tid[3:0]}`。FIFO 满且本拍没有出队时丢弃，置 `ERR_STAT.ELOG_OVF`。
读 `ELOG_POP` 返回头部并出队，空时返回 0。`ELOG_CNT` 读当前项数。

## 21. 新增 CSR

| 地址 | 名称 | 属性 | 复位 | 说明 |
|---:|---|---|---|---|
| 0x02 | CTRL | RW | 0 | 增加 [4] CRC_EN |
| 0x06 | ERR_STAT | W1C | 0 | 增加 [4] RES_BAD [5] ELOG_OVF |
| 0x0D | INJ_ECC | 写 | 读 0 | 替换 INJ_PAR，`wdata[0]` 选单/双比特 |
| 0x0E | ELOG_CNT | RO | 0 | [2:0] |
| 0x0F | ELOG_POP | 读出队 | 0 | [7:0]，写忽略 |
| 0x11 | AGE_TH | RW | 0 | [11:0] |
| 0x12 | RATE_BURST | RW | 0 | [3:0] |
| 0x13 | RATE_PERIOD | RW | 0 | [11:0] |
| 0x14 | RUN_TMO | RW | 0 | [11:0] |
| 0x15 | RSV | RW | 0 | [3:0]，保留给 HQ 的 slot 数 |
| 0x16+p | DEP[p] | RW | 0 | [3:0]，提取依赖 |
| 0x1E | DBG_SEL | RW | 0 | [2:0] slot [5:4] 周边 [10:8] 字序号 |
| 0x1F | DBG_DATA | RO | 0 | 所选上下文字的存储值（含注入翻转，不纠错）；slot 空闲或字不存在时为 0 |
| 0x30+l | LANE_BUSY[l] | RO，写清零 | 0 | 16 位，lane 不空闲的拍数 |
| 0x34+p | PERI_WORDS[p] | RO，写清零 | 0 | 16 位，实际存入 slot 的上下文字数（被重试丢弃的也计入） |
| 0x38 | RETRY_CNT | RO，写清零 | 0 | 16 位 |
| 0x39 | TMO_CNT | RO，写清零 | 0 | 16 位，`ext_cancel` 次数 |
| 0x3A | KILL_CNT | RO，写清零 | 0 | 16 位 |
| 0x3B | RES_WORDS | RO，写清零 | 0 | 16 位 |
| 0x3C | WB_WORDS | RO，写清零 | 0 | 16 位 |
| 0x3D | ECC_CE_CNT | RO，写清零 | 0 | 16 位 |
| 0x40+t | TID_CPL[t] | RO，写清零 | 0 | 8 位回绕，tid 的完成数 |

写清零的计数器都遵循“同拍写和递增结果为 1”（单拍增量大于 1 时取增量）。SLOT_STATE 的状态编码增加 7 WRITEBACK。

## 22. 环境契约补充

- 下游：结果包只在 RUN 期间发送，每次运行每周边至多一包，且全部结果包的末拍早于 `exec_done`。抢占握手（nack=0）之后不再发结果字。
- 周边：`wb_ready` 可任意背压，但不能永久为低。

---

# 规格 v3 扩展

本部分与前文冲突时以本部分为准。

## 23. lane 使能

CSR `LANE_EN`，[1:0]，复位 3。调度和抢占中，“空闲 lane”和被选 lane 都必须使能（用第 t 拍开始时的值）。
第 10 节第 2 步的 lane 也必须使能。已在被禁用 lane 上的 job 继续运行。

## 24. 周边电源管理

每周边一个电源状态机：ON、SLEEP、OFF、WAKE，复位为 ON。输出 `pwr_req[p]`，输入 `pwr_ack[p]`。复位后 `pwr_req=1`，环境保证 `pwr_ack=1`。

CSR `PD_IDLE`，[11:0]，0 表示不主动下电。周边 p 的**需求**：提取引擎非空闲、写回引擎非空闲、存在提取候选或写回候选，任一成立。提取候选指第 15 节条件 1–5，写回候选指 WRITEBACK 且 p 脏。

- ON：第 t 拍有需求则空闲计数清零，否则加 1。`PD_IDLE≠0` 且计数在第 t 拍达到 `PD_IDLE` 时，t+1 拍起 `pwr_req=0`，进入 SLEEP。
- SLEEP：`pwr_ack=0` 的下一拍进入 OFF，`PD_CNT+1`。
- OFF：第 t 拍有需求时，t+1 拍起 `pwr_req=1`，进入 WAKE。
- WAKE：`pwr_ack=1` 的下一拍进入 ON，空闲计数清零。

第 5 节提取仲裁和第 16 节写回仲裁只在该周边处于 ON 时进行，“必须发生”也只在 ON 时要求。

CSR `PWR_STAT`，[3:0]，bit p 为 1 表示周边 p 处于 ON。

## 25. 按 slot 取消

写 CSR `CANCEL`（`wdata[2:0]` 为 slot 号）对该 slot 的 job 产生与第 6 节 abort 相同的效果，slot 空闲时无效果。第 t 拍接受的写，作用于第 t 拍开始时的 job，生效顺序同第 13 节第 4 项。读返回 0。

## 26. 饥饿监测

CSR `STARVE_TH`，[11:0]，0 表示关闭。job 进入 READY 的第一拍为 r，第 t 拍若 `t >= r+STARVE_TH`、job 仍在 READY 且本次 READY 期间尚未标记，则标记，并置 `IRQ_STAT.STARVE`（bit 3），`STARVE_CNT+1`。`IRQ_MASK` 扩展到 [3:0]。

## 27. kill 后重启

`CTRL[5]` RESTART_EN。`kill_ack` 第 t 拍：

- RESTART_EN=1（用第 t 拍开始时的值）且 job 未重启过：status 不变，resume 清 0，现场清除，已重启标记置 1，job 从 t+2 拍起进入 READY，lane 从 t+1 拍起空闲。下一次派发的 header 不含现场字。
- 否则按第 19 节进入 DONE，status 并入 KILLED。

`npre` 不因重启改变。重启后 kill 标记清除，这个 job 可以再次被 kill，也可以再被选为抢占牺牲者（第 19 节的限制只到本次 kill 结束）。

## 28. 新增 CSR

| 地址 | 名称 | 属性 | 复位 |
|---:|---|---|---|
| 0x1A | PD_IDLE | RW | 0 |
| 0x1B | LANE_EN | RW | 3 |
| 0x1C | PWR_STAT | RO | 0xF |
| 0x1D | CANCEL | 写 | 读 0 |
| 0x28 | STARVE_TH | RW | 0 |
| 0x29 | STARVE_CNT | RO，写清零 | 0 |
| 0x3E | PD_CNT | RO，写清零 | 0 |

## 29. 环境契约补充

`pwr_ack` 在 `pwr_req` 变化后若干拍跟随，不能永久不跟随。
