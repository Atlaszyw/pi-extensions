# fsdbq：用 slang 取代 KDB 做 RTL 追溯 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** fsdbq 的追溯命令（drivers/loads/fanin/xtrace/path/timeline，errors 的端口映射）默认从 slang 建的索引取连接关系，KDB 变成可选的退路。

**Architecture:**
- **slang_db.py**（新）：从 daidir 的 `vcs_rebuild` 拼 slang 命令，跑 `--ast-json`，把 AST 压成索引（信号名、语句表、端口），按戳记缓存到磁盘。纯标准库，不碰 pynpi，本机可测。
- **fsdb_tool.py**：新增"设计库"一层，slang 和 KDB 各一个实现，同一个接口；现有 6 处 KDB 调用改走这一层。
- **执行顺序：** 先把 slang_db 在本机做完、测完，再接进 fsdb_tool，然后在 THU 上跑集成和一致性对比，最后改文档。

**Tech Stack:** Python 3.6+ 标准库；slang 12.2（本机和 THU 都是 `~/.local/bin/slang`）；bash（THU 集成测试）；Verdi pynpi（只在 THU，KDB 实现和一致性测试）。

**Spec:** `docs/superpowers/specs/2026-12-13-fsdbq-slang-design.md`

## Global Constraints

- **Python 3.6 兼容：** 不用 dataclasses、海象运算符；`subprocess.run` 不用 `capture_output=`/`text=`；只用标准库。`slang_db.py` 里不得出现 `pynpi`。
- **对外不变：** 命令行、MCP 参数（`kdb` 仍是 simv.daidir）、输出列、退出码含义不变。行格式与现在 `stmt_rows` 相同：`[kind, file:line, statement, reads]`，`reads` 是逗号连接的字符串。
- **环境变量：** `FSDBQ_ENGINE`（`auto` 默认 / `slang` / `kdb`）、`FSDBQ_SLANG`、`FSDBQ_UVM`、`FSDBQ_CACHE`（默认 `~/.cache/fsdbq`）。
- **有意差异（写进文档，测试按它断言）：** 常量死分支不出现；数组左边的下标算作读；没有 `(null)` 行；接口端口连接、整个存储器的驱动和负载照实给出。
- **工具输出的文字用英文。** 文档用中文，fsdb-tool 的 SKILL.md 保持英文（它现在就是英文）。
- **两种布局都要能用：** skills 布局和 `install-tools.sh` 的平铺布局；`slang_db.py`、`vcs-compat.f` 与 `fsdb_tool.py` 同目录。
- **THU：** 执行时设 `TDIR=Tools/fsdb_tool_slang`，不用共享的 `fsdb_tool_dev`；多行命令用 heredoc 加 `ssh THU 'bash -s'`，输出过滤 `grep -vE "WARNING|store now|need to be upgraded"`。

## Review Focus

- **源文件在仿真之后改过：** 调试时常常边看波形边改 RTL；file:line 会和仿真对不上，应当有一行 `# note:`，而不是静默给出错位的行号。→ Task 3 `test_source_changed_note`。
- **同一个 daidir 重新编译：** 缓存必须失效，不能返回旧设计的行号。→ Task 3 `test_cache_invalidated_by_rebuild`。
- **`vcs_rebuild` 里有 `-f` 相对路径、`+incdir+`、`+define+`：** 必须在编译目录下运行 slang，结果才与仿真相同。→ Task 1 `test_command_cwd_from_elabcom`、Task 4 的 THU 用例（lab 用例都是相对路径）。
- **slang 不在、`vcs_rebuild` 不在、两者都在但 slang 崩溃：** 各自的原因要出现在退回 KDB 的 note 或退出码 3 的消息里。→ Task 3 `test_unavailable_reasons`、Task 4 的 `--kdb /nonexistent` 用例。
- **同名模块多实例：** 每个实例的语句必须挂在自己的全名下（`--disable-instance-caching`）。→ Task 2 `test_two_instances_separate`。

---

