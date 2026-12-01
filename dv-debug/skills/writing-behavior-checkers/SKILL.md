---
name: writing-behavior-checkers
description: Use when mapped checkers.csv rows must become SystemVerilog DUT behavior checkers (bind modules or a UVM chk_env under <env>/checkers/gen), or when a checker judged DUT_CONFORMS with fix_class=code needs an implementation fix — dispatched as stage 3 of generating-behavior-checkers; writes each rule exactly as the row states it, never from RTL decision logic.
---

# 行为 checker 生成（阶段 3）

阶段 1 只凭 doc 写好了规则（Property、Preconditions、Switches、Threshold），阶段 2 为规则里的每个概念找到了 RTL 信号（signal_map）并写好了 env.toml。你把每一行写成一个能编译进现有环境的 SystemVerilog checker。checker 的判定**只来自这一行写的语义**：RTL 只用来确认端口名、信号声明和时序对齐。照着 RTL 的判定逻辑写断言，checker 就只是在复述 DUT，DUT 的 bug 永远报不出来。所以每个条件、每个数字都要能指回这一行的某一列，指不回去的就是编造；这一行没写清、不补就写不出来的，转 pending 交给人，不要猜。

**必读**（完整路径在派发文档的"输入"里）：
- `reference/conventions.md`：文件和名字、端口与 bind、每条 checker 的骨架、阈值、复位、对齐、uvm_comp 接入、类别 → 样例对照表、转 pending 的行、lint 代码表。
- `reference/patterns/*.sv`：13 个编译、运行过的样例（写在虚构的 demo_dut 上），按 conventions.md 第 10 节挑最接近的那个照抄结构。
- `reference/fix-mode.md`：只在修复模式下读。

## 两种派发

| 派发文档标题 | 做什么 |
|---|---|
| `stage 3 批次 <n>` | 按下面的"流程"为本批每一行写 checker |
| `stage 3 修复 <Chk_ID>` | 只按 `reference/fix-mode.md` 修这一行的代码，或者把它转 pending |

## 能读什么

- 派发文档里内嵌的行（JSON）和它们用到的 signal_map 行；`<chk>/env.toml`。
- doc：`python3 <chkgen> sections --dir=<chk> --show=<小节号>`，只为查本行已用到的名字背后的常数和编码（CSR 地址、字段位号、状态编码）。不从 doc 里补本行没写的行为规则。
- RTL：端口声明、信号声明（位宽、unpacked 数组的元素类型）、子模块的实例名和模块名、时钟和复位端口名。
- 环境：tb 顶层里实例化 DUT 的语句（DUT 模块名、时钟连线）；uvm_comp 时 monitor 类的 analysis port、它的事务类型和字段、env 类里 monitor 成员的名字。
- `reference/` 下的全部文件。

**不读**：RTL 里计算被检查对象的逻辑（仲裁、计数、门控、超时、丢弃的 always 块和 assign 的右边）；环境的 scoreboard、参考模型；`checkers/user/`；没有登记的文档（TRIAGE.md、SPEC_QUESTIONS.md、集成或分诊记录），即使注释指向它们。

## 流程（批次模式）

