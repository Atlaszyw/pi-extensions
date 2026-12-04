---
name: regression-tiers-sanity-nightly-weekly
description: 回归分层：sanity 拦提交，nightly 多 seed 要求全过，跑不完放 weekly
category: regression
tags: [regression, sanity, nightly, seeds, opentitan]
source: https://www.synopsys.com/blogs/chip-design/verification-viewpoints-shift-left-sanity-testing.html ; https://opentitan.org/book/doc/contributing/dv/methodology/index.html
---

**规则**：sanity 层只放少量覆盖主数据通路的简单测试：全部 checker 打开，不做激进随机，编译和运行都要快；每种编译配置至少一个，设计和验证人员提交前都要跑。nightly 层：所有 constrained-random 测试各跑大量随机 seed（OpenTitan 取 100），合并覆盖率，上 testplan dashboard。nightly 一晚跑不完就拆出 weekly 层。

**原因**：越早发现越容易定位（可直接回滚那次提交），也避免多人重复调试同一问题。sanity 不开全部 checker，就拦不住"编译能过、行为已坏"的提交。OpenTitan 把"nightly 持续 100% 通过"作为宣称验证完成的关键条件。

**怎么用**：sanity 的触发条件包括设计/TB 文件改动、运行时输入（内存初始化文件、固件、测试向量）改动、编译和运行脚本改动；频率是每次提交，或每 1–4 小时跑一次。定期对仿真做 profiling，慢测试多半是编码风格造成的。

**相关**：seed-reproducibility-same-code-tool-options, signoff-multi-evidence-checklist, block-level-first-merge-gate
