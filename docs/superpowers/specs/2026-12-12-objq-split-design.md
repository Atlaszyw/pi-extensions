# objq：把类对象查询从 fsdbq 拆出来，改成不需要 license（设计）

日期：2026-12-12 · 范围：`dv-debug/skills/fsdb-class-objects`（新工具 objq）、`dv-debug/skills/fsdb-tool`（删掉对象部分）、`dv-debug/mcp/dv_debug_mcp.py`、安装脚本、相关 skill 文档

## 为什么做

类对象字段（UVM component 成员、transaction 字段）是用 `fsdbobj` 读出来的。`fsdbobj` 是一个 C++ 小程序，基于 Synopsys FsdbReader，本身不需要 license。2026-12-12 在 THU（Verdi S-2021.09-SP2-9，`testdata/class_obj/uvm.fsdb`）实测：

| 运行环境 | `fsdbobj index` / `vc` |
|---|---|
| 正常 license（1701@166.111.78.2/.10） | rc=0 |
| `SNPSLMD_LICENSE_FILE=LM_LICENSE_FILE=1@127.0.0.1` | rc=0，输出逐字节与正常时相同 |
| `env -i`（没有 license 变量，也没有 VERDI_HOME） | rc=0，输出相同（靠 rpath 找到库） |
| 对照组：同样的无效 license 下 `FSDBQ_DAEMON=0 fsdbq info` | rc=4，`cannot start NPI` |

strace 也确认 `fsdbobj` 运行期间没有任何 `connect()` 调用。

但现在对象查询都得走 fsdbq：`fsdbq_client.py` 先把命令转给后台进程 `fsdb_tool.py --serve`，后台进程执行任何命令前都会 `npisys.init`（签出 Verdi license）并用 pynpi 打开 FSDB（`fsdb_tool.py:2694-2697`），然后才轮到 `fsdbobj`。在 THU 上用测试 FSDB 实测：

| 环节 | 耗时 |
|---|---|
| 后台进程冷启动（签 license + 初始化 NPI） | 约 10.4 s；空闲 10 分钟后进程退出，下次又要重新付 |
| bash 外壳 + verdi_env.sh + 客户端进程 | 约 70 ms，每次调用都有 |
| 后台进程已在运行时查一个对象字段（已缓存 / 第一次读） | 约 100 ms / 约 150 ms |
| 单独跑一次 `fsdbobj`（index 或 vc） | 20–55 ms |

结论：只查对象时，现在要多等约 10 s 的冷启动，还要白占一个 license（后台进程在空闲的 10 分钟里一直拿着）。这部分开销完全可以省掉。

使用者：在对话里调试的 LLM（通过 MCP 工具），以及直接用命令行的人。

## 目标

- 新增命令行工具 **objq** 和对应的 MCP 工具 **`obj_*`**。对象查询全程不签 license、不加载 pynpi、不启动 fsdbq 后台进程。
- 现有的对象查询能力全部保留，输出约定也和现在一样：时间带单位、值带位宽、TSV 表头、`# note:` 行、`try:` 行、退出码的含义。具体包括：
  - 列出对象；
  - 某个时刻一个对象的全部字段；
  - `value`（包括顺着 handle 找到所指对象、UVM 路径写法）；
  - `changes`、`find`；
  - `sample`（`--clk` 可以是 RTL 时钟，`--when` 中只写对象字段）。
- fsdbq 不再处理对象：遇到对象名或 `objs` 命令时报 exit 1，并给出等价 objq 命令的 `try:` 行。fsdbq 再也不编译、不运行 `fsdbobj`。

## 不做（以及做了就算失败的事）

- **objq 只读对象字段和 `--clk` 指定的那个时钟**（方案 A，见下）。不读任意 RTL 信号，也不支持对象字段和 RTL 信号混在一张表里。
- **`fsdbobj` 暂不常驻**：先在真实的大 FSDB 上量一次读树要多久再决定。但本次设计的进程协议必须留好以后改成常驻的余地。
- 不拆 fsdbq 的其他部分（RTL 查询、KDB 追踪、covq 共用的后台进程都不动），不做自动串联整条流程的引擎。
- objq 的输出**不**接给 `fsdb_rc`：signal.rc 给 Verdi 波形窗口用，里面放的是 RTL 信号。
- **算失败**：objq 任何一条路径会签 license、调用 `npisys` 或 import pynpi；fsdbq 仍会起 `fsdbobj`；fsdbq 对 RTL 信号的行为有任何变化；对象查询的列名变了，导致现有 skill 文档里的示例对不上。

