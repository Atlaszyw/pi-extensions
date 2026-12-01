# 分诊协议

## 1. 一轮的顺序

```
smoke（第 n 轮）
  → status.review 里的每个 id：映射复核派发
  → triage-batch 给出的 id（最多 5 个）：window → package → 阶段 4 派发
  → status 依次给出各行的去向：重抽（stage1）、修映射（stage2）、修代码（stage3）
  → compile → smoke（第 n+1 轮）
```

- `triage-batch` 按首次失败时间取最早的 5 条。比它们晚、并且与它们共用 Map_Keys 的失败，可能只是连锁反应，留到下一轮：修完前面的，后面的可能就消失了。
- smoke 只更新 `compiled`、`smoke_ok`、`not_activated`、`failing` 的行。`dut_bug`、`env_issue`、`pending`、`stuck` 的行不再被 smoke 改动：它们后面的失败是已知问题。
- smoke 轮数（status 的 `round`，包括缺 seed 后重跑的轮）达到上限（默认 6）就停下。

## 2. 结论到下一步

裁判（阶段 4）的结论由它自己运行 `verdict` 提交，工具校验后设置状态。你按下一次 status 走，不自己改状态。

| 裁判结论 | 工具设置的 Status | Fix_Count | 你的下一步 |
|---|---|---|---|
| `DUT_VIOLATES` | `mapping_review` | 不变 | status 的 review 列表会出现它：映射复核派发（SKILL.md 3.6 第 1 步） |
| `DUT_CONFORMS`，fix_class=mapping | `fix_map`；加 1 后超过 2 记 `stuck` | +1 | fix.stage2：阶段 2 修复，之后行回到 `mapped`（用到同一概念、已有代码的其他行也由工具退回 `mapped`），由阶段 3 重新生成，compile，下一轮 smoke |
| `DUT_CONFORMS`，fix_class=code | `fix_code`；超过 2 记 `stuck` | +1 | fix.stage3：阶段 3 修复，status 给出 compile 时编译，下一轮 smoke |
| `RULE_MISREAD` | `reextract`；超过 2 记 `stuck` | +1 | fix.stage1：阶段 1 重抽（派发文档只带裁判的 doc 引文），行回到 `draft`，再依次经过阶段 2、3 |
| `ENV_VIOLATES_CONTRACT` | `env_issue`，写出 `env_issues/<id>.md` | 不变 | 不派发，checker 不改；report.md 会列出，交给人 |
| `UNDECIDABLE` | `pending`，理由写进 pending.md | 不变 | 不派发，checker 不改；等 DE 回答 |

映射复核的结果由复核子 agent 自己运行 `review` 提交：

| 复核结果 | 工具设置的 Status | Fix_Count | 你的下一步 |
|---|---|---|---|
| pass（每个概念都确认无误） | `dut_bug`，写出 `bugs/<id>.md` | 不变 | 不派发，checker 不改；report.md 会列出，人要确认这是真 bug |
| fail（有概念映射不对） | `fix_map`；超过 2 记 `stuck` | +1 | 阶段 2 修复 |

`stuck` 的行不再派发，report.md 会列出，交给人。

## 3. 防拟合的六条（设计 §4）在编排中怎样落实

1. **语义只来自 spec，只有阶段 1 能写语义。**
   - 只登记规格和 DE 的裁决文档。RTL 作者对规格的解读记录（例如 `SPEC_QUESTIONS.md`）、RTL 或模型作者写的集成、分诊记录（例如 `TRIAGE.md`）、README 一律不登记：它们会把 RTL 的理解带进阶段 1。
   - 分层的 doc（后续版本、裁决）都要登记，裁决用 `ruling`；全文通用的约定小节用 `--global` 登记，每批都会内嵌。
   - 重抽派发只带裁判找到的 doc 原文，不带信号值和失败描述；这是工具写好的，你不补充。
   - 你从不写表。`s4/sem-unjustified` 一出现就停下。
2. **裁判与实现隔离。**
   - 分诊包由工具拼装，不含 checker 代码；你只发那一句话，不附 checker 代码、RTL、日志、别的结论或你的看法。
   - 每条失败派一个新的子 agent，一次一个。
   - 裁判的报告承认读了 checker 代码、RTL、表或日志：结论已经生效、不能重派，停下交给人。
