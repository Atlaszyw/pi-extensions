# slang 第二批：rtlq（不需要仿真的 RTL 查询）与三处接入（设计）

日期：2026-12-13 · 范围：`dv-debug/skills/fsdb-tool`（slang_db 新入口、新工具 rtlq）、`dv-debug/skills/generating-behavior-checkers`（第 2 阶段 lint）、`dv-debug/skills/mapping-checker-signals`（映射指南）、`dv-vp/skills/vplan-tools`（scan-rtl）、`dv-rampup`（换掉 pyslang）

## 为什么做

用户的要求："只要能通过 slang 进行效率提升的修改就做"。第一批做的是有 FSDB 和 daidir 的场景。这一批面向**只有 RTL、还没有仿真**的三处。它们今天都靠 grep 或者跑不起来的工具：

- **dv-rampup**：`reference/pyslang-usage.md` 有 150 行 pyslang 片段，但 THU 和本机都没装 pyslang。agent 实际上是用 grep 和眼睛去数端口、信号、always 块和状态机。
- **检查器第 2 阶段（mapping-checker-signals）**：
  - 找信号靠 grep。
  - `lint --stage=2` 只检查 Evidence 的 `file:line` 是否存在。Signal 在 Scope 里是否存在、Width 是否与声明一致、Evidence 那一行是否与该信号有关，都要到第 3 阶段编译、smoke 甚至分诊时才暴露，暴露时已被判成"checker 写错"。
  - 实测：mini_hub 夹具里的 signal_map 就有错误，Scope 写了模块名，Evidence 行号错了一行，现有 lint 都放过了。
- **dv-vp `scan-rtl`**：7 类全是 grep。`fsm` 命中任何 `_d =`，`uninit-q` 命中任何 `_q`，`cdc` 只能匹配信号名和注释。survey 的模块和时钟清单也来自正则。

"效率"指 agent 少读 RTL、少写一次性脚本、少走错路：一条命令给出编译器认定的事实。

## 做法（用户选定）

- **A，采用：一个共用的 RTL 查询命令 `rtlq`。** 它建在 `slang_db` 上，三处都调用它。dv-vp 和 dv-rampup 各放一份副本，由测试保证副本与原件逐字节一致。
- **B，未采用：三处各接各的 slang。** 要维护三套 AST 解析，原始 `--ast-json` 加 jq 的写法对 agent 又长又容易错。

## 设计

### 1. slang_db：源文件入口与索引扩充（`FORMAT = 10`）

- 新入口 `load_sources(args, cwd, scopes=())`：`args` 是 slang/VCS 风格的源参数，可以是以下几种：
  - HDL 文件；
  - 目录：它下面所有 HDL 文件，排好序，每个含 `.svh`/`.vh` 的目录同时作为 `+incdir+`；
  - `-f`/`-F` 列表、`+incdir+`、`+define+`、`-y`/`-v`、`-timescale=`、`--top`/`-top`；
  - 或者一条完整的编译命令（`vcs …`、`xrun …`、`slang …`）。去掉第一个词后，用现有的 `_filter_vcs` 过滤，过滤前先去掉 `{CHK_F}` 这类花括号占位符。

  这个入口和 daidir 入口用同一个缓存机制：键是 kind、源参数、cwd、scopes、slang；戳记是 slang 读过的每个文件的 mtime（`--Mall`）。`load(daidir, tops)` 不变。
- `scopes` 是 `--ast-json-scope`。scope 是深层路径（如 `tb_top.u_dut`）时，slang 把根实例命名为最后一段，索引必须把父路径补回去，使全名仍是 `tb_top.u_dut.x`。
- 索引新增以下内容：
  - **声明**：信号的类型文本、位宽、声明处 `file:line`；端口还有方向。
  - **实例**：实例全名到模块名和实例化处 `file:line`，以及顶层列表。
  - **参数**：值，加上是 `localparam` 还是可覆盖的、声明处。
  - **枚举**：字面量的编码，供 fsm 显示状态编码。