## 约束

- 只用 Python 标准库，兼容 Python 3.6+：THU 不 source `~/.bashrc` 时 `python3` 是 3.6.8，Verdi 自带的 Python 也是 3.6。
- 编译 `fsdbobj` 需要 g++ 和 VERDI_HOME（或 NOVAS_HOME，或 source `~/.bashrc` 后能找到），沿用 `build_fsdbobj.sh`。运行时什么都不需要（见上面 `env -i` 的实测）。
- 两种目录布局都要能用：
  - skills 布局：`dv-debug/skills/<skill>/`；
  - 扁平布局：`scripts/install-tools.sh` 把工具全拷进同一个目录，默认 `~/Tools/fsdb_tool`，MCP 的 `DV_DEBUG_TOOL_DIR` 和 behavior-checker 流程（`envcfg.py:11`）都用它。
- 对象 dump 只支持 VCS，这一点不变。
- FsdbReader 每打开一次 FSDB，就往 `/tmp/fsdb.NNNNN.log` 写一份调试日志。实测 `TMPDIR`、`TURBO_LOG_DIR`、`NO_DUMP_LOGDIR` 都改不了这个位置。现在就是这样，本次接受，不作处理。

## 考虑过的做法

**objq 能读多少 RTL：**

| 方案 | 内容 | 取舍 |
|---|---|---|
| **A（采用）** | 只读对象字段，再加上 `--clk` 指定的 RTL 时钟（只用来找时钟沿） | 改动最小，两个工具的边界清楚。对象要和 DUT 信号对照时，分两次调用：RTL 用 fsdbq，对象用 objq |
| B | 也能读任意 RTL 信号，但只显示原始位值 | 混合查询也不需要 license，但没有枚举名和 struct 字段，和 fsdbq 有重复，同一个信号在两个工具里格式不一样 |
| C | 两边都保留对象支持 | 不破坏现有用法，但两份逻辑要同时维护，也不算真正拆开 |

用户选 A。

**进程模型：**

| 方案 | 内容 | 取舍 |
|---|---|---|
| **S1（采用）** | 一条 objq 命令只起一个 `fsdbobj` 进程，只读一次树：index、读值、时钟都在这一个进程里完成 | 简单。实测小 FSDB 上一次约 50 ms；大 FSDB 上的代价还不知道 |
| S2 | `fsdbobj` 常驻，一直开着 FSDB | 省掉重复读树，但要处理生命周期、FSDB 还在被写、取消和崩溃 |

用户同意先做 S1，S2 量过以后再定。S1 的请求协议要设计成换到 S2 时 objq 的命令代码不用改。

**代码怎么共享：** objq import `fsdbq_core.py`，共用时间解析、值格式化、`When`、`emit`、报错和 `try:` 行这些代码。找 `fsdbq_core.py` 的办法和 covq 找 `fsdbq_client.py` 一样：先找同一目录，再找 `../fsdb-tool`。不拷贝一份。

## 设计

### 命令

```
objq info    FSDB                                          file unit begin end top
objq list    FSDB [--class T] [--grep T] [-b T] [-e T] [--clk C]   object class uvm_path born fields
objq fields  FSDB OBJ @T [--clk C]                         field width value
objq value   FSDB NAME... @T [--clk C]                     signal value
objq changes FSDB NAME... [-b T] [-e T] [@T] [--clk C] [--rel M]
objq find    FSDB NAME (--eq V | --x) [--all] [-b T] [-e T] [@T] [--clk C] [--rel M]
objq sample  FSDB --clk C NAME... [--when EXPR] [--post] [-b T] [-e T] [@T] [--rel M]
```

