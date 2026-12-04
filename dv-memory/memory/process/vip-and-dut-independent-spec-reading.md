---
name: vip-and-dut-independent-spec-reading
description: VIP 与被验 IP 对 spec 的解读要相互独立，同源就补独立断言
category: process
tags: [vip, independence, spec, coverage-reuse]
source: 通用经验（同源则同误读） ; https://us.design-reuse.com/articles/26747/ovm-compliant-vip.html（只佐证"外部 VIP 带来 checker 和覆盖的独立性"） ; https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf（只佐证"复用覆盖要针对当前应用调整"）
---

**规则**：尽量让 VIP（checker/覆盖）与被验 IP 来自不同来源（不同供应商或不同团队）。复用别的 VIP 或项目的覆盖模型时，检查它是否针对当前应用调整过。

**原因**：同一来源意味着同一份 spec 的误读会同时出现在 DUT 和 checker 里，互相"验证通过"。Test and Verification Solutions 与 Icera 的文章把外部 VIP 的优点之一概括为 checker 和覆盖上的独立性。

**怎么用**：IP 和 VIP 同源时，在风险清单里注明，并对关键协议点补一套自己写的独立断言；复用来的覆盖模型逐项确认是否适用于本项目。

**相关**：vip-not-oracle-write-vplan-first, coverage-model-review-twice, verify-intent-not-implementation