### Task 1: slang 命令的拼接

**Files:**
- Create: `dv-debug/skills/fsdb-tool/slang_db.py`
- Create: `dv-debug/skills/fsdb-tool/vcs-compat.f`（从 `personalize/skills/slang-lint/vcs-compat.f` 原样复制，首行注释加一句"copy of personalize/skills/slang-lint/vcs-compat.f"）
- Test: `dv-debug/skills/fsdb-tool/test_slang_db.py`

**Interfaces:**
- Produces:
  - `class SlangUnavailable(Exception)`，`str(e)` 是给人看的原因（`no vcs_rebuild in <dir>`、`slang not found`、`slang produced no AST (exit N): <最后一行>`）。
  - `find_slang() -> str or None`：`FSDBQ_SLANG` → PATH 上的 `slang` → `~/.local/bin/slang`。
  - `build_command(daidir, tops, json_out, slang, compat, uvm=None) -> (list, str)`：返回 `(argv, cwd)`；没有 `vcs_rebuild` 抛 `SlangUnavailable`。

- [ ] **Step 1: 写失败的测试**（在临时目录里造假的 daidir：`simv.daidir/vcs_rebuild` 写 `#!/bin/sh -e\n# comment\nvcs '-full64' '-ntb_opts' 'uvm-1.2' '+incdir+inc' 'a.sv' '-o' 'simv' 2>&1\n`）
  - `test_command_from_vcs_rebuild`：argv[0] 是给的 slang，argv[1:3] == `["-f", compat]`，接着是 vcs 的原参数（不含 `vcs` 和 `2>&1`），之后含 `--single-unit`、`--compat vcs`、`-Wno-unknown-sys-name`、`--ignore-unknown-modules`、`--disable-instance-caching`、`--error-limit 0`、`--ast-json <json_out>`、`--ast-json-source-info`、`--ast-json-detailed-types`，每个 top 一对 `--ast-json-scope <top>`。
  - `test_command_cwd_from_elabcom`：`.elabcomCmd` 里有 `cd /x/y` 时 cwd 是 `/x/y`；没有这个文件时是 daidir 的上级目录。
  - `test_uvm_added_only_with_ntb_opts`：给 `uvm="/u"` 且有 `-ntb_opts` 时，`+incdir+/u` 和 `/u/uvm_pkg.sv` 出现在第一个 vcs 参数之前；没有 `-ntb_opts` 时不加。
  - `test_no_vcs_rebuild`：抛 `SlangUnavailable`，消息含 `no vcs_rebuild`。
  - `test_find_slang_order`：设 `FSDBQ_SLANG` 时返回它；不设且 PATH 里有时返回 PATH 上的。
- [ ] **Step 2:** `cd dv-debug/skills/fsdb-tool && python3 -m unittest -v test_slang_db` → 失败（模块不存在）。
- [ ] **Step 3:** 实现上面三个接口和 `vcs-compat.f`。
- [ ] **Step 4:** 同一命令 → 全部通过。
- [ ] **Step 5:** 提交 `fsdbq: slang_db builds the slang command from the daidir's vcs_rebuild`。

### Task 2: AST → 索引

**Files:**
- Modify: `dv-debug/skills/fsdb-tool/slang_db.py`
- Create: `dv-debug/skills/fsdb-tool/testdata/slang/design.sv`（测试设计，下面列出必须覆盖的结构）
- Test: `dv-debug/skills/fsdb-tool/test_slang_db.py`（需要 slang：`find_slang()` 为 None 时整类 skip）

**Interfaces:**
- Consumes: Task 1 的 `build_command`、`find_slang`。
- Produces:
  - `index_from_ast(ast, cwd) -> Index`（纯函数，输入是 `json.load` 的结果）。
  - `Index.names`（set）、`Index.drivers(name) -> list`、`Index.loads(name) -> list`（行格式见 Global Constraints；查询名带 `[..]` 时按基名查；未知名字返回 `[]`）、`Index.ports(inst) -> dict`（外部全名 → 内部端口全名，只收外部是单个信号的连接）、`Index.nonblocking(loc) -> bool`、`Index.pruned`（被常量条件剪掉的 file:line 集合，一致性测试用）、`Index.files`（索引用到的源文件绝对路径集合）。
  - `Index.to_json() -> dict` / `Index.from_json(d) -> Index`（Task 3 的缓存用）。

