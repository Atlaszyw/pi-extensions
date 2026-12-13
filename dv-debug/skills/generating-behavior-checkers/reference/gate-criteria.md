# Gate 判据

`lint --stage=N` 跑 1 到 N 阶段注册的全部检查，每条输出写成 `ERROR [代码] 位置: 说明` 或 `WARN  [代码] 位置: 说明`。ERROR 必须清零（其他批次还没做完造成的预期 ERROR 除外，见 dispatch-protocol.md 第 3 节）；每条 WARN 要在报告中逐条书面说明。"谁来修"一列告诉你这条 ERROR 挡住流程时该派发什么，或者该停下交给人：你自己从不改表来修。

**禁止的修法（对所有代码都适用）**：为消除 ERROR 或 WARN 而删掉、合并、放宽规则；把行改成 pending、interface、none 来躲检查；改 doc 让引文对上；`rehash`、`init --force`、手改 CSV；关掉检查、调大阈值、加例外让失败消失。只有理由本身成立（doc 原文确实如此、RTL 证据确实如此）时，这类改动才是正确的设计。

## 任何阶段

| 代码 | 级别 | 含义 | 谁来修 | 正确修法 | 禁止的修法 |
|---|---|---|---|---|---|
| `ext/external-write` | ERROR | 某张表缺失，或者被 chkgen.py 以外的方式改过 | 人（status 给出 blocked） | 停下；人检查改动，确认可接受后由人运行 `rehash` | 编排器或子 agent 自己 rehash |
| `schema/header` | ERROR | CSV 表头被改过 | 人（blocked） | 停下 | 手改表头 |
| `schema/dup-key` | ERROR | 主键重复 | 人（blocked） | 停下 | 随手删掉一行 |
| `schema/invalid` | ERROR | 行不合表定义：Chk_ID 与 Category 不一致、枚举值非法、必填列为空 | 写这一行的阶段 1 派发重派；重抽模式下的类别错误由阶段 1 转 pending 交给人 | 阶段 1 按新类别取新编号，delete 再 add；status 给出 blocked 时停下 | 只改 Category 不改 Chk_ID；重抽模式下 delete 再 add |

## 阶段 1

| 代码 | 级别 | 含义 | 谁来修 | 正确修法 | 禁止的修法 |
|---|---|---|---|---|---|
| `s1/quote-not-found` | ERROR | Spec_Quote 的某一段不是登记文档的原文（或短于 6 个字） | 阶段 1（批次或重抽） | 回到原文逐字复制 | 删行；改成 interface；换成自编的句子；改 doc |
| `s1/bad-category` | ERROR | 类别不在 20 类中，也不是 `NEW:<名称>` | 阶段 1 | 改成正确的缩写 | — |
| `s1/spec-ref` | ERROR | Spec_Ref 不是"§号 + 可选文字" | 阶段 1 | 改成 `§7 调度选择` 这样的写法 | — |
| `s1/pending-missing` | ERROR | 行有 `?` 或 Status=pending，pending.md 里却没有它 | 设 pending 的那个阶段（1、2 或 3）重派 | 用 `pending` 子命令登记问题 | 把 `?` 换成猜的值；直接编辑 pending.md |
| `s1/threshold-form` | ERROR | Threshold 不是 `<n>@§<号>`、`csr:<NAME>@§<号>` 或 `?` | 阶段 1 | 改写成合法形式 | — |
| `s1/rtl-name` | ERROR | Property 或 Preconditions 里有 RTL 风格的名字 | 阶段 1 | 换成 doc 的措辞 | 删行 |
| `s1/status-empty` | ERROR | Status 为空 | 阶段 1 | set 成 draft（有疑问则 pending 并登记） | — |
| `s1/rule-id-uncovered` | ERROR | 某个规则编号没有出现在任何行，也不在 interface 的 Note 里 | 包含该编号所在小节的阶段 1 批次（`lint --upto-batch=<b>` 不报编号还出现在后面批次里的） | 为它写行；确实是接口规则时写进 interface 的 Note | 把行为规则写进 interface 的 Note |
| `s1/section-uncovered` | ERROR | 某个叶小节既没有以它开头的 Spec_Ref，也没有 sections 行 | 包含该小节的阶段 1 批次（`lint --upto-batch=<b>` 只报第 1 到第 b 批的小节） | 写行，或写 sections 行（none、interface、rows 加 Note） | 有行为规则的小节写成 none；有一句规则没被任何行引用就写 rows |
| `s1/section-note` | ERROR | none 或 interface 的 sections 行没有 Note | 阶段 1 | 补 Note | — |
| `s1/new-category` | WARN | 用了 `NEW:` 类别 | 你审报告时确认 | 报告要写明 20 类为什么都不适用；没写就重派 | — |
| `s1/threshold-empty` | WARN | LAT、DISP、LIVE 行没有阈值 | 阶段 1 | 补 doc 的数值、`csr:` 形式，或 `?` 加 pending；确实不需要界的在报告里说明 | 编一个数 |

