---
name: scoreboard-model-only-whats-needed
description: 参考模型精度以 spec 可判定性为限，不复刻微架构；性能指标做统计
category: tb
tags: [scoreboard, model, architecture]
source: https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf
---

**规则**：参考模型精度以 spec 的可判定性为上限，不复刻 DUT 微架构细节（精确到拍的仲裁、内部缓冲）。只有规格明确的行为才做精确预测。

**原因**：Mentor 的经验是 bring-up 高峰期发现的"bug"中，相当一部分是 scoreboard 自己的 bug。预测过度精确使 checker 脆弱，RTL 微架构每改一次就要修一次模型，原作者离开后无人能维护。

**怎么用**：写模型前对照 vPlan 逐条问"这个细节不建模会漏掉哪条检查"，答不上来就不建。吞吐、延迟、丢包率这类性能指标在 scoreboard 里统计后对阈值，不做逐笔预测。

**相关**：arbitration-exact-or-set-match
