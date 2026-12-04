---
name: debug-first-error-then-read-backward
description: 只追日志里时间最早的错误并往回读，别从最后一个错误入手
category: debug
tags: [debug, uvm, triage, log]
source: https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html
---

**规则**：从日志里时间上最早的 `UVM_ERROR`/`UVM_FATAL`/断言失败入手，从它往回读，不往后读。重跑调试时让仿真停在第一个错误（如 `+UVM_MAX_QUIT_COUNT=1`，或等价设置）。

**原因**：后面的错误大多是级联：scoreboard 一旦错位，之后每个事务都会 mismatch。从最后一个或最显眼的错误入手，只是在追症状。

**怎么用**：往回读时依次问：当时在哪个 phase；最后驱动的 sequence item 是什么；monitor 最后看到的事务；scoreboard 最后一次比较的结果。再看"最后一个正常事务"离失败多远：长时间正常后突然出错，多半是 corner case（流水线打满、地址回绕、计数器饱和）。`grep -n 'UVM_ERROR\|UVM_FATAL' sim.log | head -1` 先定位第一个，再 `sed -n` 看上下文。

**相关**：scoreboard-timeout-drain-forgivable-windows