- 所有命令都接受 `--max`、`--bin`。`@T` 可以写在任意位置，也可以写成 `--at T`。时间写法和 fsdbq 完全一样，包括多项相加（`@2095000ps-1ps`），以及有 `--clk` 时的 `+Ncyc`/`-Ncyc`。
- `list` 等于现在的 `fsdbq objs F`，`fields` 等于现在的 `fsdbq objs F OBJ @T`。拆成两个命令后，MCP 里 `obj_fields` 的 `object` 参数就是一个字符串，不再是"只能填一个的数组"。
- `info` 是新加的：不签 license 也能看到时间单位、dump 起止时间和顶层 scope。
- 表头和列名与 fsdbq 现在一致：`value` 是 `signal value`，`changes`/`find`/`sample` 和 fsdbq 的同名命令一样，`list`/`fields` 和现在的 `objs` 一样。
- 名字写法和现在一样：`my_sb@1`、`pa::item@1`、UVM 路径（`uvm_test_top.env.sb.match_cnt`）、继承字段可写可不写 `super.`。顺着 handle 取值（`my_sb@1.last.addr`）只有 `value` 支持，其他命令遇到 handle 链报 exit 1 并给提示（同现在）。
- `--clk` 必须是 FSDB 里一个 1 位 RTL 信号的完整路径，找不到时报 exit 2。
- 如果 NAME 或 `--when` 里写的是 RTL 信号（名字从某个 RTL 顶层 scope 开始），报 exit 1：`objq reads class object fields only`，并给出 `try:` 行，即对应的 fsdbq 命令。
- `hs` 不做（我的决定：现在只有一个凑数的测试用到它，用对象字段做 valid/ready 没有实际用途）。

退出码沿用 fsdbq 的含义：0 正常（没查到也是 0）；1 命令写错；2 名字不在 FSDB 里（给 `did you mean:`）；3 `fsdbobj` 编译不了或运行不了；4 FSDB 打不开，或内部错误。

### `fsdbobj` 的改动

- **一条命令一个进程，只读一次树**：objq 起一个 `fsdbobj` 进程，在同一个进程里依次发请求、收应答，用完关掉。要支持的请求：
  - `info`：时间单位（`ffrGetScaleUnit`）、起止时间（`ffrGetMinXTag`/`ffrGetMaxXTag` 或 `ffrGetMin/MaxFsdbTag64`）、顶层 scope 列表；
  - `index`：同现在；
  - `vc ID...`：同现在，对象内的字段间接取值，对象外的变量（时钟、静态成员）直接读；
  - 查 RTL 信号：给出完整路径，返回 idcode、类型和位宽，用于 `--clk`。

  这几个接口在 THU 的 `ffrAPI.h` 里都有（2026-12-12 已核对）。
- **不能把所有 RTL 信号名都存在内存里**（大 FSDB 有上百万个信号）。只记要查的那个时钟名，所以时钟名要在读树之前告诉 `fsdbobj`，比如作为启动参数。
- **不能因为拆分让长仿真变慢**。现在 fsdbq 读时钟用的是 pynpi 的游标，只走查询窗口那一段；对象字段的索引也缓存在后台进程里。objq 每次都是新进程，如果每次都把整段历史和整个索引交给 Python 解析，长仿真（时钟有上千万次变化）或对象很多（`+object_level=2`）的 dump 上，`sample -b/-e`、`+Ncyc` 会比现在慢很多，甚至耗尽内存。所以协议从一开始就要满足下面几点（以后改常驻时也不用改 objq 的命令代码）：
  - `vc` 可以带时间窗：返回窗口起点时的值，加上窗口内的变化；
  - 找时钟沿（`sample`、`+Ncyc`、`--rel cyc`）只读需要的那一段，不读整个时钟历史。可以在 `fsdbobj` 里直接数沿，也可以分段读，由实现者定；
  - `index` 可以按对象名、类名过滤，`value`/`changes` 这类只涉及几个对象的命令，不用把整个索引传给 Python；
  - `list` 的 `born` 列由 `fsdbobj` 算（每个字段第一次变化的时间），不把字段的整段历史传给 Python。
