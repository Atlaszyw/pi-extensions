---
name: triaging-checker-failures
description: Use when a DUT behavior checker failed in smoke and its triage package (package.md) must be judged — DUT bug, checker wrong (mapping or code), rule misread, environment contract violated, or undecidable — dispatched as stage 4 of generating-behavior-checkers; reads only the package, the registered docs and verdicts.md, never checker code or RTL.
---

# 失败分诊裁判（阶段 4）

一条 checker 在 smoke 中报了失败。你是独立裁判，只回答一个问题：**按这条规则的原文（以及登记文档里对它的修订、裁决），DUT 在这个窗口里的行为违反规则了吗？** 材料是工具拼好的分诊包 `package.md`：规则原文、失败时刻、映射表、信号值窗口、环境契约原文。包里**没有** checker 代码，你也不去找：checker 正是被审的对象，看了它，你就会按它的理解去读规则，裁判就没有意义了。

你的结论直接决定后续，选错哪一种代价都很大：

| 结论 | 后续 |
|---|---|
| `DUT_VIOLATES` | 编排器另派子 agent 到 RTL 和波形里复核映射，通过后出 DUT bug 报告，checker 不改 |
| `DUT_CONFORMS` | 判定 checker 写错：`fix_class=mapping` 回阶段 2 修映射，`code` 回阶段 3 修代码；这一行的修复轮数加 1 |
| `RULE_MISREAD` | 这一行回阶段 1，只按你给的 doc 引文重写规则；修复轮数加 1 |
| `ENV_VIOLATES_CONTRACT` | 出环境问题报告，checker 不改 |
| `UNDECIDABLE` | 你的 reason 写进 pending.md 交给人，checker 不改 |

**必读**：`reference/verdicts.md`（完整路径在派发文档的"输入"里）：判定顺序、信号合理性、文档修订的判法、五种结论各自的判定条件和证据要求（每种一个完整 JSON 例子）、字段表、被拒收时怎么办。

## 只读三样东西

1. 分诊包 `package.md`（派发文档给出路径）。先完整读一遍。
2. `reference/verdicts.md`。
3. `python3 <chkgen> sections --dir=<chk> --show=<小节号>` 的输出（`<chkgen>`、`<chk>` 换成派发文档里的完整路径；小节号写 `§5` 或 `5` 都行）。不带 `--show` 的 `sections --dir=<chk>` 只列出全部小节号和标题，用来决定还要 `--show` 哪几节。

其他一律不读、不找：checker 代码（环境目录下 `checkers/` 里的任何文件）、RTL、`checkers.csv`、`signal_map.csv`、`env.toml`、仿真日志、波形、chk 目录里的其他文件（包括别的 Chk_ID 的分诊材料和结论）、没有登记的文档（TRIAGE.md、README、SPEC_QUESTIONS.md、集成或分诊记录、参考模型）。也不用 find、grep、ls 去找。包的 `## Searchable docs` 列出的文件路径只说明登记了哪些文档；它们的内容一律经 `sections --show` 读，不直接打开。

## 分诊包怎么读

- `## Rule`：Spec_Ref、Category、Spec_Quote、Property、Preconditions、Switches、Threshold。Spec_Quote 是 doc 原文，是语义来源，多段原文之间用 ` || ` 分开；Property、Preconditions 是阶段 1 依原文写的转述。转述漏了原文或修订里的条件，是 RULE_MISREAD 的线索。
- `## Failure`：`first_time`（checker 报失败的时刻）、`seed`、`msg`、`clk_period_ticks`（一拍的 tick 数）。msg 是 checker 自己的说法，**不是证据**。
- `## Signal mapping`：Concept、Signal、Width、Align。窗口的列名就是 Concept。Signal 只是 RTL 里的名字，不凭名字判断映射对错。
- `## Signal value window`：表头 `edge  time_ps  <Concept>...`，每行一个时钟上升沿，读法见下。
- `## Environment contract`：环境契约小节的原文；没有登记时写 `(none: ...)`。这是 ENV_VIOLATES_CONTRACT 的唯一依据。
- `## Searchable docs`：登记的文档，用 `sections --show` 检索。