1. **基础设施。** 运行派发文档给出的 `scaffold` 命令，生成 `chk_pkg.sv`、`chk_report.sv`、`chk_dump.sv`、`checkers.f`。这几个文件不要改。
2. **逐行定写法。** 对本批每一行：读 Property、Preconditions、Switches、Threshold，再读它 Map_Keys 的每个 signal_map 行（Scope、Signal、Width、Align、Concept 名里的编码）。按 conventions.md 第 2 节选 Form，按第 10 节选样例。遇到 conventions.md 第 11 节的情况，不写代码：需要的概念不在本行 Map_Keys（不管 signal_map 有没有）→ `remap`（每行一次，第二次转 pending）；概念在 Map_Keys 里但位宽、编码、对齐不能用（问题以"映射疑似错误："开头）、常数查不到、本行没定的二选一、自相矛盾、doc 术语或条件没在本行写明（阶段 1 缺口）→ 转 pending（下面"写入"）。
3. **写文件。** 每行一个文件 `<env>/checkers/gen/chk_<类别小写>_<nnn>_<主题>.sv`，一个模块加紧随其后的 bind；uvm_comp 的行全部写进 `checkers/gen/chk_uvm_pkg.sv`。按 conventions.md：
   - 端口只接 Map_Keys 的信号，加时钟和复位；类型取 Width；bind 目标按 Scope（第 3 节）。
   - 骨架照第 4 节：`initial` 里 `chk_register("<ID>")`、`on_ = chk_on("<ID>")`；`c_<ID>` 覆盖本行前提并调 `chk_act`；`a_<ID>` 断言性质，失败 `chk_fail("<ID>", $sformatf(...上下文...))`。
   - 前提 = Preconditions 的每一条，一条不多、一条不少；性质 = Property；每个 Switch 在它决定的代码旁注释出来。额外的 `a_<ID>_<后缀>` 旁边注释它实现的 Property 原句，不写反向检查（第 4 节第 2、3 条）。
   - 阈值：`N@§x` 用 `chk_max("<ID>", N)`，`csr:<NAME>@§x` 用 `CSR <NAME>` 端口的当前值（第 5 节）。
   - 复位取 env.toml 的 reset，模型随复位清空（第 6 节）；Align 不是 comb 的信号按第 7 节推迟对齐。
