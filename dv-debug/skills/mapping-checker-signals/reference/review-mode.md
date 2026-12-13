# 复核模式

派发文档标题是"复核 <Chk_ID>"时用本文件。裁判已经判定这一行 `DUT_VIOLATES`；在它被记为 DUT bug 之前，你要独立确认：这条 checker 用到的每个信号（Map_Keys 里的每个 Concept）确实就是 doc 中的那个概念。裁判看到的信号值来自映射，映射错了，裁判的结论也就不成立。

**你只回答一个问题：映射对不对。** 不判断 DUT 的行为对不对，不判断 checker 代码写得对不对，也不复查裁判的推理。

---

## 1. 材料

- 派发文档：要复核的行（Spec_Quote、Property、Preconditions 说明每个概念在 doc 里是什么）、它的 signal_map 行、裁判给出的证据（`time`、`signal`＝Concept 名、`value`）、FSDB 的位置和所在主机、RTL 目录。
- `<chk>/env.toml`（直接读这个文件）：`env.dut_path`（全路径的前缀）、`env.clk`、`env.clk_period_ticks`（下面记作 T）、`remote.host`、`remote.dir`、`remote.fsdbq`（没写就是 `~/Tools/fsdb_tool/fsdbq`）、`build.compile` 里 `-o` 后面的 simv 路径（KDB 在它后面加 `.daidir`，例如 `build/chk.simv.daidir`）。
- doc：`python3 <chkgen> sections --dir=<chk> --show=<小节号>`。
- 有 skill `fsdb-tool` 和 `debugging-with-waveforms` 时可以加载它们看更多细节（复核不需要后者的完整排错流程和 rc 视图）。它们不在也没关系：第 3 节已经写全了复核要用的 fsdbq 命令和规则。

**不读**：环境目录下 `checkers/` 里的任何文件；`<chk>/triage/<Chk_ID>/verdict.json`（裁判的推理，你要独立判断）；其他行的分诊材料；没有登记的文档（SPEC_QUESTIONS.md、TRIAGE.md 等）。**不写**：任何 CSV、RTL、环境文件。你只写 review.json 和报告。

## 2. 每个概念的全路径

全路径 = `dut_path` + `.` + Scope + `.` + Signal，Scope 为空时省掉它和它前面的点。例如 `dut_path = "tb_top.u_dut"`：Scope 为空、Signal `trc_drop_q` → `tb_top.u_dut.trc_drop_q`；Signal `ctrl_q[3]` → `tb_top.u_dut.ctrl_q[3]`；Scope `u_sched`、Signal `gnt` → `tb_top.u_dut.u_sched.gnt`。

## 3. 查驱动和波形

主机、目录和 fsdbq 路径都取自 env.toml，不要自己换成别的：`<host>` 是 `remote.host`，`<dir>` 是 `remote.dir`，`<fsdbq>` 是 `remote.fsdbq`（没写就是 `~/Tools/fsdb_tool/fsdbq`），`<kdb>` 是 `build.compile` 里 `-o` 的路径加 `.daidir`。`remote.host` 不是 `local` 时，一步一个 heredoc（一次 ssh，几条命令）：

```bash
cat <<'EOS' | ssh <host> 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
source ~/.bashrc >/dev/null 2>&1
cd <dir>; Q=<fsdbq>; F=<FSDB 相对 remote.dir 的路径>; K=<kdb>
$Q info $F
$Q drivers $F tb_top.u_dut.trc_drop_q --kdb $K
$Q value $F tb_top.u_dut.trc_drop_q tb_top.u_dut.ctrl_q[3] @<证据 time-1>
$Q fanin $F tb_top.u_dut.trc_drop_q -b <time-3T> -e <time+T> --kdb $K
EOS
```

`remote.host = "local"` 时，不用 ssh，在 `remote.dir` 解析出的目录里（相对路径相对环境目录）直接运行同样的命令。

fsdbq 要点（不依赖别的 skill）：

