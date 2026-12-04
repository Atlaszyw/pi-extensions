---
name: scoreboard-carrier-object-metadata
description: 不假设一进一出；期望表项用 carrier 对象附带通道、截止时间等元数据
category: tb
tags: [scoreboard, architecture, vip]
source: https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf
---

**规则**：数据结构一开始就按"一个输入可能对应多个输出、多个输入可能聚合成一个输出"设计。期望表项用 carrier/wrapper 对象包住原始事务，附带来源通道号、入队时间、截止时间、"可宽恕"标记等元数据。

**原因**：实际 DUT 普遍有聚合和拆分（burst、分包、交织），按一对一写的 scoreboard 后期只能靠补丁维持。第三方 VIP 的事务类不能加字段，wrapper 是唯一干净的扩展方式。

**怎么用**：地址/偏移映射这类计算写成事务类的 helper 方法，driver、monitor、scoreboard 共用，别三处各算一遍。carrier 里存事务的拷贝，核销后释放，否则内存泄漏。

**相关**：scoreboard-timeout-drain-forgivable-windows
