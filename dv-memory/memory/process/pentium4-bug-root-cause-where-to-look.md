---
name: pentium4-bug-root-cause-where-to-look
description: 按 Pentium 4 的 bug 根因分布找重点：复制粘贴、接口两侧、修改波及面
category: process
tags: [root-cause, pentium4, bug-distribution, review]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：别只盯"高深的 corner case"。优先检查：复制粘贴出来的重复结构、两个人分别实现的接口两侧、bug 修复和时序修复改动过的地方、晚定义的特性、复位初始化。

**原因**：Intel 对 Pentium 4 的 bug 做过根因统计（下列类别加上另两类复杂度 3.9%、设计者误解 2.6%，合计超过 75%）：笔误/复制粘贴/仓促编码（goof）12.7%；沟通误解 11.4%；微架构定义问题 9.3%；逻辑/微码修改引入 9.3%（改动时没考虑所有受影响的位置）；设计者没实现对的 corner case 8%；低功耗（主要是时钟门控）5.7%；文档 4.4%；复位时状态没清除/初始化 3.4%；晚定义特性被硬塞进来 2.8%；RTL 断言本身写错或被改动破坏 2.8%。另外内存簇贡献约 25% 的 bug，在 Pentium Pro 和 Pentium 4 两代里都是最大来源。

**怎么用**：多通道/多实例结构逐个实例检查，不抽样；每次 RTL fix 后把"改动波及面"当新风险，重跑相关特性；晚加的特性单独申请验证预算；历史上 bug 多的区域下一代继续重点投入。

**相关**：reset-sweep-mid-transaction-functional-rdc, inherited-tests-and-checks-re-audit