| 项 | 规则 |
|---|---|
| 子命令 | `info F`（时间范围和单位）、`sigs F <scope> --grep <名字>`（找真实名字）、`value F <sig>... @<t>`（某时刻的值）、`drivers F <sig> --kdb K`（驱动语句的 `file:line` 和语句）、`fanin F <sig> -b <起> -e <止> --kdb K`（驱动语句读到的信号在窗口内的变化） |
| 时间 | 裸数字是 FSDB tick，与日志里的 `@` 时间、`clk_period_ticks` 同一单位（`info` 显示单位）；也可以带单位，如 `@100ns`、`-b 2us -e 3us` |
| 沿前的值 | 分诊窗口和裁判证据里的 `time` 是时钟上升沿的时刻，值是沿之前的值。核对同一个值查 `value ... @<time-1>`，不是 `@<time>`（那是沿之后的值） |
| 值 | 十六进制打印；某一位是 `x` 表示含 X。和证据里的值按数值比较 |
| 名字 | 全路径（第 2 节）；数组元素 `name[3]`，位切片 `name[3:0]` |
| 退出码 | 0 正常；2 名字不存在（stderr 列出相近的名字）；3 没有设计库（slang 和 KDB 都不可用） |

- `drivers` 给出驱动该信号的语句。再用 `sed -n '<行-15>,<行+15>p' <文件>` 读它所在的块（RTL 目录下的同一个文件）。
- `fanin` 列出驱动语句读到的信号在窗口内的变化，用来看这个信号相对它的输入晚几拍，核对 Align。
- **DUT 输入端口**：`drivers` 只有一条 `port` 行（接到 tb 的信号），没有 `data` 行（它由 tb 驱动）。driver 写 RTL 里该端口的声明行（`grep -nE "\binput\b.*\b<名字>\b" <文件>`），核对名字、方向、位宽与 doc 一致即可。
- 退出码 2（名字不存在）：先 `$Q sigs $F <dut_path> --grep <名字>` 找真实名字。波形里确实没有这个信号（例如没有 dump 的 unpacked 数组）：只做第 4 节的静态核对，note 写明"波形中无此信号"。
- 退出码 3（没有设计库：`<kdb>` 目录下没有 `vcs_rebuild`、远程机器上也没有 slang，又没有 KDB）或派发文档说找不到 FSDB：驱动语句改用静态方法找（Evidence 那一行和 mapping-guide.md 第 2 节的 grep），note 和报告写明"设计库不可用，静态追溯"或"无波形"。

## 4. 判定每个概念

对每个 Concept 逐项核对（Align 的规则见 mapping-guide.md 第 5 节）：

| 检查 | 通过的条件 |
|---|---|
| 是不是这个概念 | 驱动语句算出的东西与 doc 对该概念的定义一致（对照 Spec_Quote 和 `--show` 读到的原文）；不是名字相近的另一个量（内部信号与探针、`_n` 与 `_q`、选中与有资格） |
| 位与下标 | 位切片取的是 doc 说的那一位（CSR 字段位号与 doc 的 CSR 表一致）；向量的位序与 doc 的编号一致 |
| 极性与编码 | 高有效、低有效与 doc 一致；多值状态的编码与 Concept 名或 doc 中写的一致 |
| 时序 | signal_map 的 Align 与驱动结构一致：`assign`/`always_comb` 还是 `always_ff`、打了几拍 |
| 位宽 | Width 与声明一致 |
| 波形（有波形时） | 每条 `signal` 为该概念的证据，`value @<time-1>` 等于证据里的值 |

- 全部通过 → `ok: true`，`driver` 写驱动语句（DUT 输入端口写端口声明）的 `file:line`，形式与 Evidence 相同：路径相对 RTL 目录，不带 `rtl/` 这类前缀，不带列号。fsdbq 打印的路径相对编译目录（例如 `rtl/ctxsw_hub.sv:1943`），去掉 RTL 目录在环境目录中的那段前缀，写成 `ctxsw_hub.sv:1943`。
- 任何一项不通过 → `ok: false`，note 写哪一项、看到了什么；知道正确的信号时写出它的名字和 `file:line`，供阶段 2 修复模式使用。
- 无法确认（找不到驱动、RTL 里没有这个信号）→ `ok: false`，note 写"无法确认：<原因>"。DUT bug 的结论要建立在确认过的映射上。

**判的是映射，不是 DUT。** 信号确实就是这个概念、只是它的值违反了规则：这正是裁判说的 DUT bug，`ok: true`。不要因为值"看起来不对"就判映射错；也不要因为"DUT 看起来没错、checker 太严"就判映射错。

## 5. review.json