3. **"DUT 违反"必须先过映射复核。**
   - review 列表在每一步 triage 中最先处理。
   - 你不自己记 dut_bug，也不在复核之前把它当作 bug 报告；复核 fail 由工具转成映射修复。
4. **修改分两类。**
   - 实现修复（信号映射、对齐、复位、disable、建模 bug）只经阶段 2、3 的修复派发。
   - 语义修改（放宽条件、加例外、改阈值、关检查）只能经阶段 1 重抽（有 doc 原文）或进 pending。
   - 审阶段 2、3 的报告时，出现"放宽""加例外""调大阈值""关掉检查""换个信号就不报了"这类做法，判不合格重派。
   - 修复派发和重派都不附"让它通过""修好这个失败"之类的话。
5. **修复次数上限。**
   - 同一行最多修 2 轮，工具在 Fix_Count 超过 2 时记 `stuck`。你不绕过：不删行重建，不 `init --force`，不手改 Fix_Count。
   - 你自己的上限：同一份派发文档最多重派 2 次；smoke 最多 6 轮。
6. **激活检查。**
   - `not_activated` 不算通过：最后的回复和 report.md 单独列出。
   - 不为了让它激活而改 checker 的前提（那是语义修改）。

## 4. 什么时候停下交给人

**必须停下**：写 `<CHK>/escalation.md`（SKILL.md 第 5 节），结束。

| 情况 | 说明 |
|---|---|
| status 的 next 是 `blocked` | 表被外部改过、schema 错、`s4/sem-unjustified`、`s4/unknown-id`、smoke 之后的 `s4/no-stat` 等 |
| 同一份派发文档重派 2 次后仍不通过 | |
| 阶段 3 的同一行累计 2 次回来仍是 `mapped`（unwritten） | 它会一直留在批次里 |
| next 指向某个阶段，却没有可派发的内容；或连续 3 次 status 完全不变 | 防空转 |
| smoke 连续 3 次缺 seed；smoke 轮数达到上限 | |
| probe 或 compile 因环境、THU 失败，按 thu-remote-eda 排查并重跑后仍失败 | |
| compile 的错误指向 checkers/gen 下的文件 | 这些行已是 generated，没有能修它们的派发形式 |
| 阶段 3 报告说 `s3/slang` 需要阶段 2 补 build.precheck | 没有修 env.toml 的派发形式 |
| window 退出码 2 | 数据有问题 |
| 阶段 4 或复核的报告承认读了禁止的材料 | 结论已生效 |
| done 时 `lint --stage=4` 仍有 ERROR | 通常是全部行都在等 pending 的回答 |

**不停下，report.md 已经列出**（`report` 命令按状态写清单，最后的回复里再点名）：

| 情况 | 人要做什么 |
|---|---|
| 每个 `dut_bug`（`bugs/<id>.md`） | 确认是不是真 bug；在本来干净的 RTL 上出现的尤其要逐条确认 |
| 每个 `env_issue`（`env_issues/<id>.md`） | 确认环境是否违反契约 |
| `stuck` 的行 | 判断规则、映射或代码哪里有问题 |
| pending.md 里的问题 | DE 回答，写回登记过的文档，再重跑阶段 1（dispatch-protocol.md 第 8 节） |
| `not_activated` 的行 | 决定是否需要能触发前提的激励 |

**不停下，记 `[human]`**：在 orch_log 追加 `[human]` 行，最后追加到 report.md（SKILL.md 3.7）。

| 情况 | 人要做什么 |
|---|---|
| 阶段 1 报告"需要人工处理"一节、阶段 2 报告"疑似不一致"一节的条目 | 按条目处理 |
| window 失败，这一行分诊时没有窗口 | 必要时补波形后重新分诊 |
| 子 agent 尝试读禁止的文件、被拦下没有看到内容 | 知悉 |
| 阶段 4 或复核的报告缺失（结论已由工具校验并生效） | 必要时重新分诊 |
| 没有登记的文档 | 确认确实不该作为语义来源 |
