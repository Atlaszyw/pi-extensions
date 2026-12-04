---
name: bug-report-reproducible-in-one-shot
description: bug report 含完整复现命令、版本、最小用例，设计一次就能复现
category: process
tags: [bug-report, handoff, reproducibility, designer]
source: https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html ; 通用经验
---

**规则**：bug report 必须包含：测试名、seed、完整的复现命令行、代码版本或 tag；spec 章节号；expected vs actual（具体数值）；第一个错误的时间点和关键信号（附注释过的波形或信号清单）；最小复现用例；初步诊断（怀疑的模块或条件）。关闭时补上根因、修改的文件、修复所在的变更号，以及复测结果：原 seed 通过，加上 N 个新 seed 通过。

**原因**："总线有时候会变 X"这种模糊报告会让设计自己从头调试，修复时间成倍增加。没有命令行和代码版本，设计在自己的工作区往往复现不出来，随机稳定性问题还可能让它变成另一个场景。

**怎么用**：按固定模板写。把触发条件写成可检查的形式（cover 点或断言名），复测时用它确认场景被再次触发。

**相关**：debug-fix-verify-trigger-still-hit, debug-shrink-reproducer-bisect
