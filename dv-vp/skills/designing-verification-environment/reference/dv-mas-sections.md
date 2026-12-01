# DV MAS Section Table

Single source of truth for DV MAS chapter numbering. `dvmas_lint.awk` and
`dvmas_cover.awk` both parse the table below. Do not restate chapter numbers
anywhere else in this skill — point at this file instead.

Column meanings:

- **Sec** — chapter number exactly as it appears in the template.
- **Req** — `req`: the template has no `<>` on this section or any ancestor, so
  it must appear in the produced document, filled or set to `NA`.
  `opt`: the section or an ancestor is marked `<>`, so the author may keep,
  fill, or delete it. `drop`: template-only, must not appear in the output.
- **Title** — the exact Chinese heading text. Titles of `req` sections are
  compared character-for-character by the lint. Titles of `opt` sections are
  placeholders the author replaces, so they are not compared.
  A `req` title written `<like this>` is the third case: the section must appear,
  but its heading text is the author's. Template rule 1 requires such a section
  to be retained; it does not make its placeholder heading literal. Without this,
  the lint would force the shipped document to carry a chapter headed 「主题 A」.
  7.1.4.3 is the only row in this state — 参考模型 must have a first topic, and
  every later authorial title (7.1.4.4, 7.2.3.2, 8.1, 9.1) is already `opt`.
- **Owner** — the task whose prompt is responsible for producing this section.

| Sec | Req | Title | Owner |
|---|---|---|---|
| 1 | drop | 验证方法规范 (DV MAS) 规则（仅限模板，请删除） | task3 |
| 2 | req | 简介 | task3 |
| 3 | req | 参考文献 | task3 |
| 4 | req | 待解决问题 | task3 |
| 5 | req | 术语解释 | task3 |
| 6 | req | 验证方法 | task3 |
| 6.1 | req | 设计概述 | task1d |
| 6.2 | req | 功能列表 | task1d |
| 6.3 | req | 假设 | task1d |
| 6.4 | req | 可扩展性 | task1d |
| 6.5 | req | 验证策略 | task3 |
| 6.5.1 | req | 整体验证策略 | task3 |
| 6.5.2 | req | 激励随机策略 | task1c |
| 6.5.3 | req | 检查策略 | task1b |
| 6.5.4 | opt | Formal | task1d |
| 6.5.5 | req | 性能测试 | task1d |
| 6.5.6 | req | 功耗测试 | task1d |
| 6.5.7 | req | 寄存器访问测试 | task1d |
| 6.5.8 | opt | 特殊验证方法 | task1d |
| 6.5.9 | opt | 其他验证方法/平台 | task1d |
| 7 | req | 验证架构 | task3 |
| 7.1 | req | 验证平台 (Testbench) | task3 |
| 7.1.1 | req | 概述 | task3 |
| 7.1.2 | opt | 通用组件 | task1a |
| 7.1.3 | req | 接口 Agent | task1a |
| 7.1.4 | req | 参考模型 (Reference Model) | task1b |
| 7.1.4.1 | req | 介绍 | task1b |
| 7.1.4.2 | req | 图表 | task1b |
| 7.1.4.3 | req | <主题 A> | task1b |
| 7.1.4.4 | opt | 主题B | task1b |
| 7.1.5 | req | 记分板(Scoreboard)/检查器 (Checker) | task1b |
| 7.1.6 | opt | Env | task3 |
| 7.1.7 | opt | FCOV | task2 |
| 7.2 | req | 测试用例 (Testcase) | task3 |
| 7.2.1 | req | 配置 | task1c |
| 7.2.2 | opt | Virtual Sequencer | task1c |
| 7.2.3 | req | Sequence | task1c |
| 7.2.3.1 | req | 概述 | task1c |
| 7.2.3.2 | opt | Sequence A | task1c |
| 7.2.4 | opt | Virtual Sequence | task1c |
| 7.2.4.1 | opt | Virtual Sequence A | task1c |
| 7.2.5 | req | 测试用例层级结构 | task1c |
| 7.2.6 | req | 仿真退出条件 | task2 |
| 7.2.6.1 | req | 正常退出 | task2 |
| 7.2.6.2 | req | 异常退出 | task2 |
| 7.3 | req | 集成指南 | task3 |
| 8 | opt | Formal | task1d |
| 8.1 | opt | 模块A | task1d |
| 8.2 | opt | 模块 B | task1d |
| 9 | req | 顶层验证建议 | task1d |
| 9.1 | opt | 功能 A | task1d |

## Why chapter 1 is `drop`

Chapter 1 is titled 「验证方法规范 (DV MAS) 规则（仅限模板，请删除）」 — it
carries the rules the template imposes on its own author and is explicitly
marked for deletion. Its rule 1 (`sections without <> must be retained; write
"NA" if not applicable`) is what the `req` column encodes, and its rule 2
(`sections with <> are the author's choice`) is what `opt` encodes. The rules
survive as lint behaviour; the chapter itself does not survive into the output.