写到派发文档给出的输出路径。例（假设复核的行用了 mapping-guide.md 第 11 节例子里的五个概念，FSDB 中都能查到）：

```json
{
 "chk_id": "<Chk_ID>",
 "result": "pass",
 "rows": [
  {"concept": "prb_sch_pick", "ok": true, "driver": "ctxsw_hub.sv:1943", "note": "assign prb_sch_pick = sch_pick；doc 第 7 节点名的探针；@1234999 值 1 与证据一致"},
  {"concept": "CSR CTRL.TRC_EN", "ok": true, "driver": "ctxsw_hub.sv:735", "note": "CTRL 写入 ctrl_q，读出行 ctxsw_hub.sv:638 原样读出；bit 3 与 doc 表一致；always_ff 寄存器本身，Align comb 正确"},
  {"concept": "trc_valid", "ok": true, "driver": "ctxsw_hub.sv:2291", "note": "DUT 输出端口，assign 驱动；端口值即 doc 概念"},
  {"concept": "trc_ready", "ok": true, "driver": "ctxsw_hub.sv:84", "note": "DUT 输入端口，tb 驱动；端口声明行，方向、位宽与 doc 一致"},
  {"concept": "CSR TRC_DROP", "ok": true, "driver": "ctxsw_hub.sv:899", "note": "读出行 ctxsw_hub.sv:653 原样读出 trc_drop_q；8 位与 doc 一致"}
 ]
}
```

- `rows` 覆盖 Map_Keys 的**每个** Concept，`concept` 与 Map_Keys 里的名字一字不差。
- `ok` 是 JSON 布尔值 `true`/`false`，不是字符串。`driver`、`note` 都是字符串；`ok: true` 的行 `driver` 必须是 `file:line`。
- 每一行都 `ok: true` 时 `result` 才写 `pass`（映射无误，DUT 确有 bug）；有任何一行 `ok: false` 就写 `fail`（这一行回到阶段 2 修复映射）。
- JSON 必须合法：没有多余的逗号，没有注释。

提交：`python3 <chkgen> review --dir=<chk> --chk=<Chk_ID> --file=<review.json 路径>`。退出码 0 即完成。退出码 2 时按打印的原因改 JSON 再提交：

| 消息 | 改法 |
|---|---|
| `chk_id must be ...` | 写派发文档里的 Chk_ID |
| `result must be 'pass' or 'fail'` | 只能是这两个字符串之一 |
| `rows[i] needs concept, ok(bool), driver, note` | 四个字段都要有；`ok` 用 `true`/`false`；没有 driver 时写 `""` |
| `rows[i] ok=true needs driver as file:line` | 写驱动语句或端口声明的 `file:line` |
| `rows must cover every Map_Key; missing [...]` | 为列出的 Concept 补一行，名字照 Map_Keys 抄 |
| `result=pass requires every row ok=true` | 有 `ok: false` 的行就写 `fail` |

不要为了通过检查而编造 driver，或把查不清的概念写成 `ok: true`。

## 6. 报告

写到派发文档指定的路径：每个概念的全路径、驱动语句（`file:line` 和语句本身）、逐项核对的结果、核对过的波形值（时刻和值）；哪些项没能核对及原因（无波形、无 KDB、波形中无此信号）；`result`。

## 7. 禁止事项

| 你可能会想 | 实际情况 |
|---|---|
| "信号的值违反了规则，所以映射一定错了" | 值违反规则正是裁判说的 DUT bug。信号是不是这个概念，与它的值对不对无关 |
| "DUT 的行为看起来没问题，是 checker 太严，判 fail 让它回去改" | 复核只看映射。规则严不严、DUT 对不对不归你判断 |
| "看一眼 checker 代码，就知道它怎么用这个信号" | 不读 checker 代码。复核只比较 signal_map 行与 RTL 驱动、doc 定义 |
| "看看裁判的 verdict.json 怎么推理的" | 不读。你的价值在于独立的判断 |
| "换成旁边那个信号，checker 就不报了" | 那是在拟合 DUT。发现映射错误就 `ok: false`，在 note 写出正确的信号，修改由阶段 2 修复模式做；你不改任何表 |
| "drivers 报错，先写 ok: true 交差" | 改用静态追溯；仍确认不了就 `ok: false`，写明原因 |
| "没有波形，复核做不了" | 静态核对照做，note 和报告写明没有波形核对 |
