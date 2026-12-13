# fsdbq：用 slang 取代 KDB 做 RTL 追溯（设计）

日期：2026-12-13 · 范围：`dv-debug/skills/fsdb-tool`（新模块 `slang_db.py`，`fsdb_tool.py` 的追溯命令）、相关 skill 文档、`scripts/install-tools.sh`、`sync.sh`；顺带 `generating-behavior-checkers/chklib/lint.py` 的 slang 路径

## 为什么做

fsdbq 的 `drivers`、`loads`、`fanin`、`xtrace`、`path`、`timeline` 和 `errors` 的 DUT 端口映射，只从 KDB 取静态连接关系（值和时间都来自 FSDB），用到的只有三个接口：`lang.trace_driver2`、`lang.trace_load2`、`lang_l0` 的端口遍历。KDB 要用 `-kdb -lca` 编译才有，没有时这些命令退出码 3。

2026-12-13 在 THU 做了对比（脚本在 THU `~/Projects/fsdb_debug_lab/scratch/slang_spike/`）：8 个设计（fixture、verdi_uvm_dump、4 个 fsdb_debug_lab 用例、chkgen_ctxsw_hub、chkgen_green13），slang 命令全部由 daidir 里的 `vcs_rebuild` 自动生成，KDB 一侧不经 FSDB 直接用 pynpi 加载，逐个实例层次信号比较 drivers 和 loads：

| | 信号 | 完全一致 | slang 多出、KDB 漏掉 | 解释不了 |
|---|---|---|---|---|
| 合计 | 1785 | 1382（77%） | 383（21%） | 20（1%） |

- 1785 个信号名在 KDB 里全部存在（generate 块、bind 进来的检查器都对得上）。
- slang 多出的：接口信号与 DUT 端口之间的连接（KDB 一条都没有，`vif.rst_n` 追不进 DUT）；整个存储器的写入和读出（`mem[wr_ptr] <= d`）；写数组时左边的下标；`x++` 对自身的读。
- 解释不了的 20 个：14 个是 `if (LAT == 3)` 在 LAT≠3 的实例里是死分支，slang 按常量剪掉、KDB 保留；6 个是原型没处理 while 条件、队列方法调用。
- KDB 另有 2698 条文本为 `(null)` 的 ctrl 行（case 分支标签、SVA property），fsdbq 现在原样打印。
- 速度：slang 展开 2.1～2.5 s（含 UVM，JSON 270 MB）；加 `--ast-json-scope tb_top` 后 0.6 s、11 MB、读入 0.08 s。不给 UVM 源码时 slang 报 24 个 UVM 错误，RTL 结果完全相同。

结论：slang 能完全替代 fsdbq 用到的 KDB 数据。用户的决定：能完全替代，KDB 就作为可选项。

## 目标

- 追溯命令默认用 slang：从 FSDB 旁边（或 `--kdb DIR` 指定）的 daidir 读 `vcs_rebuild`，自动拼出 slang 命令，建索引，缓存。编译不再需要 `-kdb`。
- 命令行、MCP 工具参数、输出列、退出码含义不变；`--kdb DIR` 保留，含义仍是"simv.daidir 在哪里"。
- slang 不可用时（没有 slang、没有 `vcs_rebuild`、slang 没产出 AST）自动退回 KDB，输出一行 `# note:` 说明；两者都不可用才退出码 3。
- 在三处有意和 KDB 不同，并写进文档：剪掉常量死分支；左边的下标算作读；没有 `(null)` 行。接口端口连接、整个存储器的驱动和负载照实给出。
- 顺带：`chklib/lint.py` 不再写死本机 slang 路径。

## 非目标

- 不做 slang 带来的新能力（SVA 展开、X 原因分类、时钟推断、mismatch 字段定位、hang 状态列表、exit 2 细分）。它们是后续独立的项目，只要求这次的索引里保留它们以后要用的原始信息不难加。
- 不处理 VHDL、加密 IP（slang 不认；这时退回 KDB）。
- 不改 covq、objq、fsdbrc 的代码。
- 不删除 KDB 路径的代码。