## 阶段 2

| 代码 | 级别 | 含义 | 谁来修 | 正确修法 | 禁止的修法 |
|---|---|---|---|---|---|
| `s2/unmapped` | ERROR | 非 pending 的行 Map_Keys 或 Observability 为空 | 阶段 2 批次（其他批次还没映射的行是预期的） | 映射；找不到就 pending 并登记 | — |
| `s2/unknown-key` | ERROR | Map_Keys 里的概念不在 signal_map | 阶段 2 | 名字一字不差，或补上这个概念 | 删掉概念，让行少看一个信号 |
| `s2/ambiguous-used` | ERROR | 非 pending 的行用了 ambiguous 的概念 | 阶段 2 | 该行 pending 并登记 | 没有新的 RTL 证据就把 Confidence 改成 certain |
| `s2/signal-form` | ERROR | Signal 不是信号名或数字位切片 | 阶段 2 | 拆成多个概念 | 写表达式 |
| `s2/bad-evidence` | ERROR | Evidence 不是 file:line，或文件、行号不存在 | 阶段 2 | 改成 RTL 目录下的相对路径和真实行号 | 随便填一行 |
| `s2/env-invalid` | ERROR | env.toml 缺失、语法错或字段不合规 | 阶段 2（batches 给出 `[[]]` 时就是只写 env.toml 的派发） | 按 env-toml.md 写 | 编排器自己写 env.toml |
| `s2/env-unprobed` | ERROR | 环境还没有探测 | 编排器：next=probe 时运行 `compile --baseline` | 运行探测 | 派子 agent 去跑 compile |
| `s2/inferred-internal` | WARN | internal 行用了 inferred 的概念 | 阶段 2 | 报告里逐个写凭哪条驱动语句认定 | 改成 certain 消 WARN |
| `s2/no-signal` | ERROR | `dut_path.Scope.Signal` 不在 slang 按 build.compile 编出的设计里 | 阶段 2 | 按消息给出的同名信号所在 Scope 改，或换成真实信号名 | 改 env.toml 或删概念让 lint 不查 |
| `s2/width` | ERROR | Width 与 RTL 声明不符（位切片按切片宽，数组按 `元素位宽x个数`） | 阶段 2 | 照消息里的位宽改 | 改 Signal 去凑 Width |
| `s2/evidence-unrelated` | WARN | Evidence 那一行既不声明、驱动、读取，也不连接这个信号 | 阶段 2 | 换成该信号的驱动、读出或声明行；摊平行等例外在报告中说明 | 随便换一行消 WARN |
| `s2/slang-skipped` | WARN | Signal、Width、Evidence 没能对照设计检查（没有 slang、env.toml 未写好、build.compile 编不出 dut_path、RTL 文件有 slang 错误、编译命令有 slang 不能套用的选项、信号在没有源码的模块里） | 阶段 2；你审报告 | 报告写明原因；能补的补上后重跑 lint | 当作检查通过 |

## 阶段 3

| 代码 | 级别 | 含义 | 谁来修 | 正确修法 | 禁止的修法 |
|---|---|---|---|---|---|
| `s3/no-artifact` | ERROR | 非 pending 行的 Artifact 为空或文件不存在 | 阶段 3 批次（还在 mapped 的其他行、remap 成 fix_map 的行是预期的） | 写 checker 并登记 Artifact；写不出来就转 pending 或 remap | 留在 mapped；登记一个空文件 |
| `s3/label-missing` | ERROR | Artifact 里缺 `a_<ID>`、`c_<ID>` 或 `chk_register("<ID>")` | 阶段 3 | 补上 | — |
| `s3/pending-active` | ERROR | pending 行的文件里还有有效断言 | 阶段 3 | 只留 `TODO(pending:<ID>)` 注释 | — |
| `s3/forbidden-sva` | ERROR | 用了 `s_eventually` 或 `##[m:$]` 一类的无界写法 | 阶段 3 | 改成计数器或收尾检查 | — |
| `s3/raw-report` | ERROR | checker 文件里有字面量 `[CHK:` 或 `[CHK_STAT:` | 阶段 3 | 只用 chk_fail 上报 | — |
| `s3/out-of-scope-edit` | ERROR | 上次 compile 之后派发过阶段 3 修复，而 checkers/gen 里有文件被改了，它既不属于这些修复的行，也不是 scaffold 自己的文件 | 修复派发越界：阶段 3 修复重派；修复之后、批次之前忘了 compile：见下一列 | 修复越界：撤回那些改动。修复之后要跑批次：先 compile（SKILL.md 3.3 第 2 步）再派批次 | ERROR 已经出现后再跑 compile 把修复范围清掉，掩盖越界修改 |
| `s3/no-filelist` | ERROR | 没有 checkers.f | 阶段 3 | 运行 scaffold | — |
| `s3/slang` | ERROR | slang 预检编译失败 | 报错指向 checkers/gen 的文件：阶段 3 重派；指向 RTL 或环境文件（要补 env.toml 的 build.precheck）：人 | 按报错改 checker 文件 | 改 RTL、改 checkers.f；编排器改 env.toml |
| `s3/slang-missing` | WARN | 本机没有 slang，预检被跳过 | 阶段 3 在报告中说明 | compile 是真正的 gate | — |
| `s3/slang-skip-uvm-pkg` | WARN | chk_uvm_pkg.sv 和 chk_report.sv 不做 slang 预检 | 阶段 3 在报告中说明 | compile 是真正的 gate | — |