- 协议格式（行格式、应答怎么结束、请求的顺序）由实现者定，但要满足：以后改成常驻（S2）时只换进程管理，objq 的命令代码不动。
- 旧的一次性子命令 `index F` / `vc F ID...` 留不留由实现者定（没有别的调用方了）。

### objq 的内部结构

- **`objq`（bash 外壳）**：
  - 选 Python：PATH 里的 python3 版本 ≥3.6 就用它，否则用 Verdi 自带的 Python。可以复用 `verdi_env.sh` 里找 Python 的那部分，但不设 pynpi 的 `PYTHONPATH`，也不碰 license 变量。
  - 记下调用方的 cwd（相对路径据此解析）。
  - 不需要临时 cwd，因为不加载 pynpi，不会写 `npiLog/`。
  - 收到 TERM/HUP/INT 时要转发给子进程并结束 `fsdbobj`（照 fsdbq 外壳的做法），以便 MCP 取消调用时不留孤儿进程。
- **`objq.py`**：
  - 从 `fsdb_tool.py` 搬过来：`ObjIndex`、`ObjHdl`/`ObjVct`、名字解析（`_obj_split`、`uvm_paths`、`resolve_deref`、`_find_obj`、`_obj_fields`）、`ensure_fsdbobj` 和编译目录逻辑、`cmd_objs` 的两半。
  - 时间和时钟相关的逻辑（`times`、`edge_fn`、`rising_edges`、`Rel`、`iter_changes`、`value_at`、`Prober`）现在写在 `fsdb_tool.py` 里，但只用到 VCT 的 `goto_time/goto_first/goto_next/goto_prev/time/value` 这几个方法，`ObjVct` 也实现了同样的方法。**优先移到 `fsdbq_core.py` 两边共用**，fsdbq 传 pynpi 的 VCT，objq 传自己的 VCT。如果移过去会让 fsdbq 的 RTL 测试失败，允许在 objq 里保留一份，但要在代码里注明是从哪里来的。
  - `Sig` 现在引用了 pynpi 的 `waveform.VctFormat_e`，objq 要用自己的轻量版本。
- **`fsdbq_core.py` 的改动**：
  - `parse_argv`/`extract_at` 现在写死了 fsdbq 的 `build_parser`，要改成接收一个 parser 参数，fsdbq 的行为不变；
  - 删掉 `objs` 在 parser、`COLS`、`USAGE`、`USES`、`EXAMPLES` 里的条目；
  - `EXIT_DOC` 里 exit 3 的说明改成只指 KDB。
- **文件放哪里**：`dv-debug/skills/fsdb-class-objects/`，包括 `objq`、`objq.py`、`fsdbobj.cpp`、`build_fsdbobj.sh`、测试，以及从 `fsdb-tool/testdata/` 移过来的 `testdata/class_obj/`。
- **编译目录**：先 `<objq 所在目录>/build/<hash>`，不可写时用 `${XDG_CACHE_HOME:-~/.cache}/objq/<同一个 hash>`。hash 取 `VERDI_HOME` 加上 `fsdbobj.cpp`、`build_fsdbobj.sh` 两个文件内容的 sha1 前 12 位：源码一变就换目录，保留 mtime 的拷贝（`rsync -a`、`cp -p`）也不会让旧的二进制被当成新的（2026-12-13 终审修正）。
- **环境变量改名**：`FSDBQ_BUILDDIR` 改为 `OBJQ_BUILDDIR`，`FSDBQ_DEBUG` 改为 `OBJQ_DEBUG`（打印编译器输出），`FSDBQ_CXX` 改为 `OBJQ_CXX`（编译器，`build_fsdbobj.sh` 读它）。fsdbq 原来的 `build/` 目录和 `~/.cache/fsdbq/` 不用清理。

### fsdbq 的变化

- **删掉**：
  - `objs` 命令；
  - 对象名解析（`resolve_obj`、`is_deref`、`resolve_deref`、`obj_field_names`）；
  - `fsdbobj` 的编译和调用；
  - `ObjUnavailable`、`_OBJ`、`_OBJ_DOWN`；
  - `_goto_or_born` 里对象专用的分支；
  - `reject_obj`；
  - `Session.stop` 里清理 `_OBJ` 的那一行。
