---
name: mutation-testing-checker-strength
description: 用变异测试衡量 checker 强度，覆盖高不等于能抓 bug
category: process
tags: [mutation, checker, signoff, scoreboard]
source: https://past.date-conference.com/date17/files/proceedings/2013/pdffiles/IP1_02.PDF ; https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf
---

**规则**：签核前至少在模块输出端口做变异（固定 0/1、取反、延迟一拍），条件允许再在 RTL 内部做随机变异。每个变异必须让至少一个测试失败，或给出 waiver。

**原因**：DATE 2013 在 OpenRISC 上的对比显示，同一次实验（Table I，原始 checker）功能覆盖率 44%，但 9027 个变异里只有约 34% 被检出，另有约 30% 传播到顶层却未被检测到，"覆盖到"和"检查到"的差距可以量化。存活的变异对应 checker 盲区（scoreboard 没比较的字段、没开的断言）。

**怎么用**：先做便宜的输出端口变异，能快速暴露"scoreboard 没接上"或"某字段从没比较"。formal 环境同样适用（Oski 用 negative testing 证明 checker 集合完整）。

**相关**：signoff-multi-evidence-checklist
