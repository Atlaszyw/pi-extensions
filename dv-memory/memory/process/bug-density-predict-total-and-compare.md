---
name: bug-density-predict-total-and-compare
description: 用历史 bug 密度预测总数，对照实际累计曲线
category: process
tags: [bug-metrics, prediction, bug-density, rayleigh]
source: https://www.slideshare.net/slideshow/verification-bug-metrics-a-different-approach/19108399
---

**规则**：用团队的历史 bug 密度估出预期 bug 总数，画出预测与实际的累计 bug 曲线，实际远低于预测时先怀疑 TB 和检查，不要急着庆祝设计质量。

**原因**：HP 的一份 DV Club 演讲给出：HP ASIC 项目的经验值约为每 150 行 Verilog 1 个 bug（演讲同时引用了软件行业的经验值，约 1/50 到 1/100）；处理器项目因为编码风格不能按行数算，改用 condition coverage 的条件数作规模。用 Rayleigh 模型做预测，某处理器项目的预测 bug 数误差小于 1%；演讲者称用这套方法流片的 10 颗 ASIC 首版成功。建议在找到约 75% 的预测 bug 时转向 emulation，到约 90% 时启动冻结流程。

**怎么用**：没有历史数据时，至少按模块规模和复杂度做相对比较；bug 数明显偏少的模块优先审计它的 TB 和 checker。

**相关**：read-bug-curve-moving-average-knee, red-flag-bug-rate-drops-to-zero