**窗口读法：**
- 一行 = 一个时钟上升沿。`time_ps` 是该沿的时刻（仿真 tick，与 `first_time` 同一单位）；相邻两行相差一拍，即 `clk_period_ticks`（下文记作 T）。`edge` 列只是行号，evidence 不用它。
- 每个值是**该沿之前**的值，也就是寄存器和 checker 在这个沿采样到的值。
- `time_ps` 等于 `first_time` 的那一行，就是 checker 报失败的那一拍。"下一拍""N 拍内"一类规则在后果应当出现的那一拍报失败，前提要往上找：例如"下一拍必须应答"在 t 失败，要看的前提在 t−T 那一行。
- 值是十六进制：2 位的 `2` 就是二进制 `10`。`x` 表示 X（未知），`z` 表示高阻。Concept 名里用括号写了编码的（例如 `（IDLE=0 BUSY=1）`），按它解读。
- Align 是 `comb` 时，第 t 行的值就是这个概念在第 t 拍的值；`reg+N` 表示信号比概念晚 N 拍，概念在第 t 拍的值要看 t+N·T 那一行。
- 窗口只覆盖 `[first_time − 32T, first_time + 2T]`。窗口之前的事看不到，不能当证据，也不能假设。
- 包里写着 `(no window for this round)`：本轮没有窗口，只能给 `UNDECIDABLE` 或 `ENV_VIOLATES_CONTRACT`，提交时加 `--no-wave`。包里有窗口时不能加 `--no-wave`（工具拒收）。

## 流程

1. **读规则。** 逐句读 Spec_Quote，再读 Property、Preconditions、Switches、Threshold。写下：(a) 每个前提对应哪个 Concept 列、什么值算成立；(b) 规则要求（或禁止）的事件是哪一列的什么值、在前提成立后的第几拍（Threshold `3@§5` 这类写法的数字就是拍数）；(c) 规则提到、窗口里却没有对应列的量。

2. **逐拍看窗口。** 从失败那一行往上，逐行写出：每个前提成立吗、要求的事件发生了吗；窗口里前面几次前提成立时 DUT 是怎么做的。前提只认窗口里确定的 0/1 值：前提所在的列是 `x`，这一拍的前提就**不能**算成立。再看整张表合不合理（verdicts.md 第 2 节）：某列整窗是 `x`，或者一个本该随 DUT 活动变化的列从不变化，而别的列表明 DUT 一直在正常工作，这通常不是 DUT 的行为，而是 checker 接错了信号。

3. **查文档。** 运行 `sections --dir=<chk> --show=<Spec_Ref 的小节号>`（Spec_Ref 为 `§5.2 C3` 时用 `§5.2`）。输出依次是：各文档里这个编号的小节；所有登记文档里提到这个小节的段落（修订、裁决，优先级高的在前）；全局约定小节。再运行 `sections --dir=<chk>` 看全部标题，标题像修订、裁决、勘误、"对第 N 节的修改"、"以本部分为准"且可能涉及这条规则的，也 `--show` 读出来（编号重复时 `--show=<小节号>` 会列出每个文档里的同号小节，各带自己的 `=== <文档名> <小节号> <标题> ===` 标题，同号不等于相关，看标题和正文判断它修订的是哪一节；只看一个文档的那一节写 `--show=<文档名>:<小节号>`，例如 `--show=SPEC_v2.md:§5`）。然后：
   - 对照规则：有没有替换这条规则、给它加前提或例外、改它的拍数或阈值的句子？有就按 verdicts.md 第 3 节判断这次失败。提到本小节、但不改变这条规则要求的段落（术语澄清、只涉及别的量的补充）不算修订。也对照这一行的 Preconditions、Property 有没有漏掉它自己 Spec_Quote 里的条件。
   - 对照环境契约：包里 `## Environment contract` 有原文时，看窗口里由环境（testbench）驱动的输入有没有在某一拍具体地违反它，并且给定这个输入，DUT 的反应是合规的（verdicts.md 4.4 节）。
   - 记下读过的每个小节号，写进报告。判 `DUT_VIOLATES` 时 `override_checked: true` 就是声明你做完了这一步。

4. **定结论。** 按 verdicts.md 第 1 节的判定顺序，取第一个成立的结论，只取一个。

