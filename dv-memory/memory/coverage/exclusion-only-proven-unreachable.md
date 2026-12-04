---
name: exclusion-only-proven-unreachable
description: exclusion 只排除被证明不可达的项，写理由，每次 tapeout 重审
category: coverage
tags: [exclusion, waiver, unreachability, code-coverage]
source: https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ; https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf
---

**规则**：只 exclude 经 formal 不可达分析（UNR 一类）或 tie-off/参数化证明不可达的项。每条 exclusion 带理由和审批人。"难打"不能作为理由。exclusion 文件与 RTL 版本绑定，RTL 变了要重新验证；waiver 每次 tapeout 评审。

**原因**：参数化或 tie-off 造成的死逻辑会让覆盖率到不了 100% 并淹没真正的洞，自动化 UNR 能去掉这类噪声（Synopsys 文章提到 Cisco 用 UNR 获得 9% 的覆盖提升并聚焦真正的洞）。反过来，用 exclusion 把难打的点"关掉"是最常见的作假方式，作者自己往往都没意识到。

**怎么用**：sign-off 清单里"line/expression/toggle 100%，缺口全部有 waiver，waiver 每次 tapeout 评审"作为硬性条目。

**相关**：code-vs-functional-coverage-cross-check, signoff-multi-evidence-checklist