## 设计

### slang_db.py（新，标准库，Python 3.6 可运行）

1. **命令**：读 `<daidir>/vcs_rebuild` 里以 `vcs ` 开头的那一行（shlex 拆分，去掉 `2>&1`），工作目录取 `<daidir>/.elabcomCmd` 里第一条 `cd` 的目标，没有就用 daidir 的上级目录。slang 参数 = `-f <fsdb-tool>/vcs-compat.f`（personalize 的 slang-lint skill 里那份的副本，dv-debug 不依赖 personalize 包）+ vcs 的原参数 + `--single-unit --compat vcs -Wno-unknown-sys-name --ignore-unknown-modules --disable-instance-caching --error-limit 0 --ast-json <临时文件> --ast-json-source-info --ast-json-detailed-types`，每个 FSDB 顶层 scope 加一个 `--ast-json-scope <top>`。`-ntb_opts uvm*` 且设了 `FSDBQ_UVM`（含 `uvm_pkg.sv` 的目录）时，在源文件前加 `+incdir+$FSDBQ_UVM $FSDBQ_UVM/uvm_pkg.sv`；没设就不加（UVM 报错不影响 RTL）。
2. **slang 可执行文件**：`FSDBQ_SLANG`，否则 PATH 上的 `slang`，否则 `~/.local/bin/slang`。
3. **索引内容**（AST 读完即丢，只留这些）：
   - 每个实例层次信号的全名（Variable/Net，在模块实例、generate 块、接口实例里，不在过程块、函数、类、包里）。命名：生成块 `g[i]`，没有名字的 generate 块用 slang 给的 `genblkN`，实例数组 `u[i]`。
   - 语句表：每条驱动或负载语句的 kind（data/ctrl/port）、file:line（绝对路径，输出时照旧转相对）、单行文本（源码原文；跨行时取首行加 ` ...`；if/case 写成 `if (<条件>) ...`、`case (<表达式>) ...`）、读到的信号、写到的信号、是否非阻塞赋值、所在过程块的种类（always_ff/always_comb/always/initial/assign）。
   - 驱动：连续赋值、过程块里的赋值（含 `initial`、`x++`、for 循环初值）、带初值的 net；包住它的 if/case 是 ctrl 行（读条件里的信号）；`#N` 延迟是没有读的 ctrl 行（和 KDB 一样）。`if` 条件带常量值（JSON 的 `constant`）时只走成立的那一支。
   - 负载：读信号的语句（data）、条件语句本身（data，没有目标，和 KDB 一样）、受条件或时钟事件控制的赋值（ctrl）、任务和函数调用的参数、while/do 循环条件。
   - 端口：每个实例连接的端口名、方向、内部端口全名、外部表达式里的信号全名。输出端口的外部表达式在 JSON 里是 `Assignment`，取它的左边。
4. **读信号的写法和 KDB 一致**，因为下游（`resolve_read`、`_window_reads`、`_static_name`）按这种写法解析：整个信号写全名；部分选择和数组下标写成 `全名[源码里的选择文本]`，如 `fixture.p1[1:0]`、`fixture.arr[idx]`（下标里的标识符保持源码原样，`resolve_read` 会按作用域补全）；结构体成员能从 detailed types 算出位段时写成 `全名[hi:lo]`（KDB 的写法），否则写整个信号。
5. **穿过端口**：查询结果和 KDB 一样把端口展开：drivers 里有一条 port 行（读的是端口另一侧的全名），后面接着另一侧的驱动行，递归，防环。
6. **缓存**：`${FSDBQ_CACHE:-~/.cache/fsdbq}/slang/<sha1(daidir 真实路径 + 顶层列表 + slang 版本)>.json`，存索引和戳记（`vcs_rebuild` 的 mtime、所有源文件的 mtime、slang 版本）。戳记不变就直接读缓存；后台进程里再按同样的戳记缓存在内存（和现在的 `_KDB` 一样）。
7. **源文件改过**：某个源文件的 mtime 晚于 `vcs_rebuild` 时，输出一次 `# note: <file> changed after the compile; file:line may not match the simulation`。
8. **slang 报错**：不因为报错就放弃（UVM 报错很常见）；只在要查的信号不在索引里、且 slang 有报错时，`# note:` 给出报错数和第一条。