- **迁移提示**（参照 `rc_migration` 的做法）：
  - `fsdbq objs …` 报 exit 1：`class objects moved to objq`，给出 `try: objq list F` 或 `try: objq fields F OBJ @T`；
  - 名字形如 `<x>@<n>.` 或 `<pkg>::<x>@<n>.` 时，报 exit 1，给出等价的 objq 命令；
  - FSDB 里有 `$object_root`、名字又不是从 RTL 顶层 scope 开始时（可能是 UVM 路径），仍然报 exit 2，另加一条 `# note:`：如果这是类对象字段，用 objq。

  这些判断只用 pynpi 已经拿到的顶层 scope 列表，不起 `fsdbobj`。前两种只看名字就能判断，要在签 license 之前（解析参数时）就报出来，直接运行模式下也不用白等冷启动。

### MCP

- 新增工具族 `objq`：
  - `SRC["objq"] = skills/fsdb-class-objects`，`tool_path` 支持它；
  - 从 `objq.build_parser` 生成 `obj_info`、`obj_list`、`obj_fields`、`obj_value`、`obj_changes`、`obj_find`、`obj_sample`，都标为只读；
  - 补上 `DESCRIBE` 和 `EXIT_MEANING["objq"]`；
  - 不保存输出（不进 `SAVED`）。
- 删掉 `fsdb_objs`。
- `INSTRUCTIONS` 和 `extensions/mcp.ts` 的说明里加上 `obj_*`：类对象查询，不需要 license。
- `mcp/executables` 加 `skills/fsdb-class-objects/objq`。

### 安装、同步、文档

- `scripts/install-tools.sh`：把 `objq`、`objq.py`、`fsdbobj.cpp`、`build_fsdbobj.sh` 拷进扁平目录（`fsdbq_core.py` 本来就会拷）；从 fsdb-tool 的拷贝清单里去掉 `fsdbobj` 相关文件；chmod 清单相应调整。
- `fsdb-tool/sync.sh` 去掉 `fsdbobj` 相关文件；`fsdb-class-objects` 加一个 `sync.sh`，同样推到 THU 的开发目录。
- `fsdb-class-objects/SKILL.md` 改成用 objq / `obj_*` 来写，并写明不需要 license。打开 dump 的方法、限制、UCLI 兜底这几部分保留。
- `fsdb-tool/SKILL.md`："类变量的值"那一行改为指向 fsdb-class-objects；exit 3 只表示 KDB。
- `test_skill_docs.py`：
  - `COLUMN_REFS` 里 `born` 改为对照 objq 的列定义；
  - `MUST_SAY` 按新文档调整；
  - `STALE` 加入 `fsdbq objs`、`fsdb_objs`、`FSDBQ_BUILDDIR`。
- 仓库根目录 `README.md` 第 38 行的依赖说明：fsdb-class-objects 需要 g++ 和 Verdi 的 FsdbReader，不需要 license。

### 测试

- **`fsdb-class-objects/test_objq.sh`（在 THU 上跑）**：
  - 把 `test_fsdb_tool.sh` 里的对象用例全部搬过来改写，包括：值、包名限定、继承字段、handle、null、`changes`/`find`/`sample`/`--when`、同名歧义、拼错时的近似名、编译失败返回 3、并发首次编译、工具目录不可写时编到缓存目录、handle 链在非 `value` 命令里报错、`list`/`fields`/UVM 路径、在只有 RTL 的 FSDB 上 `list` 输出 `(none)`、在 3000 个对象的 `many.fsdb` 上的性能。
  - 新增：
    - **整套测试在 `SNPSLMD_LICENSE_FILE=LM_LICENSE_FILE=1@127.0.0.1` 下也要全部通过**；
    - 用一个记录调用的假 `fsdbobj` 包装，确认一条 objq 命令只起一个 `fsdbobj` 进程；
    - 把 RTL 名字传给 objq 时报 exit 1，并带 fsdbq 的 `try:` 行；
    - `--clk` 用 RTL 时钟，以及 `+Ncyc` 时间写法。