测试设计 `design.sv`（顶层 `top`）至少包含：子模块两次例化（一个输出接到普通 wire，一个输出接到接口实例的成员）；`logic [3:0] mem [4]` 的写和读；`for (genvar i = 1; i < 3; i++) begin : g_off` 和一个没有名字的 `if` generate；`always_ff` 里 if/else、`case`、`if (P == 3)`（P 是参数，值不为 3）；`always_comb` 里 `for` 循环加 `n++`；packed struct 成员读；任务调用 `chk(x)`；`initial` 里 `#5 a = 1;`；一个 `bind`。

- [ ] **Step 1: 写失败的测试**（在临时目录建 daidir，`vcs_rebuild` 只编 `design.sv`，跑真的 slang，再 `index_from_ast`）：
  - `test_names`：含 `top.g_off[1].w`、`top.g_off[2].w`、`top.genblk1.t`、`top.u_a.q`、`top.ifc.v`；不含过程块里的局部变量。
  - `test_drivers_nonblocking_with_ctrl`：某寄存器的 drivers 每条赋值一行 data（各自的行号、源码原文、读到的全名），包住它的每个 if/case 各一行 ctrl（`if (<条件>) ...`）；`nonblocking(loc)` 为真。
  - `test_dead_branch_pruned`：`if (P == 3)` 分支里的赋值不在 drivers 里，它的行在 `Index.pruned` 里。
  - `test_port_through`：接普通 wire 的输出：drivers 第一行 `port`（读子模块内部端口全名），后面是子模块里的 data 行；接接口成员的输出 `top.ifc.v` 同样有。
  - `test_two_instances_separate`：两个实例内部寄存器的 drivers 各自读本实例的信号。
  - `test_memory`：`top.mem` 的 drivers 含写语句，loads 含读语句；读法写成 `top.mem[<源码下标>]`。
  - `test_select_reads`：部分选择读写成 `top.x[1:0]`；左边下标里的信号出现在 reads 里。
  - `test_increment_and_loop`：`n++` 是 `n` 的 data 行且读 `n`；for 初值是循环变量的 data 行。
  - `test_loads`：条件信号的 loads 有条件语句本身（data，没有目标）和受控赋值（ctrl）；时钟的 loads 有它触发的每条赋值（ctrl）；`chk(x)` 是 `x` 的 data 负载。
  - `test_ports_map`：`Index.ports("top.u_a")` 把外部 wire 全名映射到 `top.u_a.<端口>`。
  - `test_initial_delay`：`initial` 里的赋值是 driver，`#5` 是一行没有读的 ctrl。
  - `test_json_roundtrip`：`Index.from_json(i.to_json())` 的 drivers/loads/ports 与原来相同。
- [ ] **Step 2:** `python3 -m unittest -v test_slang_db` → 新测试失败。
- [ ] **Step 3:** 实现 `index_from_ast`。要点：用 `addr`→全名表解析 `symbol`；生成块数组元素的下标取能让 `g_off[1]`、`g_off[2]` 通过的字段；输出端口连接的 `expr` 是 `Assignment`，取 `left`；`if` 条件的 `constant` 为全 0 时只走 else，非 0 时只走 then；结构体成员按 detailed types 的 `bitOffset` 和宽度写成 `[hi:lo]`，算不出就写整个信号；穿过端口的展开放在查询时做，防环。
- [ ] **Step 4:** 全部通过。
- [ ] **Step 5:** 提交 `fsdbq: slang_db indexes drivers, loads and ports from the slang AST`。

### Task 3: 运行、缓存、提示