### fsdb_tool.py

- 新增"设计库"一层：`load_design(a)` 返回一个对象，提供 `drivers(name)`、`loads(name)`（行格式与现在 `stmt_rows` 的输出相同：`[kind, file:line, statement, reads]`）和 `ports(inst)`（HighConn 全名 → LowConn 全名）。slang 和 KDB 各一个实现，现有调用 `lang.trace_driver2` / `trace_load2` / `lang_l0` 的地方（`_stmt_cmd`、`cmd_xtrace`、`_drv_info`、`_through_ports`、`cmd_fanin`、`_dut_map`）改为通过它。
- 选择：`FSDBQ_ENGINE=auto`（默认，先 slang，不行再 KDB，退回时输出 `# note: slang unavailable (<原因>); using the KDB`）、`slang`（不退回）、`kdb`（现在的行为）。两者都不可用：退出码 3，消息写出两边各自的原因。
- `_drv_info` 判断寄存器时，slang 实现直接用"非阻塞赋值或 always_ff"，不靠文本里的 `<=`。
- 查询名带元素下标或位段时（`regs[16]`、`cnt[3:0]`），按基名查（和现在的 `_vec_base` 一致）。
- `NO_DRV_HINT` 保留，但措辞不再假定是接口信号的问题（slang 能追接口）。
- 退出码 3 的描述从 "KDB is unavailable" 改成 "design database unavailable"（`fsdbq_core.py`）。

### 文档

- fsdb-tool `SKILL.md`：追溯命令读 daidir 的 `vcs_rebuild`、用 slang，不需要 `-kdb`；KDB 可选（`FSDBQ_ENGINE`）；与 KDB 的三处有意差异；`FSDBQ_SLANG`、`FSDBQ_UVM`、`FSDBQ_CACHE`。
- debugging-with-waveforms：`preparing-dumps.md` 第 1 步去掉 `-kdb`；`xprop.md` 第 3 步 `SOURCE?` 的说明按新行为改。
- mapping-checker-signals：`review-mode.md` 里"退出码 3 → 静态追溯"的说明、`env-toml.md` 里"加 `-kdb`"的要求。
- fsdb-class-objects `SKILL.md`：通用方式去掉 `-kdb`（测试数据就是不带 `-kdb` 编出来的）；`UVM_VERDI_COMPWAVE` 那条在 THU 上验证后再定。
- 仓库 `README.md` 依赖一节：fsdbq 的追溯需要 slang（或 KDB）。

### 安装

- `install-tools.sh`、fsdb-tool `sync.sh`：多拷 `slang_db.py`、`vcs-compat.f`。

### lint.py

- `SLANG_DEFAULT` 改成查找：`CHKGEN_SLANG`，否则 PATH 上的 `slang`，否则 `~/.local/bin/slang`，最后才是原来的本机路径；`tests/` 里的默认值同样处理。

## 验证

- **本机单元测试** `test_slang_db.py`（需要 slang，没有就 skip）：一个专门的小设计，覆盖端口穿越、接口接在输出端口上、存储器读写、generate 数组和没有名字的 generate 块、bind、case、常量死分支、`x++`、for 循环、结构体成员、任务调用、`initial`、`#N`；断言每个信号的 drivers/loads 行。命令拼接、缓存命中与失效、源文件改过的提示各有测试。THU 上用 `/usr/bin/python3`（3.6）再跑一遍。
- **THU 集成** `test_fsdb_tool.sh`：默认（slang）跑全部现有用例，按有意差异更新期望（`fif.v` 现在有驱动）；追溯部分再用 `FSDBQ_ENGINE=kdb` 跑一遍，保住 KDB 路径；加一个 daidir 没有 KDB 的用例（只有 `vcs_rebuild`）证明不再需要 `-kdb`。
- **一致性**：把对比脚本收进仓库作为一个需要显式开启的 THU 测试，在 8 个设计上要求"解释不了"为 0（死分支和左边下标按有意差异归类）。

