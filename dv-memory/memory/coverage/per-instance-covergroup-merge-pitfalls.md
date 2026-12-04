---
name: per-instance-covergroup-merge-pitfalls
description: 多实例 covergroup 的 union 合并会掩盖单实例的洞
category: coverage
tags: [covergroup, per_instance, merge_instances, monitor]
source: https://dvcon-proceedings.org/wp-content/uploads/unraveling-the-complexities-of-functional-coverage-an-advanced-guide-to-simplify-your-use-model.pdf
---

**规则**：需求是"每个端口、每个通道都要覆盖"时，开 `option.per_instance=1` 并按实例检查（`get_inst_coverage` 需同时设置 `option.get_inst_coverage=1` 和 `type_option.merge_instances=1`）。covergroup 放在 monitor 或 subscriber，不要放进 sequence_item。

**原因**：`merge_instances=1` 时 type 覆盖率取各实例的并集：端口 0 只打 bin A、端口 1 只打 bin B，type 覆盖率也能显示 100%。`merge_instances=0` 时取加权平均，type 层看不到 bins。嵌在类里的 covergroup 开 per_instance 后，每 new 一个对象都会被保留，item 级会造成内存和后处理数据爆炸。

**怎么用**：按需求粒度选合并方式并写进 vPlan；所有 covergroup 实例都要命名。