**Files:**
- Modify: `dv-debug/skills/fsdb-tool/slang_db.py`
- Test: `dv-debug/skills/fsdb-tool/test_slang_db.py`

**Interfaces:**
- Consumes: Task 1、Task 2。
- Produces: `load(daidir, tops) -> Index`，失败抛 `SlangUnavailable`；`Index.notes`（list of str，不含 `# note: ` 前缀）；`Index.errors`（slang 报错行）。缓存目录 `os.path.join(os.environ.get("FSDBQ_CACHE", "~/.cache/fsdbq"), "slang")`，文件名 `sha1(realpath(daidir) + tops + slang 路径和版本)`。

- [ ] **Step 1: 写失败的测试**（`FSDBQ_CACHE` 指向临时目录）
  - `test_cache_hit`：第二次 `load` 不调用 slang（用 `FSDBQ_SLANG` 指向一个会记录调用次数的包装脚本）。
  - `test_cache_invalidated_by_rebuild`：touch `vcs_rebuild`（mtime 加 10 秒）后重新调用 slang。
  - `test_source_changed_note`：源文件 mtime 晚于 `vcs_rebuild` 时 `notes` 有一条 `<file> changed after the compile; file:line may not match the simulation`，缓存命中时也有。
  - `test_unavailable_reasons`：没有 `vcs_rebuild`、`FSDBQ_SLANG=/nonexistent`、slang 是一个 `exit 7` 的脚本，三种情况各自抛 `SlangUnavailable`，消息分别含 `no vcs_rebuild`、`slang not found`、`exit 7`。
  - `test_errors_kept`：设计里有一处 slang 报错（用一个不存在的 package import），`load` 仍返回索引，`errors` 非空。
- [ ] **Step 2:** 运行 → 失败。
- [ ] **Step 3:** 实现 `load`：读缓存（戳记 = `vcs_rebuild` 的 mtime、`Index.files` 各文件的 mtime、slang 路径和 `--version` 输出、tops），不中则跑 slang（临时 JSON 用完即删）、建索引、写缓存（先写临时文件再 rename）。
- [ ] **Step 4:** 通过；再在 THU 用 3.6 跑：`TDIR=Tools/fsdb_tool_slang bash sync.sh` 后 `ssh THU "cd ~/Tools/fsdb_tool_slang && PATH=\$HOME/.local/bin:\$PATH /usr/bin/python3 -m unittest -q test_slang_db"` → `OK`。（Task 4 改 sync.sh 之前，这一步先手动 rsync `slang_db.py vcs-compat.f test_slang_db.py testdata/slang`。）
- [ ] **Step 5:** 提交 `fsdbq: slang_db caches the index per daidir and notes sources changed after the compile`。

### Task 4: fsdb_tool 接入设计库

**Files:**
- Modify: `dv-debug/skills/fsdb-tool/fsdb_tool.py`（`load_kdb` 一带、`_stmt_cmd`、`cmd_xtrace`、`_drv_info`、`_through_ports`、`cmd_fanin`、`_dut_map`、`Session.stop`、`NO_DRV_HINT`）
- Modify: `dv-debug/skills/fsdb-tool/fsdbq_core.py`（退出码 3 的描述改成 `design database unavailable`，USAGE 不变）
- Modify: `dv-debug/skills/fsdb-tool/sync.sh`、`dv-debug/scripts/install-tools.sh`（多拷 `slang_db.py`、`vcs-compat.f`；sync.sh 另拷 `test_slang_db.py`、`testdata/slang`）、`dv-debug/skills/fsdb-tool/run_tests.sh`（本机加跑 `test_slang_db`，THU 加跑 3.6 的 `test_slang_db`）
- Modify: `dv-debug/skills/fsdb-tool/test_fsdb_tool.sh`、`dv-debug/skills/fsdb-tool/test_fsdbq_core.py`（退出码描述）