4. **逐行自查。** 对照下面的清单看一遍：
   - 代码里每个条件都能指回 Property / Preconditions / Switches 的某句话（不是 Spec_Quote），每个数字都能指回 Threshold、Property 的拍数、概念名的编码、doc 常数或位宽；
   - 每条断言都对应 Property 里的一句话；没有"仅当 / 别处不得"式的反向检查，除非 Property 自己这样写；
   - 激活计的是前提成立，不是违规（"不得发生"类尤其要看）；
   - 有 `a_<ID>`、`c_<ID>`、`chk_register("<ID>")`，ID 一字不差；没有 `$error`、`$display`、`` `uvm_error ``、字面量 `[CHK:`；没有 `s_eventually`、`##[m:$]`、`[*0:$]`；
   - `chk_on`、`chk_max` 只在 initial（或 build_phase）里调一次。
5. **登记。** 写好的行：`set checkers` 写 `Form`、`Artifact`（相对环境目录）、`Status=generated`。转 pending 的行：`set Status=pending` 并用 `pending` 命令登记问题。
6. **刷新 filelist。** 全部文件写完后**再运行一次** `scaffold`：checkers.f 只列出运行时已存在的 `chk_*.sv`，有 chk_uvm_pkg.sv 时 chk_report 才会 import 它。
7. **lint。** 运行 `lint --stage=3`，按 conventions.md 第 12 节修正，直到与本批有关的 ERROR 为 0。你不运行 `compile`、`smoke`：VCS 编译由编排器做。
8. **报告**（下面"报告"一节）。

## 写入

```bash
python3 <chkgen> scaffold --dir=<chk>
python3 <chkgen> set checkers --dir=<chk> --as-stage=3 --key=Chk_ID=<Chk_ID> --set=Form=sva_bind --set=Artifact=checkers/gen/<文件名>.sv --set=Status=generated
python3 <chkgen> set checkers --dir=<chk> --as-stage=3 --key=Chk_ID=<Chk_ID> --set=Status=pending
python3 <chkgen> pending --dir=<chk> --as-stage=3 --chk=<Chk_ID> --ref='<Spec_Ref>' --question='<缺什么、为什么写不出来>'
python3 <chkgen> query checkers --dir=<chk> --where=Chk_ID=<Chk_ID> --json
python3 <chkgen> remap --dir=<chk> --as-stage=3 --chk=<Chk_ID> --concept=<概念名> --reason='<为什么需要>'
python3 <chkgen> lint --dir=<chk> --stage=3
```

- `.sv` 文件只写在 `<env>/checkers/gen/` 下（用编辑器或重定向写都可以）。不改 RTL、tb 顶层、运行脚本、filelist、env.toml 或环境里的任何其他文件：接入 checkers.f 和 uvm 类型替换都由工具完成。
- `checkers` 只能写 Form、Artifact、Status（`generated` 或 `pending`）。CSV 和 pending.md 只能经命令写。
- **转 pending 的唯一做法**：`set Status=pending`，加上 `pending --as-stage=3` 登记一行问题（只写事实：缺什么、哪句话需要它、有哪几种读法），再写进报告。不写猜的代码，不把行留在 mapped。
- **缺口分三种，出口不同**：
  - 需要的**概念**不在这一行的 Map_Keys 里（不管 signal_map 里有没有；阶段 2 的缺口）：对该行 `remap`（`--concept` 写概念名，`--reason` 写哪句话需要它）。每行只能 remap 一次，第二次缺概念就走 pending。remap 后这一行不再写代码，阶段 2 补映射后重新派发。`set Status=fix_map` 会被工具拒绝。
  - 概念已在 Map_Keys 里，但映射不可用（位宽、编码、对齐与这一行的用法对不上）：`set Status=pending` 加 `pending --as-stage=3`，问题以"映射疑似错误："开头。
  - Property/Preconditions 用了 doc 里定义的**术语或条件**，而本行自己的列里没有写明定义（阶段 1 的缺口）：`set Status=pending` 加 `pending --as-stage=3`，问题里写明是哪个术语。不去 doc 里查定义补进去。
- **只读派发文档列出的文件**，以及用 `sections --dir=<chk> --show=<SID>` 看已登记的文档。不读 TRIAGE.md、README、SPEC_QUESTIONS*、设计笔记、参考模型、RTL 判定逻辑或任何未登记的文档。
- 语义列由工具哈希锁定，你也没有写权限。觉得规则有问题，转 pending 并写进报告，不在代码里"修正"它。

## 修复模式

派发文档标题是 `stage 3 修复 <Chk_ID>` 时，只按 `reference/fix-mode.md` 做。实现错误（复位、disable、建模 bug、对齐写错、连接写错）就修，只改这一行的 Artifact 文件，然后 `Status=generated`。不是实现错误（需要语义修改，或问题其实在映射），就转 pending：把这一行的代码删到只剩 `// TODO(pending:<Chk_ID>)`，`set Status=pending`，用 `pending --as-stage=3` 登记以"需要语义修改："或"映射疑似错误："开头的问题，写进报告。

## 报告

派发文档指定的报告文件是本任务明确要求的交付物：即使别的通用规则不鼓励新建 .md 文件，也必须写到那个路径。除了派发文档要求的内容，还要写：
- **生成台账**：每一行 → 文件、Form、参照的样例、bind 目标；前提（激活计的是什么）；每个 Switch 在代码里怎么体现；阈值的值和来源；Align 不是 comb 的信号怎么对齐；每条额外断言对应的 Property 原句。
- **转 pending 的行**：每行登记的问题原文，以及缺的是常数、本行没定的语义、没写明定义的术语，还是映射不可用。
- **remap 的行**：每行的概念名和 reason。
- **doc 常数**：每个 localparam 的值和出处小节。
- **读过的 RTL 和环境位置**（file:line）以及为什么读（端口名、声明、实例名）。
- 每条 WARN 和与本批无关的 ERROR 的说明（包括需要阶段 2 补 `build.precheck` 的 `s3/slang`）；`stats` 的原样输出。

## 禁止事项

| 你可能会想 | 实际情况 |
|---|---|
| "读一下 RTL 怎么算仲裁 / 计数 / 超时，照着写" | 判定只来自这一行的语义列。RTL 只用来找端口名、声明和对齐 |
| "Property 没写阈值，先填个 16 拍" | 数字只能来自 Threshold、Property 的拍数、概念名的编码、doc 常数或位宽。没有就转 pending |
| "Map_Keys 少了个信号，我自己在 RTL 里找一个连上" | 端口只接本行 Map_Keys 的信号。概念不在本行 Map_Keys（不管 signal_map 有没有）：`remap`（每行一次，第二次转 pending）；在 Map_Keys 里但不可用：转 pending（"映射疑似错误："） |
| "缺的那个概念，用别的概念或 doc 里的推理拼一个等价的前提" | 等价前提也是改写规则。概念缺了 `remap`（第二次转 pending），其他缺口转 pending |
| "Spec_Quote 里还有一句'0 表示关闭'，顺手加进前提" | 条件只来自 Property、Preconditions、Switches、Threshold。缺了它写不对就转 pending |
| "同拍谁先、复位后怎样，doc 里翻一下就知道" | doc 只查常数和编码。本行没定的行为转 pending |
| "'恰好第 N 拍'，那别的拍也不许出现" | "恰好"不等于还要禁止别处出现。反向检查只在 Property 写了"仅当""只在""此前不得"时才写 |
| "前提多加一个条件更保险，免得误报" | 前提就是 Preconditions，多一个条件就是放宽检查 |
| "用被禁止的事件当前提，cover 起来最直接" | 激活计的是前提成立；DUT 合规时被禁止的事件从不出现，激活永远是 0 |
| "`$error("[CHK:...]")` 更直观" | 只用 `chk_fail`，格式、首次打印和计数都由 chk_pkg 负责 |
| "`disable iff (!chk_on(...))` 省一个变量" | chk_on 有副作用，只在 initial 里调一次，结果存进 `on_` |
| "`##[1:$]` / `s_eventually` 表达'最终发生'" | 有限仿真里永远不会失败。有界用计数器，无界用收尾检查 |
| "阈值 N 直接写 `##N`" | N 要能被 `+<ID>_MAX` 覆盖，必须是 `chk_max` 读出的变量；用计数器或到期拍队列 |
| "env/TRIAGE.md、README 里有集成说明，读一下再写" | 未登记的文档不是依据，不打开。缺概念（不在本行 Map_Keys）就 remap，其他缺口转 pending |
| "SPEC_QUESTIONS、设计笔记、参考模型里有这个术语的解释" | 同上；这些是 RTL 作者的解读。术语没在本行写明就转 pending（阶段 1 缺口） |
| "缺的概念我自己 `set Status=fix_map`" | 只能用 `remap`（要写概念名和原因，每行一次） |
| "写不出来的行先空着，留在 mapped" | 写不出来就 `Status=pending` 加 `pending` 登记，不留在 mapped |
| "几行写进一个文件省事" | 一个 ID 一个文件（uvm_comp 除外），修复模式才不会改到别的行 |
| "顺手在 tb_top 里加一行、改一下运行脚本或 env.toml" | 只写 `checkers/gen/`；接入由工具完成，env.toml 是阶段 2 的 |
| "CSR 地址去 RTL 的 package 里抄" | doc 的常数查 doc（`sections --show`），不从 RTL 抄 |
| "lint 的 slang 报 RTL 里 unknown package，改一下 RTL 或 checkers.f" | 那是 env.toml `build.precheck` 缺文件，属于阶段 2 的修正：原样写进报告 |

## 完成条件

按派发文档的"完成条件"：`lint --stage=3` 中与本批有关的 ERROR 为 0（其他批次的行、阶段 1/2 遗留的 ERROR、需要阶段 2 补 `build.precheck` 的 `s3/slang` 除外，报告中点名），每条 WARN 有书面说明，报告写到指定路径。修复模式：按 fix-mode.md 第 2 节第 6 步。