- **大 fixture（在 THU 上生成，不提交，只提交生成脚本）**：THU 上没有现成的大 FSDB（2026-12-12 查过，家目录里没有超过 20MB 的），所以在 `testdata/class_obj/gen.sh` 里加两个：
  - 长仿真：和 `uvm.fsdb` 结构相同，但时钟跑 1000 万个周期以上；另外再生成一个短 10 倍的作对照；
  - 对象多：10 万个以上的 transaction 对象。
- **`test_fsdb_tool.sh`**：
  - 删掉对象用例；
  - 新增迁移提示的用例（`objs`、`my_sb@1.x`、`pa::item@1.v` 报 exit 1 并带 objq 的 `try:`）；
  - 新增"fsdbq 从不起 `fsdbobj`"：设一个不存在的编译器，确认对象 FSDB 上的任何 fsdbq 命令都不会建出编译目录。
- **单元测试**：
  - `test_fsdbq_core.py` 随 `objs` 删除和 `parse_argv` 的参数化一起更新；
  - objq 新增不依赖 Verdi 的单元测试，覆盖参数解析、名字解析、协议解析。
- **MCP**：`test_dv_debug_mcp.py` 的工具数改为 34（28 − 1 + 7）；`test_every_parameter` 要覆盖 objq 工具族；检查 `obj_fields` 的 `object` 是字符串。

### 验收

1. THU 上用无效 license 环境，`test_objq.sh` 全部通过。
2. `test_fsdb_tool.sh`、`test_fsdbq_core.py`、`test_skill_docs.py`、`test_dv_debug_mcp.py` 全部通过。
3. `fsdbobj` 已经编好时，在 `uvm.fsdb` 上第一次 objq 调用的耗时小于 1 s（现在是约 10.4 s 冷启动加上查询）。实测数字写进提交说明。
4. 在 3000 个对象的 `many.fsdb` 上，`objq list --class pkt --max 5` 和 `objq value … pkt@2999.addr` 都在 1 s 内完成。
5. 长仿真 fixture 上，100 个时钟周期窗口的 `sample`/`changes`，以及 `value @T+5cyc`：仿真长度增加 10 倍时，耗时增加不超过 2 倍。也就是说，耗时不能随仿真长度线性增长。
6. 对象多的 fixture 上，把 `list` 和单个对象的 `value` 的实测耗时写进提交说明，作为以后决定要不要做常驻（S2）的依据。这一项不设门槛：读树的时间本来就和对象数成正比，S1 省不掉。

## 留给实现者

- `fsdbobj` 的请求协议细节（满足上面的三条要求即可）。
- 旧的一次性子命令留不留。
- `--clk` 找不到时要不要给近似名、怎么给。
- 时间和时钟的共用代码移到 core 还是在 objq 里留一份（倾向移到 core）。
- 迁移提示和报错的具体措辞。

## 我替用户做的决定（请过目）

- 工具名用 `objq`，MCP 工具用 `obj_*`；把 `objs` 拆成 `list` 和 `fields` 两个命令；新增 `info`；不做 `hs`；`value`/`fields`/`list` 也接受 `--clk`（这样 `@T+5cyc` 照样能用）。
- 长仿真上不能变慢：协议一开始就支持按时间窗读、只读需要的那段时钟、按名字过滤索引（理由见"`fsdbobj` 的改动"）。验收用相对标准（仿真长 10 倍，耗时不超过 2 倍），不设绝对秒数，因为还不知道你们实际的 FSDB 有多大。
- 代码放在 `skills/fsdb-class-objects/` 下，`testdata/class_obj/` 一起移过去。
- 环境变量改名为 `OBJQ_BUILDDIR`、`OBJQ_DEBUG`、`OBJQ_CXX`，旧名字不保留兼容。
- objq 的输出不接给 `fsdb_rc`。
- UVM 路径在 fsdbq 里找不到时仍报 exit 2，只加一条提示，不报 exit 1（fsdbq 判断不了这个名字是不是对象）。