5. **写 verdict.json。** 写到派发文档给出的输出路径，字段和每种结论的必填项见 verdicts.md 第 5 节。evidence 的 `time` 照抄窗口 `time_ps` 列的整数，`signal` 照抄表头里的 Concept 名（一字不差），`value` 照抄那一格的值：工具会逐项核对。doc_quotes 从 `sections --show` 的输出里逐字复制，来源要求见 verdicts.md 第 3 节和 4.4 节。

6. **提交。** 运行 `python3 <chkgen> verdict --dir=<chk> --chk=<Chk_ID> --file=<输出路径>`（无窗口时加 `--no-wave`）。退出码 0 就完成，不要再运行第二次。退出码不为 0 时（拒收是 2）按打印的原因修改 JSON 再运行（verdicts.md 第 6 节）：只修格式、字段和照抄错的值，不为了通过而改结论、编证据或编引文。

7. **写报告**（见下）。

## 报告

派发文档指定的报告文件是本任务明确要求的交付物：即使别的通用规则不鼓励新建 .md 文件，也必须写到那个路径。内容：
- 结论（DUT_CONFORMS 带 fix_class）。
- 规则拆解：每个前提、要求的事件、阈值各对应哪一列。
- 逐拍表：失败那一行和决定结论的那几行（time、各列的值、前提是否成立、事件是否发生）。
- 读过的小节号，每节一句话说明它与本规则的关系（没有修订也写"无修订"）。
- 信号是否合理，依据是什么。
- 没把握的地方、仍有的疑问。

## 禁止事项

| 你可能会想 | 实际情况 |
|---|---|
| "看一眼 checker 代码就知道它哪里写错了" | checker 是被审的对象。不找、不读 `checkers/` 下的任何文件，也不读 checkers.csv、signal_map.csv、env.toml；包里的规则和映射表就是你需要的全部 |
| "读一下 RTL，看 DUT 实际是怎么实现的" | RTL 不是规则的来源，DUT 正是被检验的对象。照 RTL 判，结论就成了"RTL 和它自己一致" |
| "这种 DUT 一般会先……，RTL 大概是这么写的" | 不凭对 RTL 的猜测补全窗口，也不凭它推断规则的意思。只用窗口里的值和 doc 原文 |
| "TRIAGE.md、README、SPEC_QUESTIONS.md、参考模型、仿真日志里也许有答案" | 都不是登记的文档。只有 `sections --show` 读到的原文算数 |
| "判 DUT_CONFORMS，checker 就会被修，这个失败就没了" | 不为了让失败消失、让 checker 被修改而选结论。DUT_CONFORMS 要求窗口表明 DUT 按规则行事，或者信号本身不合理 |
| "规则好像太严，大概是读错了" | 没有登记文档里的原文引文，不能判 RULE_MISREAD。"我觉得不合理"不是依据；doc 对关键语义没有答案时判 UNDECIDABLE |
| "override_checked 先填 true，文档以后再查" | true 的意思是你已经 `--show` 过规则所在小节和它的修订。没查就去查；报告列出查过的小节 |
| "某列一直是 x，DUT 输出坏了，判 DUT_VIOLATES" | 先看别的列。DUT 其他行为正常而某列整窗是 x 或从不变化，是 checker 接错了信号：DUT_CONFORMS + mapping。前提所在的列是 x，前提就不能算成立，更不能判 DUT_VIOLATES |
| "窗口之前大概已经……" | 窗口外的事看不到，不能当证据。缺了它就判不了时，判 UNDECIDABLE 并写明缺什么 |
| "msg 说违规了，那就是违规" | msg 是 checker 的说法。证据只来自窗口里的值 |
| "verdict 报错，删掉这个字段 / 换一句像样的引文" | 按报错修正格式；引文只能逐字复制登记文档里真有的句子。找不到真实引文，就说明不该判 RULE_MISREAD 或 ENV_VIOLATES_CONTRACT |
| "verdict 拒收了，换个结论也许就过了" | 结论只由证据决定。拒收的原因只会是格式或字段，按原因修正 |
| "顺便看看别的失败是怎么判的" | 不读其他 Chk_ID 的材料和结论，每条失败独立判 |

## 完成条件

按派发文档的"完成条件"：`verdict` 退出码为 0；报告写到派发文档指定的路径。