**Interfaces:**
- Consumes: `slang_db.load`、`SlangUnavailable`、`Index` 的方法。
- Produces: `load_design(f, a) -> design`，`design.drivers(name)`、`design.loads(name)`、`design.ports(inst)`、`design.nonblocking(row)`、`design.engine`（`"slang"` 或 `"kdb"`）；KDB 实现包住现有的 `stmt_rows(lang.trace_driver2(...))` 等。tops 取 `f.top_scope_list()` 的全名。

- [ ] **Step 1: 改 THU 测试（先失败）**：
  - 现有追溯用例保持不变，默认引擎就是 slang；
  - `fif.v` 的四条用例（行 102、103、119、167 一带）改成新行为：drivers 有 `port` 行并接着 `fixture.u_sub2` 里的 `assign y` 行；xtrace 从 `fif.v` 一路追到 `SOURCE` `fixture.u_sub2.a_q`；原来的"没有驱动"提示用例改成在 `FSDBQ_ENGINE=kdb` 下断言；
  - 新增 "nokdb"：把 fixture 的 `simv.daidir/vcs_rebuild` 和 `.elabcomCmd` 复制到 `mktemp -d` 下的 `simv.daidir`，`drivers --kdb <它>` 给出 `fixture.sv:$LY`；
  - 新增 "engine kdb"：`FSDBQ_ENGINE=kdb` 跑 `drivers`、`timeline p3` 两条，结果与改动前相同；
  - 新增 "fallback note"：`FSDBQ_SLANG=/nonexistent` 时 `drivers` 输出 `# note: slang unavailable (slang not found); using the KDB`；
  - `--kdb /nonexistent` 仍是退出码 3，stderr 同时含 `slang:` 和 `KDB:`。
- [ ] **Step 2:** `TDIR=Tools/fsdb_tool_slang bash run_tests.sh` → 新用例失败。
- [ ] **Step 3:** 实现设计库一层，六处调用改走它；`FSDBQ_ENGINE` 选择与退回；`Index.notes` 用 `core.note` 输出；`_drv_info` 的 `is_reg` 用 `design.nonblocking(row)`（KDB 实现仍看 `<=`）；后台进程按 (引擎, daidir, 戳记) 缓存 design，`Session.stop` 清掉；`NO_DRV_HINT` 去掉"接口信号"的假定；查询名不在 `Index.names` 且 `Index.errors` 非空时，`core.note` 给出 `slang reported N errors (first: <第一条>)`。
- [ ] **Step 4:** `TDIR=Tools/fsdb_tool_slang bash run_tests.sh` → 最后一行 `ALL PASS`；本机 `python3 -m unittest -q test_fsdbq_core test_slang_db` → `OK`。
- [ ] **Step 5:** 提交 `fsdbq: tracing commands read the slang index by default; the KDB is the fallback (FSDBQ_ENGINE)`。

### Task 5: 一致性对比（THU，显式开启）

**Files:**
- Create: `dv-debug/skills/fsdb-tool/test_slang_parity.py`（用 Verdi 的 Python 运行；KDB 一侧直接 `npisys.load_design` + `trace_driver2/trace_load2`，slang 一侧用 `slang_db.load`）
- Modify: `dv-debug/skills/fsdb-tool/run_tests.sh`（`PARITY=1` 时在 THU 跑它）

**Interfaces:**
- Consumes: `slang_db.load`、`Index.names`、`Index.pruned`。

- [ ] **Step 1:** 写脚本：参数是若干 daidir（默认就是 spec 里的 8 个 THU 设计）；对每个 `Index.names` 里的信号比较 drivers 的 data/ctrl 行号、data 读、loads 的行号。归类规则：KDB 的 `(null)` 行不计；行号在 `Index.pruned` 里的 KDB 行不计；slang 多出的左边下标读不计；KDB 读里不在 `Index.names` 的名字（枚举、参数）不计；只有 slang 多出的算"slang 更全"。打印每个设计一行 `design sigs match superset unexplained`，最后一行 `PARITY OK` 或 `PARITY FAIL <n>`。
- [ ] **Step 2:** THU 上 `source verdi_env.sh` 后用 `$py test_slang_parity.py` 跑 → 若 unexplained 不为 0，逐条看：是 slang_db 漏处理的语句种类就回到 Task 2 补测试、补实现；是 KDB 的问题就加归类规则并在脚本里注释原因。
- [ ] **Step 3:** 直到 `PARITY OK`。
- [ ] **Step 4:** 提交 `fsdbq: slang-vs-KDB parity test over the THU designs (PARITY=1)`。

