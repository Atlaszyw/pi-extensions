---
name: seed-reproducibility-same-code-tool-options
description: seed 只在同代码、同工具版本、同选项下可复现，日志全记录
category: regression
tags: [seed, regression, reproducibility, dpi]
source: https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ; https://verificationacademy.com/forums/t/random-stability-change-detection/35835/3 ; https://opentitan.org/book/doc/contributing/dv/methodology/index.html
---

**规则**：seed 只经命令行传入（如 `+ntb_random_seed` / `-svseed`），回归脚本对每个 job 显式生成随机 seed。日志第一行和回归数据库记录 seed、代码 commit、仿真器版本和全部运行选项。复现失败时这些全部对齐，只额外打开 dump。验证修复靠"覆盖点被打到且检查通过"，不能只靠"原 seed 不再失败"。DPI/C 侧的随机要用 SV seed 派生的值来 `srand`。

**原因**：不同仿真器、甚至同一仿真器的不同版本，同一 seed 生成的激励不同。有人报告 GUI 与 batch、coverage 开关、UVM verbosity 等选项也会改变随机序列。C 代码里的 rand() 不受 `-sv_seed`/`+ntb_random_seed` 影响，换 seed 时 C 侧激励不变。

**怎么用**：失败 seed 复跑对不上时，先 diff 运行选项和版本，再查代码改动是否破坏了随机稳定性。OpenTitan 的做法是向仿真器传完全随机的 seed，并跑大量 seed。

**相关**：random-stability-extra-new-shifts-stimulus, debug-fix-verify-trigger-still-hit, regression-tiers-sanity-nightly-weekly