- **位宽**按下面的规则从类型文本算出：
  - packed 维度相乘：`logic[2:0][3:0]` 是 12；
  - `bit`/`logic`/`reg` 是 1，`byte` 是 8，`shortint` 是 16，`int`/`integer` 是 32，`longint`/`time` 是 64；
  - typedef 沿 `TypeAlias.target` 解析：枚举取 `baseType`，packed 结构体为成员之和，packed 联合为最大成员；
  - 算不出时是 None，显示为 `?`。**宁可显示 `?`，绝不给出错的位宽。**
  - 解包维度另记：`logic[3:0]$[0:7]` 显示为 `4x8`，这是映射指南的写法。

### 2. rtlq（`dv-debug/skills/fsdb-tool/rtlq.py`，Python 3.6 兼容，只用标准库）

```
rtlq <command> [args] <sources...> [--top M] [--scope S] [--cwd D] [--max N]
rtlq <command> [args] --cmd '<编译命令>' [--cwd D] [--scope S]
```

- 位置参数中，像源参数的（HDL 文件、目录、`-f X` 等）归入源，其余是命令参数。
- 名字是全层次名（`top.u_core.x`）。找不到时，依次试"某个顶层 + 名字"，唯一命中就用它，所以 `u_core.x` 也能用。

输出格式与 fsdbq 一致：
- 表头一行加 TSV，空格子为 `-`，没有行时为 `(none)`，超过 `--max` 时为 `... N more`；
- 前面可以有 `# note:` 行，例如 slang 报了多少错误、第一个是什么；
- `file:line` 写成相对 cwd 的路径。

退出码：0 正常；1 用法错误；2 名字不在设计里（stderr 给出同叶名的候选）；3 slang 不可用或没有产出 AST。

| 命令 | 列 | 用途 |
|---|---|---|
| `tree [INST] [--depth N]` | instance module file:line | 层次、模块清单 |
| `ports INST` | port dir width type connected file:line | 端口清单；connected 是父层接的信号 |
| `params INST` | param value kind file:line | 解析后的参数值（含 `$clog2`） |
| `signals INST [--match RE]` | signal kind width writer file:line | 信号目录。kind 取 in/out/inout/var/net；writer 取 `ff@posedge clk`、`comb`、`assign`、`latch`、`port`、`init`、`multi`、`-`（没有驱动） |
| `procs INST` | process kind clock reset writes | always/assign 清单 |
| `drivers SIG` / `loads SIG` | kind file:line statement | 与 fsdbq 相同，沿端口走 |
| `depends SIG FROM [--through-regs]` | step signal file:line statement | SIG 是否依赖 FROM，并给出路径。默认只走组合路径，回答"ready 是否组合依赖 valid" |
| `fsm [INST]` / `fsm REG` | register states reset transitions closed file:line / from to cond file:line | 状态机清单 / 一台状态机的转移 |
| `clocks [INST]` | clock edge registers resets file:line | 时钟域；时钟沿端口上溯到源头 |
| `cdc [INST]` | signal from_clock to_clock read_at sync | 跨时钟域 |
| `uninit [INST]` | register clock reset status file:line | 没有复位值的寄存器 |

**cdc 的定义：**
- 信号 s 由时钟 A 的寄存器进程写；沿组合路径（assign、always_comb、端口）向后，到达读它的时钟进程，该进程的时钟是 B，且 B 的源头不等于 A 的源头，就算一次跨域。
- 时钟源头沿端口行向上追溯，直到不是端口的驱动。由寄存器产生的分频时钟算作不同的域。
- sync 列：读它的寄存器 r1 写作 `r1 <= s`，且 r1 只被同域的 r2 以 `r2 <= r1` 读取时，记为 `2-flop`，否则记为 `-`。

