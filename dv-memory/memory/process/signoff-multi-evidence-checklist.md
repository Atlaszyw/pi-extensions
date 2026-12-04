---
name: signoff-multi-evidence-checklist
description: "验证够了"要多维证据，覆盖率 100% 只是其中一项
category: process
tags: [signoff, checklist, soak, bug-curve]
source: https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf ; https://semiengineering.com/bug-escapes-and-the-definition-of-done
---

**规则**：sign-off 清单至少包括：(1) 按批准的 spec 和 vPlan 达到 100% 功能覆盖，cross 命中率和 mission/debug 模式的洞分开报告；(2) line/expression/toggle 100%，缺口有 waiver 且每次 tapeout 评审；(3) soak：收敛后再跑 10 倍以上的 seed 找最后的 bug；(4) 所有失败都已理解（只允许 TB 问题），所有工具 warning 已评审；(5) bug 曲线连续数周每周新发现很少且趋于平稳，而不是测试停了所以没 bug；(6) xprop 模式 RTL 回归，必要时加 GLS/SDF；(7) RTL 变异测试。

**原因**：不少流片后出 bug 的芯片都满足"代码覆盖和功能覆盖 100%"。覆盖率衡量激励到过哪里，不衡量检查是否有效，也不衡量覆盖模型是否完整；文章还指出每周 bug 数下降可能只是团队疲劳，而不是设计变干净。

**怎么用**：维护一份 sign-off 证书模板，每项回答 YES/NO 并附简短说明，评审只讨论非 YES 的项。每次出现"差点漏掉"的问题，就把它加成证书的新条目。

**相关**：mutation-testing-checker-strength, exclusion-only-proven-unreachable