## 留给实现者

- 生成块数组元素的下标从 JSON 的哪个字段取（`constructIndex` 是否就是 genvar 的值；起点不为 0、递减的循环要测）。
- 结构体成员位段的计算细节。
- 缓存文件的格式。
- 每个 `# note:` 的确切措辞。

## 实现中的调整（2026-12-13）

- **左边的下标**：写数组元素时的下标（`mem[wr_ptr] <= d` 的 `wr_ptr`）算作这次写的 **ctrl** 读，不算数据读。作为数据读时它会出现在 timeline 的 `inputs@produce` 里，path 也会把指针逻辑当成数据级；作为 ctrl 读，xtrace 仍然顺着它追 X。
- **初值**：`wire w = e;` 是驱动；变量声明的初值（`logic p0 = 8'h11;`）不是（KDB 也不算，算了会让 timeline 的 src 行多出一个行号）。
- **条件运算符的读顺序**：先两个数据分支，再条件，和 KDB 一致（timeline 在同时产生的输入里取第一个）。
- **结构体成员**：加了 `--ast-json-scope` 后包里的类型只剩引用，算不出位段，读写成整个信号。
- **常量条件**：被剪掉的除了分支里的语句，还有这条 if 本身的行。
- **errors 的 `dut_via`**：写出给出端口映射的引擎（`slang` 或 `kdb`）。
- **UVM**：没有 `FSDBQ_UVM` 时，TB 里用 UVM 宏写的语句（检查器里的 `` `uvm_error ``）不在索引里，loads 会少这些行；DUT 不受影响。一致性测试设了 `FSDBQ_UVM`，8 个设计 1783 个信号没有解释不了的差异。
- **objq**：在 THU 上验证，`UVM_VERDI_COMPWAVE` 和 `$fsdbDumpClassObjectByFile` 两种 dump 都不需要 `-kdb`（VCS 在 `-lca -debug_access+all` 下本来就写 `simv.kdb`），文档两处都去掉了。
- **审查后的修复**（全分支审查，opus）：
  - modport 访问（`b.valid`，`b` 是 `bus_if.mst` 端口）解析到接口里真正的信号；
  - 命名块里的局部变量记在块名下（`top.blk.tmp`），不再冒充模块级信号；没有名字的块里的局部变量不进索引；
  - vcs 命令行只取 slang 需要的部分（源文件、`-f`/`-F`、`-y`/`-v`、`+incdir+`、`+define+`、`+libext+`、`-timescale=`、`-top`），其余选项按 vcs-compat.f 的参数个数丢掉，`+lint=…`、`-debug_access` 这类不再让 slang 失败；
  - 缓存戳记加上索引格式号 `FORMAT`、`FSDBQ_UVM`、vcs-compat.f；文件列表来自 slang 的 `--Mall`（include 文件也算）；缓存目录不可写时照常建索引；
  - 常量位选写成数值（`x[W-1:0]` → `x[3:0]`）；`force`/过程 `assign` 是驱动；变量声明的初值在它是唯一驱动时算驱动；端口接常量时有一条没有读的 port 行；二维实例数组；
  - 源码按字节列切片、按 UTF-8 解码，非 ASCII 字符写成 `\uXXXX`，C 语言环境下也不出错；
  - 同一条命令里 slang 索引里没有的名字（VHDL、加密、没编进来的模块）：`# note: <name> is not in slang's index (…)`，有 KDB 时这个名字改由 KDB 回答；
  - 编译晚于 FSDB 时提示 `<daidir> was compiled after <fsdb> was written`；改过的源文件合成一条提示；
  - 后台进程里 slang 失败会记住（直到重新编译），不再每条命令重跑；建索引时的任何异常都按 slang 不可用处理（退回 KDB）；
  - 大设计：去重改用集合（2 万个寄存器共用一个时钟，从 21 s 降到约 2 s）。
