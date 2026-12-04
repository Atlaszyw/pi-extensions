---
name: debug-unique-sequence-names-cmdline-seed
description: sequence/item 要有唯一名字，seed 从命令行传并记入日志
category: debug
tags: [debug, seed, random-stability, sequence, regression]
source: https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ; https://opentitan.org/book/doc/contributing/dv/methodology/index.html
---

**规则**：create sequence 和 sequence item 时给唯一名字，不要用空名或同名。seed 只经命令行传入（如 `+ntb_random_seed` / `-svseed`），写进日志第一行和回归数据库。回归脚本对每个 job 显式生成随机 seed 并记录。

**原因**：UVM 对 sequence 和 item 的手动 reseed 基于它们的 full name（前面加上所在 sequencer 的路径），UVM 并不强制名字唯一，甚至允许没有名字。名字相同时，手动 reseed 失去意义，hierarchy 里多加一个 item 就可能改变其他 sequence 的随机值。

**怎么用**：在 sequence 基类的 `pre_start()` 里用 `get_full_name()` 手动 reseed，并给每个 create 的 sequence 起不同名字。OpenTitan 的做法是向仿真器传完全随机的 seed，并跑大量 seed。

**相关**：random-stability-extra-new-shifts-stimulus, seed-reproducibility-same-code-tool-options