**uninit 的定义：**
- 写在带复位事件的 always_ff 里、但在复位分支里从未被赋值的寄存器，status 为 `not-reset`。
- 复位分支是进程第一个 if 中，复位信号处于有效电平时成立的那一支：negedge 对应 0，posedge 对应 1。求值时认识 `x`、`!x`、`~x`、`x==C`、`x!=C` 及其取反。
- 没有复位事件的 always_ff 写的寄存器，status 为 `no-reset`；这类常是数据通路，有意为之。

### 3. 检查器第 2 阶段 lint（`chklib/lint.py`）

- 索引用 env.toml 的 `build.compile` 建立：cwd 是环境目录，scope 是 `dut_path` 的第一段（tb 顶层）。全名就是 `dut_path.Scope.Signal`，与 fsdbq 一致。
- 找不到 slang、编译命令建不出索引、或者 `dut_path` 不在索引里时，只给一条 `s2/slang-skipped` WARN，说明原因。**这些检查绝不因工具问题报 ERROR。**
- 新增 lint 代码：
  - **`s2/no-signal`（ERROR）**：`dut_path.Scope.Signal`（Signal 去掉位切片）不在设计里。消息带同叶名候选，例如"在 `tb_top.u_dut.u_sched` 有同名信号"。
  - **`s2/width`（ERROR）**：Width 与声明不一致。位切片 `[3]` 为 1，`[a:b]` 为 |a−b|+1；解包数组按 `<元素位宽>x<个数>` 比较。声明位宽算不出时不检查。
  - **`s2/evidence-unrelated`（WARN）**：Evidence 那一行不是该信号的声明、驱动、读取或端口连接（沿端口走）。WARN 而非 ERROR，因为指南允许 Evidence 指向"摊平的那一行"。
- mini_hub 夹具的 signal_map 按事实改正：Scope 为空，Evidence 为真实行号。
- 映射指南第 2 节"找信号"改为先用 rtlq：
  - `rtlq signals <DUT 实例> --match <RE> --cmd …` 找候选，带位宽和 writer；
  - `rtlq drivers`、`rtlq loads` 代替赋值行的 grep；
  - `rtlq ports` 看端口。

  grep 留作 slang 不可用时的退路。第 12 节加入新 lint 代码。

### 4. dv-vp scan-rtl（`vplanlib/scan.py`）

- 新选项 `--engine=auto|slang|grep`，默认 auto，从 `vplan-tools/rtlq/` 的副本导入。
- auto 时 slang 建不出索引，会在 stderr 打一行说明，然后退回 grep。
- 源参数允许 `-f`、`+incdir+`、`+define+`、目录。
- slang 引擎下各类的来源：

  | 类 | 来源 | 每条命中 |
  |---|---|---|
  | `fsm` | `fsm` | 状态寄存器声明行一条（状态数、复位态、转移数），每个转移语句一条 |
  | `param` | `params` | 每个可覆盖参数一条（值、声明行），localparam 也列出并标明 |
  | `uninit-q` | `uninit` | 每个寄存器一条，写明 not-reset 或 no-reset |
  | `cdc` | `cdc` | 每个跨域读一条，写明 from/to 时钟和 sync；另外仍用 grep 匹配 CDC 豁免注释，这是参考文档说最有价值的命中 |
  | `fallback` `error` `timing` | grep | 不变，看的是文字和注释 |

- 输出格式不变，仍是 `<file>:<line>\t<kind>\t<片段>`。slang 引擎下片段是工具写的说明，以 `[slang]` 开头。
- survey 的 EXACT 清单在 slang 引擎下改用 `tree` 的实例和模块、`clocks` 的时钟源头和复位，并加一节 `parameters (overridable)`。PARTIAL 和 archetype hints 不变。

### 5. dv-rampup

- `reference/pyslang-usage.md` 换成 `reference/rtlq-usage.md`。保留原文的结构：何时用工具、何时读 RTL、各 Phase 对应的命令；每节改用 rtlq 命令和真实输出样例。4 个 SKILL.md 的引用随之更新。
- `ramping-up-on-legacy-rtl/SKILL.md` 的前置条件由"pip install pyslang"改为"slang 可执行文件"，并写明 `rtlq` 在 `$RT/rtlq/rtlq.py`。
- pyslang 能做而 rtlq 不做的（任意 AST 遍历）不再提供；需要时直接用 `slang --ast-json`。文档写一行说明。