## 阶段 4（smoke 和分诊）

| 代码 | 级别 | 含义 | 谁来修 | 正确修法 | 禁止的修法 |
|---|---|---|---|---|---|
| `s4/untriaged` | ERROR | failing 的行还没有结论 | 编排器：next=triage 时分诊 | 按 SKILL.md 3.6 | 不分诊就出报告 |
| `s4/open-fix` | ERROR | 行处于 fix_map、fix_code、reextract 或 mapping_review | 编排器：status 会给出对应的阶段 | 按 fix 列表或 review 列表派发 | — |
| `s4/not-compiled` | ERROR | generated 的行还没编译 | 编排器：compile | 运行 compile | — |
| `s4/stale-round` | ERROR | 最近一轮 smoke 之后，阶段 1 到 3 又写过表 | 编排器：next=smoke 时再跑一轮 | 再跑 smoke | — |
| `s4/sem-unjustified` | ERROR | 某行的语义列在一轮 smoke 之后被改过，而那一轮它没有 RULE_MISREAD 或 UNDECIDABLE 结论 | 人（blocked） | 停下：这是拟合 DUT 的警报，语义只能经阶段 1 重抽或 pending 修改 | rehash；init --force；把列改回去了事 |
| `s4/no-stat` | ERROR | 编译过的行不在最近一轮的 activation.json 里（没有打印 `[CHK_STAT:]`） | compile 之后、smoke 之前是预期的（next=smoke）；smoke 之后仍有：人（blocked，没有对应的派发形式） | 停下，escalation.md 的原因照下面的模板写 | — |
| `s4/unknown-id` | ERROR | 日志里出现了表中没有的 Chk_ID（checker 文件写错了 ID） | 人（blocked） | 停下，escalation.md 的原因照下面的模板写 | — |
| `s4/not-activated` | WARN | 前提在 smoke 的 seed 里一次都没触发 | 不修 | 最后单独列出，不算通过 | 放宽前提让它激活 |
| `s4/stuck` | WARN | 修复轮数用完 | 人 | 记一条 `[human]` | 删行重建以重置轮数 |
| `s4/pending` | WARN | 有 pending 行 | DE | pending.md 交给人 | 猜答案 |
| `s4/focus-missing` | WARN | ORD、DISP、ARB 中某一类没有非 pending 的行 | 人 | 在最后的回复里点名 | 为凑类别造行 |

这两条停下时，escalation.md 第一行的原因照下面写（`<…>` 换成 lint 输出里的 ID 和路径）：

```
停下：s4/no-stat。<Chk_ID 列表> 编译进了仿真，但最近一轮 smoke 的日志里没有它们的 [CHK_STAT:] 行（checker 没有调用 chk_register，或仿真没有跑到结束）。需要人检查这些行的 Artifact 文件和 <CHK>/runs/round<n>/ 下的日志；没有能修它的派发形式。
停下：s4/unknown-id。smoke 日志里出现了表中没有的 ID：<ID 列表>（见 <CHK>/runs/round<n>/unknown.json）。某个 checker 文件把 ID 写错了：需要人在 <环境目录>/checkers/gen 下运行 grep -rn '<ID>' 找到它并改正，再从 compile 继续。
```

## lint 以外的判据

| 判据 | 谁来修 | 做法 |
|---|---|---|
| compile 失败，`Error-[` 指向 `checkers/gen/` 下的文件 | 人（这些行已是 generated，没有能修它们的派发形式） | 停下，写明出错的文件和它们属于哪些行 |
| compile 或 probe 失败，原因在环境或 THU | 编排器按 thu-remote-eda 排查后重跑一次；仍失败交给人 | 停下 |
| smoke 缺 seed（退出码 1） | 编排器重跑；连续 3 次仍缺交给人 | 停下，写明缺哪些 seed |
| window 退出码 1 | 编排器重跑一次，仍失败就不用窗口 | 记 `[human]`，分诊照常 |
| verdict 或 review 退出码 2（JSON 被拒） | 子 agent 自己按报错改 JSON 再提交 | 返回后行的状态没变：重派 |
| 报告不合格 | 同一份派发文档重派 | 见 dispatch-protocol.md 第 4 节 |