### Task 6: 文档

**Files:**
- Modify: `dv-debug/skills/fsdb-tool/SKILL.md`（`drivers`/… 那一句改成读 daidir 的 `vcs_rebuild` 用 slang；新增一小节：KDB 可选、`FSDBQ_ENGINE`、三处有意差异、`FSDBQ_SLANG`/`FSDBQ_UVM`/`FSDBQ_CACHE`；退出码表与 fsdbq_core 一致；Common mistakes 里 `SOURCE?` 一行按新行为改）
- Modify: `dv-debug/skills/debugging-with-waveforms/preparing-dumps.md`（第 1 步去掉 `-kdb`，说明追溯只需要 daidir 里的 `vcs_rebuild`）、`xprop.md`（第 3 步 `SOURCE?`）
- Modify: `dv-debug/skills/mapping-checker-signals/reference/review-mode.md`（退出码 3 的含义）、`reference/env-toml.md`（不再要求 `-kdb`）
- Modify: `dv-debug/skills/fsdb-class-objects/SKILL.md`（"Any class" 去掉 `-kdb`；COMPWAVE 那条在 THU 编一次 `-lca -debug_access+all +define+UVM_VERDI_COMPWAVE`、不加 `-kdb`、跑 `+UVM_VERDI_TRACE=COMPWAVE`，objq `list` 能列出 component 就去掉，否则保留并注明）
- Modify: `README.md`（依赖一节）、`docs/dv-extensions.md`（如有 KDB 相关维护说明）
- Test: `dv-debug/skills/fsdb-tool/test_skill_docs.py`（STALE 里加 `compile with -kdb -lca` 一类旧措辞）

- [ ] **Step 1:** 在 `test_skill_docs.py` 的 STALE 里加旧措辞，运行 `python3 dv-debug/skills/fsdb-tool/test_skill_docs.py` → 失败。
- [ ] **Step 2:** 改文档。
- [ ] **Step 3:** 再运行 → `OK`；`grep -rn "\-kdb" dv-debug README.md docs/dv-extensions.md` 只剩有意保留的（`--kdb DIR` 参数、KDB 退路说明、COMPWAVE 若保留）。
- [ ] **Step 4:** 提交 `docs: fsdbq tracing needs no -kdb compile; slang is the default, the KDB optional`。

### Task 7: 检查器流程的 slang 路径

**Files:**
- Modify: `dv-debug/skills/generating-behavior-checkers/chklib/lint.py:231,360`
- Modify: `dv-debug/skills/generating-behavior-checkers/tests/test_scaffold.py:7`、`tests/test_patterns.py:19`
- Test: `dv-debug/skills/generating-behavior-checkers/tests/test_lint_s3.py`

**Interfaces:**
- Produces: `chklib.lint.find_slang() -> str`：`CHKGEN_SLANG` → PATH 上的 `slang` → `~/.local/bin/slang` → `/home/main/Projects/slang/build/bin/slang`（都不可执行时返回最后一个，`s3/slang-missing` 照旧报）。

- [ ] **Step 1:** `test_lint_s3.py` 加 `test_find_slang_prefers_env_then_path`（设 `CHKGEN_SLANG` 返回它；不设时 PATH 里放一个假的 `slang` 返回它）→ 失败。
- [ ] **Step 2:** 实现；两个测试文件的默认值改用 `find_slang()`。
- [ ] **Step 3:** `cd dv-debug/skills/generating-behavior-checkers && python3 -m unittest discover -s tests -q` → `OK`。
- [ ] **Step 4:** 提交 `chkgen: lint finds slang on PATH and in ~/.local/bin`。
