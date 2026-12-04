---
name: prove-every-checker-can-fail
description: 注入故障证明每个 checker 会报错：上线时逐个注入，签核前做变异
category: process
tags: [checker, mutation, fault-injection, adi, bring-up, signoff]
source: https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ; https://past.date-conference.com/date17/files/proceedings/2013/pdffiles/IP1_02.PDF ; https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf ; https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf
---

**规则**：每个新 checker 或 scoreboard 上线时，人为制造一次违规（force DUT 信号、改期望、用 mutation/functional qualification 工具），确认它会报错；逐个 DUT 输出确认有 checker，并且该 checker 在回归里真正启用（看 log 里的比对计数）。签核前至少在模块输出端口做变异（固定 0/1、取反、延迟一拍），条件允许再在 RTL 内部做随机变异；每个变异必须让至少一个测试失败，或给出 waiver。

**原因**：ADI 用 Certitude 做 functional qualification 后的结论是"每个环境都有问题"。最常见的问题：(1) 以为被监测的输出其实没检查，多是接口控制 pin，有一例是工程师误解协议，删掉了数据总线低位的检查，这些 pin 在翻转，所以覆盖都显示已覆盖；(2) 缺少多次复位的测试；(3) 故障被激活却没传播到 checker，最坏情况下 30% 的故障是这种 NP（non-propagated）类；(4) 缺少负向检查；(5) checker 本身写错：复制粘贴、断言不触发、误解 spec。DATE 2013 在 OpenRISC 上的对比显示，同一次实验（Table I，原始 checker）功能覆盖率 44%，但 9027 个变异里只有约 34% 被检出，另有约 30% 传播到顶层却未被检测到，"覆盖到"和"检查到"的差距可以量化。

**怎么用**：把"注入一个 bug，TB 能抓到"作为 TB bring-up 的退出条件。注入顺序：先连接级（输出 stuck-at-0/1、取反），再复位，再同步控制流（条件恒真/恒假），最后逻辑运算符替换。连接级故障都抓不到，说明有大洞（常见是"scoreboard 没接上"或"某字段从没比较"），先修这个再往下做。存活的变异对应 checker 盲区（scoreboard 没比较的字段、没开的断言）。formal 环境同样适用（Oski 用 negative testing 证明 checker 集合完整）。

**相关**：scoreboard-must-prove-it-compared, check-negative-side-no-a-no-b, coverage-without-checks-is-zero, signoff-multi-evidence-checklist
