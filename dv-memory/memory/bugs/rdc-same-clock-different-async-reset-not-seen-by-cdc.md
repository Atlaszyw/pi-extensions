---
name: rdc-same-clock-different-async-reset-not-seen-by-cdc
description: 同一时钟、不同异步复位之间的 RDC 会亚稳态，CDC 工具不查
category: bugs
tags: [rdc, reset, metastability, async-reset, static-check]
source: https://dvcon-proceedings.org/wp-content/uploads/comprehensive-and-automated-static-tool-based-strategies-for-the-detection-and-resolution-of-reset-domain-crossings.pdf ; 通用经验（复位顺序判据）
---

**规则**：源寄存器和目的寄存器由不同异步复位控制时，一律按 reset domain crossing 处理，即使两者同一个时钟。异步复位要同步释放（reset synchronizer）。

**原因**：源端复位异步拉起时，源寄存器立刻变成复位值，目的端看到的变化与时钟无关，可能违反 setup/hold，而 STA 不分析这条路径。只有当源寄存器在复位拉起前持有非复位值（复位值通常为 0，所以常是 1）时才会触发。反过来，如果源复位拉起时（或之前）目的寄存器已经处于复位中，目的端不会采进亚稳态，这条 RDC 无害，这是最主要的良性判据；reset order 约束表达的就是这种先后关系。同时钟域的 RDC 最危险，因为 CDC 工具只看跨时钟域的路径，完全不看它。

**怎么用**：激励要构造"源寄存器为非复位值时拉起源域复位"。用 RDC 工具对 full-chip 做 flat 分析，多数 RDC 出在块与块之间的连接上。写约束时注意：只给确实满足"目的先于或同时进入复位"的复位对声明 reset order；该约束有传递性（rst1→rst2、rst2→rst3 自动推出 rst1→rst3），会把真问题一起过滤；只想排除特定路径时用 filter-path 约束，错误处理会藏住真 RDC bug。

**相关**：cdc-bugs-invisible-in-rtl-sim-multibit-reconvergence, reset-sweep-mid-transaction-functional-rdc