### 6. 副本

- 原件：`dv-debug/skills/fsdb-tool/{slang_db.py, rtlq.py, vcs-compat.f, rtlq.md}`。
- 副本：`dv-vp/skills/vplan-tools/rtlq/` 和 `dv-rampup/skills/ramping-up-on-legacy-rtl/rtlq/`，各有这 4 个文件。
- `dv-debug/scripts/sync-rtlq.sh` 负责复制；`test_rtlq.py` 检查副本逐字节一致，其他包不在时跳过。
- chkgen 在同一个包里，从 `../fsdb-tool` 导入；平铺安装时从同目录导入。

## 非目标

- 不做语义判断：rtlq 只给编译器事实。Align 是否正确、某信号表达什么概念，仍由 agent 判断。lint 不检查 Align。
- 不为 rtlq 加 MCP 工具：三处调用方都是 skill 内的 bash 调用。
- 不改 fsdbq 的行为：`load(daidir)` 和第一批的接口不变，只扩充索引。

## 留给实现者

- 各命令的具体实现和内部数据结构。
- `[slang]` 片段的措辞。
- rtlq-usage.md 的样例取自哪个夹具。

## 实现中的调整

- **时钟和复位按实例记录（slang_db `FORMAT` 11）。** 原来时钟/复位表的键是进程的源码行，同一模块的多个实例都报第一个实例的时钟（`gl[1].u.q` 报 `gl[0].u.clk`）。rtlq 的 writer、procs、cdc 需要每个实例自己的时钟，所以改为"实例|进程"做键；fsdbq 的 `--clk` 推断、`sva`、`state` 也随之正确。
- **复位极性**：索引另记复位事件的边沿（`reset_edge`），uninit 据此判断哪一支是复位分支（FORMAT 12）。
- **drivers/loads 的列与 fsdbq 相同**（signal kind file:line statement reads/drives），不是计划里的 3 列。
- **短名**：名字在各顶层下都找不到时，还会试唯一的"以 .名字 结尾"的全名，并用 `# note:` 说明解析结果。
- **fsm 的 states 列给状态名列表**，不是计数。
- **cdc 的 signal 列**是另一域那条语句读到的信号（经组合逻辑时是中间信号，如 `a_w`）；时钟和复位自身的读取不算跨域；复位跨域（RDC）不报。
- **rtlq.md 的样例都是真实输出**，`test_rtlq.TestDoc` 逐条重跑核对。
- **编译命令识别**：程序路径存在也算命令（mini_hub 的编译命令就是 `/…/slang --top …`）；判定为"多个词、第一个不是选项也不是 HDL 文件"。
- **mini_hub 夹具的 signal_map 按事实改正**（Scope 为空、Evidence 为第 5/8 行），triage 测试里沿用旧 Scope 的断言同步改正。
- **第 2 阶段派发文档给出 rtlq 路径**，映射 agent 才能运行指南第 2 节的命令。
- **scan-rtl**：grep 版 survey 的 EXACT 时钟清单原来打印的是 `posedge` 而不是时钟名（正则分组取错），一并修正；`--engine=slang` 在 slang 不可用时退出 3（auto 退回 grep）；同一 file:line 的多条 slang 结果合成一行。
- **rtlq-usage.md 不带样例输出**（样例在 rtlq.md，且有测试核对）；test_rampup.sh 检查命令名真实存在、副本能单独运行。
- 原有、与本批无关的测试问题：`dv-vp/skills/vplan-tools/test_schema.sh` 12 条失败（main 上相同）；`dv-rampup/.../test_rampup.sh` 44 条失败（它调用已不存在的 `rampup.csh` 和没有安装的 tcsh）。
