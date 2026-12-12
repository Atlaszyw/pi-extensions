# objq：类对象查询从 fsdbq 拆出、不需要 license Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增不签 license 的类对象查询工具 objq（命令行 + MCP `obj_*`），fsdbq 去掉对象支持，改为提示用户换用 objq。

**Architecture:**
- **fsdbobj：** 增加 `serve` 模式。一条 objq 命令只起一个 fsdbobj 进程，只读一次树，通过 stdin/stdout 上的行协议应答多个请求。值按时间窗读取，时钟沿在 C++ 里数，不把整段历史交给 Python。
- **objq.py：** 复用 `fsdbq_core.py`，用到参数解析、时间、格式化、报错、`times`/`Rel`。
- **fsdbq：** 只保留 RTL 部分。遇到对象名时，在签 license 之前给出迁移提示。
- **执行顺序：** 先让 objq 完整可用，再删掉 fsdbq 里的对象代码。这样每个任务结束时测试都能通过。

**Tech Stack:**
- Python 3.6+ 标准库（THU 的 `/usr/bin/python3` 是 3.6.8，Verdi 自带的也是 3.6）；
- C++，编译时链 Verdi S-2021.09-SP2-9 的 FsdbReader（`$VERDI_HOME/share/FsdbReader`）；
- bash（THU 集成测试）；
- VCS（生成大 fixture）。

**Spec:** `docs/superpowers/specs/2026-12-12-objq-split-design.md`

## Global Constraints

- **Python 3.6 兼容：**
  - 不用 dataclasses、海象运算符；
  - `subprocess.run` 不用 `capture_output=`/`text=`；
  - 只用标准库。
- **objq 必须完全不碰 license：**
  - `objq`、`objq.py`、`fsdbobj_client.py` 里不得出现 `pynpi`、`npisys`，也不得 import `fsdb_tool`；
  - objq 的外壳不 source `verdi_env.sh` 的 license 部分，也不设 `SNPSLMD_LICENSE_FILE`/`LM_LICENSE_FILE`。
- **退出码：**
  - objq：0 正常（没查到也是 0）；1 命令写错；2 名字不在 FSDB 里；3 fsdbobj 编译或运行不了；4 FSDB 打不开或内部错误。
  - fsdbq 的 3 从此只表示 KDB 不可用。
- **输出约定与 fsdbq 相同：**
  - TSV 带表头；
  - 时间带单位（`25000ps`），值带位宽（`32'h00000002`）；
  - 空格子打印 `-`，没有行打印 `(none)` 或 `(none in <b>..<e>)`；
  - 提示写成表头之前的 `# note:` 行，报错写到 stderr，以 `objq <cmd>: error:` 开头，`try:` 行是可以直接运行的完整命令。
- **列名与现在相同：**
  - `value`：`signal value`；
  - `changes`/`find`/`sample`：与 fsdbq 同名命令一致；
  - `list`：`object class uvm_path born fields`；
  - `fields`：`field width value`。
- **环境变量：** `OBJQ_BUILDDIR`、`OBJQ_DEBUG`、`OBJQ_CXX`、`OBJQ_PYTHON`，以及测试用的 `OBJQ_HELPER`（直接用这个可执行文件，不编译）。不保留 `FSDBQ_BUILDDIR` 这些旧名字的兼容。
- **两种布局都要能用：**
  - skills 布局：`dv-debug/skills/fsdb-class-objects/`，`fsdbq_core.py` 在 `../fsdb-tool/`；
  - 扁平布局：`install-tools.sh` 的目标目录，所有文件在同一层。

  objq 先找同目录，再找 `../fsdb-tool`。
- **工具输出的文字用英文**，与现有输出一致。
- **测试分两地：**
  - 只有 THU 有 Verdi 和 g++，FsdbReader 相关测试都在 THU 跑；
  - 本机只跑纯 Python 测试。
- **THU 用法：**
  - 多行命令用 heredoc 加 `ssh THU 'bash -s'`，输出过滤 `grep -vE "WARNING|store now|need to be upgraded"`；
  - 收尾时清掉自己起的进程和临时文件，大 fixture 例外（见 Task 3）。
- **本次执行用的 THU 目录：** 一律设 `TDIR=Tools/fsdb_tool_objq`（各 `run_tests.sh`/`sync.sh` 都读 `TDIR`），以免和其他 worktree 共用 `~/Tools/fsdb_tool_dev`。文中出现的 `~/Tools/fsdb_tool_dev`（包括大 fixture 目录 `~/Tools/fsdb_tool_dev/big`），执行时都换成 `~/Tools/fsdb_tool_objq`。脚本里 `TDIR` 的默认值仍写 `Tools/fsdb_tool_dev`。
- **MCP 工具数：** 撰写时是 28 个。如果 covq remap 计划（`docs/superpowers/plans/2026-12-09-covq-el-dropped-entries.md`）已经先合入，基数就是 29。各任务里的数字一律写成"执行时的实际基数加减"。

## Review Focus

1. **调用被取消**（MCP 取消，objq 收到 SIGTERM/SIGHUP/SIGINT，而 fsdbobj 还在忙）：fsdbobj 进程必须一起结束，不留孤儿。测试放在 Task 5（本机，用假的慢 helper）。
2. **FSDB 路径是相对路径（MCP 传 `cwd`），或路径里有空格：** 照常能用。测试放在 Task 5（THU）。
3. **字符串字段里有 tab、换行或反斜杠：** 每个值仍占 TSV 的一行，显示成 `\t`、`\n`、`\\`。测试放在 Task 5（本机，假 helper）。
4. **`--clk` 写成对象字段、多位信号或不存在的信号：** 分别报 exit 1、exit 1、exit 2，提示要说清原因。测试放在 Task 6。
5. **在没有对象的纯 RTL FSDB 上用 objq：**
   - `list` 打印表头和 `(none)`；
   - `value my_sb@1.x` 报 exit 2 `object not found: my_sb@1 (no class objects)`；
   - 只起一个 helper。

   测试放在 Task 5（THU）。

---

## File Structure

| 文件 | 职责 |
|---|---|
| `dv-debug/skills/fsdb-tool/fsdbq_core.py` | 参数解析、报错可以指定工具名和 parser；新增共用的 `Times`/`times`/`Rel`/`window_rel`/`need_*`/`anchor_comment`/`window_note`/`tick`；新增 `obj_migration`；删掉 `objs` |
| `dv-debug/skills/fsdb-tool/fsdb_tool.py` | 改用 core 的时间代码，时钟沿由 `NpiEdges` 提供；删掉全部对象代码；在 `_run` 里加迁移检查 |
| `dv-debug/skills/fsdb-class-objects/fsdbobj.cpp` | 从 fsdb-tool 移过来；新增 `serve` 模式和协议，删掉一次性的 `index`/`vc` 子命令 |
| `dv-debug/skills/fsdb-class-objects/build_fsdbobj.sh` | 从 fsdb-tool 移过来；编译器变量改为 `OBJQ_CXX` |
| `dv-debug/skills/fsdb-class-objects/fsdbobj_client.py` | 编译和定位 fsdbobj，起 `serve` 进程，按协议收发，报错分类 |
| `dv-debug/skills/fsdb-class-objects/objq.py` | 命令行：parser、命令实现、名字解析、`main` |
| `dv-debug/skills/fsdb-class-objects/objq` | bash 外壳：选 Python，转发 TERM/HUP/INT |
| `dv-debug/skills/fsdb-class-objects/test_objq_unit.py` | 本机单元测试，用假 helper（`fake_fsdbobj.py`） |
| `dv-debug/skills/fsdb-class-objects/fake_fsdbobj.py` | 按协议应答的假 helper，数据从一个 JSON 文件读 |
| `dv-debug/skills/fsdb-class-objects/test_objq.sh` | THU 集成测试，覆盖 helper 协议和 objq 命令 |
| `dv-debug/skills/fsdb-class-objects/testdata/class_obj/` | 从 fsdb-tool 移过来；新增 `big.sv`、`big.config`、`gen_big.sh` |
| `dv-debug/skills/fsdb-class-objects/sync.sh`、`run_tests.sh` | 推到 THU 的 `~/Tools/fsdb_tool_dev`（与 fsdbq 共用的扁平开发目录），跑测试 |
| `dv-debug/skills/fsdb-class-objects/SKILL.md` | 改写为 objq / `obj_*` 的用法 |
| `dv-debug/skills/fsdb-tool/SKILL.md`、`test_skill_docs.py`、`test_fsdbq_core.py`、`test_fsdb_tool.sh`、`sync.sh`、`run_tests.sh` | 随上面的改动更新 |
| `dv-debug/mcp/dv_debug_mcp.py`、`test_dv_debug_mcp.py`、`mcp/executables`、`extensions/mcp.ts` | 新增 objq 工具族，删掉 `fsdb_objs` |
| `dv-debug/scripts/install-tools.sh`、`README.md`、`docs/deploy.md` | 安装清单、工具数、依赖说明 |

执行前注意：仓库的 `main` 上有与本计划无关的未提交改动，例如 `docs/dv-extensions.md`。请在新的 worktree 或分支里执行（superpowers:using-git-worktrees），只提交本计划涉及的文件。spec 和本计划在 Task 1 一并提交。

## fsdbobj 协议（Task 3 实现，Task 4 使用）

启动：`fsdbobj serve FSDB [--sig NAME]...`。打开 FSDB，读一次树（树回调里只记下 `--sig` 给出的那几个 RTL 变量），然后循环：每次从 stdin 读一行请求，往 stdout 写应答。stdin 读到 EOF 就退出，返回 0。

- FSDB 打不开：stderr 输出 `fsdbobj: cannot open <path>`，退出码 1。
- 用法写错：退出码 2。

请求一行，各字段用 TAB 分隔。应答是若干行（字段用 TAB 分隔），最后一行是单独的一个 `.`。请求出错时，应答是 `!<TAB><message>` 加 `.`，进程继续服务下一条请求。字符串值转义 `\\`、`\t`、`\n`，规则同现在的 `put_escaped`。时间一律是 FSDB 的 tick 整数，即 `(H<<32)|L`。

| 请求 | 应答行 |
|---|---|
| `info` | `unit<TAB><ffrGetScaleUnit 的原样文本>`、`begin<TAB><t>`、`end<TAB><t>`；再按树的顺序，每个顶层 scope 一行 `top<TAB><name>`（包括 `$object_root` 这类以 `$` 开头的） |
| `sig` | 每个 `--sig` 名字一行：`<name><TAB><idcode><TAB><kind><TAB><width>`；FSDB 里没有的写 `<name><TAB>-` |
| `objects<TAB><class 子串或 -><TAB><0或1>` | 每个对象一行：`<object><TAB><class><TAB><nfields><TAB><born>`。只列 class 含该子串的对象。nfields 是该对象不重名的字段个数（同现在 `ObjIndex` 里 `if fld not in fields` 的去重）。第三个字段为 0 时 born 写 `-`；为 1 时，born 取该对象自有字段（idcode 只属于这一个对象，静态成员共用的不算）中最早的一次变化时间，没有变化也写 `-` |
| `index<TAB><object>...` | 列出 FSDB 名字等于给定名字的对象（同名的不同类都会列出），它们的每个字段一行：`<object><TAB><class><TAB><field><TAB><idcode><TAB><kind><TAB><width or ->`，与现在 `fsdbobj index` 的列相同，但没有表头 |
| `uvm` | 字段里同时有 `m_name` 和 `m_parent`（允许带任意层 `super.`）的对象，每个一行：`<object><TAB><class><TAB><m_name 最后一次的值>` |
| `vc<TAB><t0><TAB><t1><TAB><idcode>...` | 对每个 idcode：先输出 t0 时刻生效的那个值（该行的时间是这个值写入的时间，可能早于 t0；t0 之前还没有值就不输出），再输出 (t0, t1] 内的每次变化。行格式 `<idcode><TAB><time><TAB><value>`。必须用 `ffrSetViewWindow` 之类的手段，让内存和耗时只跟窗口大小有关，与整段历史长度无关 |
| `edge<TAB><idcode><TAB><x><TAB><n>` | n>0：严格晚于 x 的第 n 个上升沿（0→1；x→1 不算）；n<0：严格早于 x 的第 \|n\| 个上升沿。找到时应答一行 `<time>`；沿不够时应答 `short<TAB><已找到的个数>`。只读需要的那一段：按时间窗分段往前或往后找，窗口逐步加倍 |
| `rising<TAB><idcode><TAB><b><TAB><e>` | [b, e] 内每个上升沿一行 `<time>`，判定规则同 `edge` |

值的格式同现在的 `fsdbobj vc`：
- 1 字节/位的向量：`01xz` 位串；
- real：`%.17g`；
- 字符串和 handle：转义后的原文；
- 对象内字段：沿用现在 `seen == SEEN_IN_OBJECT` 时的间接取值。

---

### Task 1: core 里的时间和报错代码改成两个工具共用

**Files:**
- Modify: `dv-debug/skills/fsdb-tool/fsdbq_core.py`
- Modify: `dv-debug/skills/fsdb-tool/fsdb_tool.py`：887–1060 行的时间部分、`Rel`、`_window_rel`、`edge_fn`、`rising_edges`、`cmd_sample`、`cmd_hs`，以及其他用到 `times(`/`_clk_sig(` 的地方
- Test: `dv-debug/skills/fsdb-tool/test_fsdbq_core.py`
- Add: spec 与本计划两个文件

**Interfaces:**
- Produces（都在 `fsdbq_core`）：
  - `parse_argv(argv, description=None, build=None)`：`build` 是返回 parser 的函数，默认 `build_parser`；
  - `extract_at(argv, valued=None)`：`valued` 是带值选项的集合，默认取自 `build_parser`；
  - `format_error(err, argv, prog, tool="fsdbq", usage=None)`、`format_internal(argv, ex, tool="fsdbq", usage=None)`：`usage` 是 `{cmd: 用法行}`，默认 `USAGE`；报错前缀是 `"<tool> <cmd>"`；
  - `Times = namedtuple("Times", "anchor b e")`；
  - `tick(f, clk, text, token, anchor=None, edge=None, up=False) -> int`；
  - `times(f, clk, a, edges=None, window=None) -> Times`：`f` 只需有 `min_time()`/`max_time()`；`edges` 有两个方法：`edge(x, n) -> int`（沿不够时抛 `EdgeShort`）和 `rising(b, e) -> [int]`；`window=None` 时按 `"-b" in USES.get(a.cmd, ())` 决定；
  - `class Rel(clk, a, anchor, edges, lo, hi)`，方法 `cols(name)`、`cell(t)`、`tcells(t)` 与现在相同；
  - `window_rel(clk, a, anchor, edges, b, e) -> Rel`；
  - `need_clk(a)`、`need_at(a)`、`anchor_comment(clk, anchor, a, extra="")`、`window_note(a, anchor)`。
- Produces（在 `fsdb_tool.py`）：`class NpiEdges(clk_sig)`，方法 `edge(x, n)`、`rising(b, e)`，函数体就是现在 `edge_fn`/`rising_edges` 的；`_edges(f, a) -> NpiEdges or None`，取代 `_clk_sig`。

- [ ] **Step 1: 写失败的单元测试**，放在 `test_fsdbq_core.py` 新增的 `class TestShared`：

```python
class FakeFile(object):
    def min_time(self): return 0
    def max_time(self): return 100000
class FakeEdges(object):
    E = [5000, 15000, 25000, 35000]
    def edge(self, x, n):
        if n > 0:
            after = [t for t in self.E if t > x]
            if len(after) < n: raise C.EdgeShort(len(after), x, n)
            return after[n - 1]
        before = [t for t in self.E if t < x][::-1]
        if len(before) < -n: raise C.EdgeShort(len(before), x, n)
        return before[-n - 1]
    def rising(self, b, e): return [t for t in self.E if b <= t <= e]

def test_times_cyc_anchor(self):
    clk = C.Clock("1ps")
    a = C.parse_argv(["value", "f", "tb.x", "@5000ps+2cyc", "--clk", "tb.clk"])
    self.assertEqual(C.times(FakeFile(), clk, a, FakeEdges()).anchor, 25000)
def test_rel_cyc(self):
    clk = C.Clock("1ps")
    a = C.parse_argv(["changes", "f", "tb.x", "@25000ps", "--clk", "tb.clk", "-b", "0", "-e", "40ns"])
    r = C.Rel(clk, a, 25000, FakeEdges(), 0, 40000)
    self.assertEqual(r.tcells(5000), ["5000ps", "-2cyc"])
def test_parse_argv_other_parser(self):
    def build(description=None):
        p = C._Parser(prog="objq"); s = p.add_subparsers(dest="cmd")
        sp = s.add_parser("value"); sp.add_argument("fsdb"); sp.add_argument("sigs", nargs="+"); sp.add_argument("--at")
        return p
    a = C.parse_argv(["value", "f", "o@1.x", "@1ns"], build=build)
    self.assertEqual((a.cmd, a.at), ("value", "@1ns"))
def test_format_error_tool(self):
    out = C.format_error(C.QError(1, "x", usage=True), ["list", "f"], "objq", tool="objq", usage={"list": "objq list FSDB"})
    self.assertTrue(out.startswith("objq list: error: x\nusage: objq list FSDB\n"), out)
```

- [ ] **Step 2: 本机运行，确认失败**

Run: `cd dv-debug/skills/fsdb-tool && python3 -m unittest -q test_fsdbq_core`
Expected: 4 个新测试报 `AttributeError`（`times`/`Rel` 尚不存在）或 `TypeError`（`build=` 参数尚不存在）。

- [ ] **Step 3: 实现。**
  - 把 `Times`、`_tick`（改名 `tick`）、`times`、`need_clk`、`need_at`、`anchor_comment`、`window_note`、`Rel`、`_window_rel`（改名 `window_rel`，去掉 `f` 参数）从 `fsdb_tool.py` 搬到 `fsdbq_core.py`。
  - 原来调用 `edge_fn(clk_sig)` 的地方改为 `edges.edge`，原来调用 `rising_edges(clk_sig, ...)` 的地方改为 `edges.rising(...)`。
  - `fsdb_tool.py` 里新增 `NpiEdges`，`cmd_sample`/`cmd_hs`/`timeline` 等用到时钟沿的地方都改用它。
  - `parse_argv`、`extract_at`、`_valued_options`、`format_error`、`format_internal`、`_cmd` 按上面的签名参数化。fsdbq 的调用方不传新参数，所以行为不变。

- [ ] **Step 4: 本机运行，确认通过**

Run: `cd dv-debug/skills/fsdb-tool && python3 -m unittest -q test_fsdbq_core && python3 test_skill_docs.py`
Expected: 两个命令最后一行都是 `OK`。

- [ ] **Step 5: 在 THU 上跑完整的 fsdbq 测试**

Run: `bash dv-debug/skills/fsdb-tool/run_tests.sh`
Expected: 最后一行 `ALL PASS`。已知 `test_fsdb_tool.sh` 偶尔有不稳定的用例；如果有失败，在 `main` 上跑同样的命令对比，只接受 `main` 上也失败的那些。

- [ ] **Step 6: 提交**

```bash
git add dv-debug/skills/fsdb-tool/fsdbq_core.py dv-debug/skills/fsdb-tool/fsdb_tool.py dv-debug/skills/fsdb-tool/test_fsdbq_core.py docs/superpowers/specs/2026-12-12-objq-split-design.md docs/superpowers/plans/2026-12-12-objq-split.md
git commit -m "fsdbq: time/window code and error formatting shared through fsdbq_core (edges as a parameter)"
```

---

### Task 2: fsdbobj 源码和对象 fixture 移到 fsdb-class-objects

fsdbq 仍然调用 fsdbobj，所以这一步只改路径，行为不变。

**Files:**
- Move（git mv）：`fsdb-tool/fsdbobj.cpp`、`fsdb-tool/build_fsdbobj.sh`、`fsdb-tool/testdata/class_obj/` → `fsdb-class-objects/` 下同名位置
- Modify: `fsdb-tool/fsdb_tool.py`：`ensure_fsdbobj`/`_build_dirs` 找源码的目录
- Modify: `fsdb-class-objects/build_fsdbobj.sh`：编译器改为 `${OBJQ_CXX:-${FSDBQ_CXX:-g++}}`；Task 8 去掉 `FSDBQ_CXX`
- Create: `fsdb-class-objects/sync.sh`
- Modify: `fsdb-tool/sync.sh`（去掉 fsdbobj 相关文件）、`fsdb-tool/run_tests.sh`（再加跑 `../fsdb-class-objects/sync.sh`）、`dv-debug/scripts/install-tools.sh`（拷贝路径）

**Interfaces:**
- Produces: `fsdb_tool.py` 里的 `OBJ_SRC_DIR`：`fsdb_tool.py` 同目录里有 `fsdbobj.cpp` 时用同目录（扁平布局），否则用 `../fsdb-class-objects`。编译目录仍是 `<OBJ_SRC_DIR>/build/<hash>`，不可写时用 `~/.cache/fsdbq/<hash>`；Task 8 删掉这段代码。
- Produces: `fsdb-class-objects/sync.sh`：用 `TDIR=${TDIR:-Tools/fsdb_tool_dev}`，把 `objq objq.py fsdbobj_client.py fsdbobj.cpp build_fsdbobj.sh`（存在的才推）和 `testdata/class_obj` 推到 `THU:$TDIR/`，`testdata` 落在 `$TDIR/testdata/class_obj`，最后 `chmod +x` `objq` 和 `build_fsdbobj.sh`。

- [ ] **Step 1: git mv 三项，改 `fsdb_tool.py` 的源码目录和 `build_fsdbobj.sh` 的编译器变量。**
- [ ] **Step 2: 写 `fsdb-class-objects/sync.sh`**，照 `vcs-coverage-tool/sync.sh` 的写法。改 `fsdb-tool/sync.sh`、`fsdb-tool/run_tests.sh`；`install-tools.sh` 改为从 `fsdb-class-objects` 拷 `fsdbobj.cpp`、`build_fsdbobj.sh`。
- [ ] **Step 3: THU 验证**

Run: `bash dv-debug/skills/fsdb-tool/run_tests.sh`
Expected: `ALL PASS`。对象用例从 `$TDIR/testdata/class_obj` 读 fixture，编译目录在 `$TDIR/build/<hash>`。

- [ ] **Step 4: 提交**

```bash
git add -A dv-debug/skills/fsdb-tool dv-debug/skills/fsdb-class-objects dv-debug/scripts/install-tools.sh
git commit -m "fsdb-class-objects: fsdbobj source and class-object fixtures move here; fsdbq builds it from there"
```

---

### Task 3: fsdbobj `serve` 模式，以及大 fixture

**Files:**
- Modify: `dv-debug/skills/fsdb-class-objects/fsdbobj.cpp`：保留一次性的 `index`/`vc` 子命令（fsdbq 还在用），新增 `serve`
- Create: `testdata/class_obj/big.sv`、`big.config`、`gen_big.sh`
- Create: `dv-debug/skills/fsdb-class-objects/test_objq.sh`，本任务先写 helper 一节
- Create: `dv-debug/skills/fsdb-class-objects/run_tests.sh`

**Interfaces:**
- Produces: 本文前面"fsdbobj 协议"一节规定的全部内容。
- Produces: `gen_big.sh OUTDIR`：在 THU 上编译 `big.sv` 一次，跑三次，生成：
  - `OUTDIR/long1.fsdb`：`+CYCLES=1000000`；
  - `OUTDIR/long10.fsdb`：`+CYCLES=10000000`；
  - `OUTDIR/lots.fsdb`：`+CYCLES=100 +OBJS=100000`。

  `big.sv` 的内容：
  - `timescale 1ns/1ps`，`module tb_top`；
  - `clk` 每 5ns 翻转一次；
  - `class ctr; int cnt; endclass`，`cnt` 在每个时钟上升沿加 1；
  - `class pkt; bit [7:0] addr; endclass`，在时刻 0 创建 `+OBJS`（默认 1）个；
  - FSDB 文件名由 `+FSDB=` 指定。

  `big.config` 两行：`*ctr*`、`*pkt*`。大 fixture 放在 `~/Tools/fsdb_tool_dev/big/`，不提交。
- Produces: `test_objq.sh <tooldir> <rtl_fixture_dir> [bigdir]`：`$D/objq`、`$D/build_fsdbobj.sh`、`$D/testdata/class_obj`；纯 RTL 的 FSDB 用 `<rtl_fixture_dir>/fixture.fsdb`；脚本开头 `export SNPSLMD_LICENSE_FILE=1@127.0.0.1 LM_LICENSE_FILE=1@127.0.0.1`。辅助函数 `expect_row`/`expect_exit`/`expect_err`/`try_ok` 抄 `test_fsdb_tool.sh` 的。最后一行输出 `ALL PASS`。
- Produces: `run_tests.sh`：
  - 本机：`test_objq_unit.py` 存在时跑 `python3 -m unittest -q test_objq_unit`（这个文件 Task 4 才建）；
  - 推送：`bash sync.sh` 和 `bash ../fsdb-tool/sync.sh`；
  - THU：`cat test_objq.sh | ssh THU "bash -s -- ~/$TDIR ~/Projects/fsdb_debug_lab/fixture ~/$TDIR/big"`，并检查最后一行是 `ALL PASS`。

- [ ] **Step 1: 在 `test_objq.sh` 写 helper 一节的失败用例。** 用 `$D/build_fsdbobj.sh $OUT/fsdbobj` 编一份，`H="$OUT/fsdbobj serve"`，`U=$CLS/uvm.fsdb`：
  - `printf 'info\n' | $H $U` 的输出含 `unit\t1ps` 和 `top\ttb_top`，最后一行是 `.`；
  - 先记下 `begin`/`end`：用正常 license 跑一次 `fsdbq info $U`，结果填进这条用例；
  - `printf 'objects\t-\t1\n' | $H $U` 含 `my_sb@1\t$unit.my_sb\t25\t0` 和 `my_item@3\t$unit.my_item\t26\t20000`；
  - `printf 'objects\t$unit.my_item\t0\n'` 只有 4 行 `my_item@N`（另加 `.`），born 一列是 `-`。注意不能只写 `my_item`：那样也会匹配 UVM factory 的 registry 对象；
  - `index\tmy_sb@1`：有一行 field 为 `match_cnt`、kind 为 `vec`、width 为 `32`；`last` 的 kind 是 `handle`；
  - `uvm` 含 `my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb`；
  - 设 `ID` 为 match_cnt 的 idcode：
    - `vc\t0\t40000\t$ID` 的时间列依次是 `0 10000 20000 30000 40000`；
    - `vc\t25000\t25000\t$ID` 只有一行，时间 `20000`，值以 `010` 结尾；
  - handle 字段 `last` 做 `vc\t20000\t20000\t$LID`，值是 `$unit::my_item@2`；
  - `$H $U --sig tb_top.clk --sig no.such`，请求 `sig`：
    - 应答 `tb_top.clk\t<数字>\tvec\t1` 和 `no.such\t-`；
    - 设时钟的 idcode 为 `CID`：`rising\t$CID\t0\t40000` 依次是 `5000 15000 25000 35000`；
    - `edge\t$CID\t5000\t2` 是 `25000`，`edge\t$CID\t25000\t-2` 是 `5000`；
    - `edge\t$CID\t0\t100000000` 是 `short\t<数字>`；
  - 坏请求 `bogus` 应答 `!` 开头的一行加 `.`，进程继续回答随后的 `info`；
  - 进程在 stdin 关闭后退出，返回 0；
  - `$H /nonexist.fsdb` 退出码 1；
  - 大 fixture（只在给了 `bigdir` 时跑），各跑一次，每次请求是 `rising\t$CID\t50000000\t51000000`（100 个时钟周期）：
    - long10 的耗时不超过 long1 的 2 倍；
    - long10 的峰值内存（`/usr/bin/time -f %M`）不超过 long1 的 2 倍；
    - 把四个数字打印出来。

- [ ] **Step 2: 在 THU 上跑，确认这些用例失败**

Run: `bash dv-debug/skills/fsdb-class-objects/run_tests.sh`
Expected: helper 一节报 FAIL，因为还没有 `serve`。

- [ ] **Step 3: 实现 `serve`**：照协议表实现；`vc`/`edge`/`rising` 按时间窗加载信号，每条请求结束后 `ffrUnloadSignals`；写好 `big.sv`、`big.config`、`gen_big.sh`。
- [ ] **Step 4: 生成大 fixture，再跑测试**

Run:
```bash
cat dv-debug/skills/fsdb-class-objects/testdata/class_obj/gen_big.sh | ssh THU 'bash -s -- ~/Tools/fsdb_tool_dev/big'
bash dv-debug/skills/fsdb-class-objects/run_tests.sh
```
Expected: `gen_big.sh` 打印三个文件的大小；测试最后一行是 `ALL PASS`。同时跑 `bash dv-debug/skills/fsdb-tool/run_tests.sh`，最后一行也应是 `ALL PASS`，因为一次性子命令没有动。

- [ ] **Step 5: 提交**（提交说明里写上四个耗时/内存数字和三个 fixture 的大小）

```bash
git add dv-debug/skills/fsdb-class-objects
git commit -m "fsdbobj: serve mode (one tree read per process, windowed value reads, clock edges counted in C++); big fixtures generator"
```

---

### Task 4: fsdbobj_client.py：编译、启动和协议

**Files:**
- Create: `dv-debug/skills/fsdb-class-objects/fsdbobj_client.py`
- Create: `dv-debug/skills/fsdb-class-objects/fake_fsdbobj.py`
- Create: `dv-debug/skills/fsdb-class-objects/test_objq_unit.py`

**Interfaces:**
- Consumes: 协议（Task 3）；`fsdbq_core.EdgeShort`。
- Produces（在 `fsdbobj_client.py`）：
  - `class ObjUnavailable(Exception)`：属性 `text`（完整诊断）、`short`（一行）；
  - `class FsdbOpenError(Exception)`：FSDB 打不开（serve 进程启动时退出码 1）；
  - `ensure_fsdbobj() -> str`：
    - `OBJQ_HELPER` 已设置时直接返回它；
    - 否则编译目录先用 `$OBJQ_BUILDDIR`（设了就只用它，相对路径相对 cwd 解析）；
    - 再用 `<fsdbobj.cpp 所在目录>/build/<sha1(VERDI_HOME)[:12]>`；
    - 不可写时用 `${XDG_CACHE_HOME:-~/.cache}/objq/<同一 hash>`；
    - 加 flock、比较 mtime、编译失败时的报错，都照现在 `fsdb_tool.ensure_fsdbobj`。失败时的最后一行是 `fsdbobj build failed: it needs g++ and Verdi's FsdbReader (VERDI_HOME); set OBJQ_BUILDDIR=<writable dir> to build it elsewhere`；
  - 用到的数据结构：
    - `Info = namedtuple("Info", "unit begin end tops")`；
    - `SigInfo = namedtuple("SigInfo", "idcode kind width")`；
    - `ObjRow = namedtuple("ObjRow", "name cls nfields born")`，born 为 int 或 None；
    - `FieldRow = namedtuple("FieldRow", "obj cls field idcode kind width")`，width 为 int，非向量时为 0；
    - `UvmRow = namedtuple("UvmRow", "obj cls path")`；
  - `class Helper(fsdb, sigs=())`：启动 `[exe, "serve", fsdb] + ["--sig", s, ...]`，方法如下：
    - `info() -> Info`；
    - `sig(name) -> SigInfo or None`；
    - `objects(cls=None, born=False) -> [ObjRow]`；
    - `index(names) -> [FieldRow]`；
    - `uvm() -> [UvmRow]`；
    - `vc(ids, t0, t1) -> {idcode: [(t, value)]}`：值保持转义后的文本，不反转义；
    - `edge(idcode, x, n) -> int`：应答是 `short` 时抛 `EdgeShort(have, x, n)`；
    - `rising(idcode, b, e) -> [int]`；
    - `close()`：关 stdin，等待退出，2 s 后 kill；
    - `kill()`：立即结束进程。
  - 错误映射：
    - 启动时 serve 退出码为 1 → `FsdbOpenError`；
    - 应答 `!` 行、进程意外退出、应答格式不对 → `ObjUnavailable`。`short` 写成 `fsdbobj <请求名> failed`，`text` 带上 serve 的 stderr。
- Produces（在 `fake_fsdbobj.py`）：`fake_fsdbobj.py serve FSDB [--sig N]...`。数据从环境变量 `FAKE_OBJ_DATA` 指向的 JSON 读，格式为 `{"info": [...行], "sig": [...], "objects": [...], "index": {"<obj>": [...行]}, "uvm": [...], "vc": {"<id>": [[t, "v"], ...]}, "edges": {"<id>": [t, ...]}}`。
  - `vc`/`edge`/`rising` 按协议在内存里算；
  - `FAKE_OBJ_LOG` 设置时，每次启动往这个文件追加一行 `start`，每条请求追加请求名；
  - `FAKE_OBJ_SLEEP` 设置时，收到 `objects` 请求后先睡这么多秒，并把自己的 pid 写进 `FAKE_OBJ_PID`；
  - `FSDB` 路径为 `/nonexist.fsdb` 时，往 stderr 写 `fsdbobj: cannot open /nonexist.fsdb`，退出码 1。

- [ ] **Step 1: 写失败的单元测试**，放在 `test_objq_unit.py` 的 `class TestHelper`。用 `OBJQ_HELPER=<sys.executable 运行 fake_fsdbobj.py 的小包装脚本>`，包装脚本在 setUp 里写到临时目录：
  - `Helper(f).info()` 等于 `Info("1ps", 0, 160000, ["tb_top", "$object_root"])`；
  - `vc([7], 25000, 25000)` 等于 `{7: [(20000, "0...010")]}`；
  - 假数据里的值是 `a\\tb` 时，`vc` 原样返回 `a\\tb`，不反转义；
  - `edge(9, 5000, 2) == 25000`；`edge(9, 0, 100)` 抛 `EdgeShort`，其 `have == 4`；
  - 应答 `!\tboom` 时抛 `ObjUnavailable`，`short == "fsdbobj vc failed"`；
  - `/nonexist.fsdb` 抛 `FsdbOpenError`；
  - `close()` 后进程已退出（`poll()` 不为 None）；
  - 源码检查：`fsdbobj_client.py` 不含 `pynpi`、`npisys`、`fsdb_tool`。
- [ ] **Step 2: 运行，确认失败**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit`
Expected: `ModuleNotFoundError: fsdbobj_client`。

- [ ] **Step 3: 实现 `fsdbobj_client.py` 和 `fake_fsdbobj.py`。** 编译相关代码从 `fsdb_tool.py` 的 `_build_dirs`/`ensure_fsdbobj`/`die_obj_unavailable` 搬过来，把环境变量名换掉；`fsdb_tool.py` 里原来的那份先留着，Task 8 再删。
- [ ] **Step 4: 运行，确认通过**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit`
Expected: `OK`。在 THU 上用 `/usr/bin/python3`（3.6）同样跑一次：`ssh THU "cd ~/Tools/fsdb_tool_dev && /usr/bin/python3 -m unittest -q test_objq_unit"`（先 `bash sync.sh`，并把 `test_objq_unit.py`、`fake_fsdbobj.py` 加进 sync 清单）。Expected: `OK`。

- [ ] **Step 5: 提交**

```bash
git add dv-debug/skills/fsdb-class-objects
git commit -m "objq: fsdbobj_client (build, one serve process per command, protocol, error mapping) with a fake helper for unit tests"
```

---

### Task 5: objq 命令行（一）：外壳、parser、info/list/fields/value

**Files:**
- Create: `dv-debug/skills/fsdb-class-objects/objq`、`objq.py`
- Modify: `test_objq_unit.py`、`test_objq.sh`、`sync.sh`（把 `objq`、`objq.py` 加进清单）

**Interfaces:**
- Consumes: Task 1 的 core 函数，Task 4 的 `Helper` 等。
- Produces（在 `objq.py`）：
  - `build_parser(description=None)`，各子命令及其参数：
    - `info`：`fsdb`；
    - `list`：`fsdb`、`--class`（dest `cls`）、`--grep`、`-b`、`-e`、`--clk`、`--max`、`--bin`；
    - `fields`：`fsdb`、`obj`、`--at`、`--clk`、`--max`、`--bin`；
    - `value`：`fsdb`、`sigs`（nargs +）、`--at`、`--clk`、`--max`、`--bin`；
    - `changes`：`fsdb`、`sigs`、`-b`、`-e`、`--at`、`--clk`、`--rel`、`--max`、`--bin`；
    - `find`：`fsdb`、`sig`、`--eq`、`--x`、`--all`、`-b`、`-e`、`--at`、`--clk`、`--rel`、`--max`、`--bin`；
    - `sample`：`fsdb`、`sigs`、`--clk`（必填）、`--when`、`--post`、`-b`、`-e`、`--at`、`--rel`、`--max`、`--bin`；

    选项的帮助文字和默认值抄 `fsdbq_core.build_parser` 里的同名选项；
  - `USAGE`、`EXAMPLES`（每个命令 1–2 条，以 `objq <cmd> F` 开头）；
  - `COLS`：`{"info": ["file","unit","begin","end","top"], "list": ["object","class","uvm_path","born","fields"], "fields": ["field","width","value"], "value": ["signal","value"], "changes": ["time","rel","signal","value"], "find": ["time","rel","value"], "sample": ["edge","time","rel"]}`；
  - `parse_argv(argv) -> Namespace`：就是 `core.parse_argv(argv, build=build_parser)`；
  - `main(argv) -> int`：与 `fsdb_tool.main` 同样的 stdout 缓冲、QError 输出（`tool="objq"`、`usage=USAGE`、prog 取 `$OBJQ_PROG`）和异常处理；
    - `FsdbOpenError` → exit 4 `cannot open FSDB: <path>`；
    - `ObjUnavailable` → exit 3，报错是 text 的最后一行，`OBJQ_DEBUG=1` 时先打印完整的 text；
  - 命令函数 `cmd_info/cmd_list/cmd_fields/cmd_value(ctx, a)`，其中 `ctx` 是 `Ctx(helper, info, clk: core.Clock, idx: ObjIndex)`；
  - `class ObjIndex(helper)`：
    - 建索引时只请求 `objects(None, False)`，用 `_obj_forms` 算出规范名，规则同现在的 `ObjIndex.__init__`；
    - 字段按需用 `index([...])` 取，结果缓存在实例里；
    - `uvm_paths()` 用 `uvm()` 请求；
    - 方法 `lookup(text)`、`canon(handle)`、`field(obj, name)`、`fields(canon) -> OrderedDict` 的语义同现在；
  - RTL 名字检查 `reject_rtl(ctx, name, a, argv)`：名字的第一段等于 `info.tops` 里某个不以 `$` 开头的顶层时，报 exit 1 `objq reads class object fields only: <name>`，并附 `try:` 行，即同样参数的 `fsdbq <cmd> ...`（fsdbq 的位置用 `fsdbq_prog()`：扁平布局里在 objq 旁边，否则是 `../fsdb-tool/fsdbq`）。
- Produces（`objq` 外壳）：
  - 记下 `export OBJQ_PROG=$0`；
  - 选 Python：先 `$OBJQ_PYTHON`；再看 PATH 里的 python3，版本 ≥3.6 就用它；都不行就用 Verdi 自带的（`VERDI_HOME`/`NOVAS_HOME`，两者都没设时 source `~/.bashrc`），只设 `py`，不 export license 变量、`PYTHONPATH` 或 `LD_LIBRARY_PATH`；
  - 不切换 cwd；
  - 子进程方式运行 `objq.py`，按 fsdbq 外壳的写法转发 TERM/HUP/INT；
  - `objq.py` 收到这三个信号时先 `helper.kill()`，再以 143 退出。

- [ ] **Step 1: 写失败的单元测试**，放在 `test_objq_unit.py` 的 `class TestCommands`。通过 `subprocess` 调 `objq` 外壳，环境里设 `OBJQ_HELPER` 指向 fake，数据仿照 `uvm.fsdb`。命令里的 `F` 是 setUp 在临时目录里建的一个空文件，因为 objq 会先检查文件存在：
  - `value F my_sb@1.match_cnt @25000ps` 输出含 `my_sb@1.match_cnt\t32'h00000002`；
  - `value F my_sb@1.last.addr @25000ps` 输出含 `my_sb@1.last.addr (=my_item@2.addr)\t8'h10`；
  - `list F` 含 `my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb\t0ps\t25`；
  - `fields F my_sb@1 @25000ps` 含 `last\thandle\tmy_item@2`；
  - `value F tb_top.clk @0` 退出码 1，stderr 含 `objq value: error: objq reads class object fields only: tb_top.clk` 和以 `try: ` 开头、含 `fsdbq value F tb_top.clk @0` 的一行；
  - Review Focus 3：字符串字段的假值为 `a\\tb\\nc`，`value` 的输出只有一行数据：`pkt@1.name\ta\\tb\\nc`；
  - Review Focus 1：`FAKE_OBJ_SLEEP=30`，起 `objq list F`，等 `FAKE_OBJ_PID` 文件出现后对外壳发 SIGTERM。2 s 内外壳退出，返回 143，`FAKE_OBJ_PID` 里的进程已不存在；
  - `FAKE_OBJ_LOG`：一条 `value` 命令只有一行 `start`；
  - 源码检查：`objq.py`、`objq` 不含 `pynpi`、`npisys`、`SNPSLMD_LICENSE_FILE`、`LM_LICENSE_FILE`。
- [ ] **Step 2: 在 `test_objq.sh` 写 THU 用例。** 从 `test_fsdb_tool.sh` 的 "class objects: queries" 一节和 objs/deref 一节，把 `value`/`objs`/deref/包名/歧义/拼错/编译相关的用例搬过来改写：
  - `$Q` 换成 `$O=$D/objq`；
  - `objs F` 换成 `list F`，`objs F OBJ @T` 换成 `fields F OBJ @T`；
  - 编译相关用例的环境变量换成 `OBJQ_BUILDDIR`/`OBJQ_CXX`，报错文字检查 `OBJQ_BUILDDIR`，缓存目录检查 `$XDG_CACHE_HOME/objq/*/fsdbobj`；
  - 去掉 `FSDBQ_DAEMON`。

  新增：
  - Review Focus 2：`(cd $CLS && $O value uvm.fsdb my_sb@1.match_cnt @25000ps)` 含期望行；`ln -s $U "$OUT/a b.fsdb"` 后对它查询，结果相同；
  - Review Focus 5：在纯 RTL 的 `fixture.fsdb` 上：
    - `$O list $F` 正好是两行：表头和 `(none)`；
    - `$O value $F my_sb@1.x @0` 报 exit 2，stderr 含 `object not found: my_sb@1 (no class objects)`；
  - `$O info $U` 含 `unit\t1ps` 和 `top\ttb_top`，不含以 `$` 开头的 top；
  - `$O value $U tb_top.clk @0` 报 exit 1，用 `try_ok` 执行 try 行，返回 0。

  `try_ok` 用到 fsdbq，要签 license：把这条单独放在 `unset SNPSLMD_LICENSE_FILE LM_LICENSE_FILE` 的子 shell 里跑，并 source `~/.bashrc`。
- [ ] **Step 3: 运行，确认失败**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit`
Expected: 新测试失败，因为还没有 `objq`。

- [ ] **Step 4: 实现 `objq`、`objq.py` 的 info/list/fields/value。** 名字解析、handle 解引用、`_obj_fields` 的排序，以及 `born` 窗口过滤（`-b`/`-e` 用 `core.times(..., window=True)`），都照 `fsdb_tool.py` 现在的逻辑。值格式化用 `core.fmt_val`。`list` 先发 `objects(cls, born=True)`，再用 `--grep` 在规范名和 UVM 路径上过滤。
- [ ] **Step 5: 运行本机和 THU 测试**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit && bash run_tests.sh`
Expected: 本机 `OK`；THU 最后一行 `ALL PASS`。

- [ ] **Step 6: 提交**

```bash
git add dv-debug/skills/fsdb-class-objects
git commit -m "objq: command line (info, list, fields, value), license-free, one fsdbobj process per command"
```

---

### Task 6: objq 命令行（二）：changes/find/sample 和时钟

**Files:**
- Modify: `objq.py`、`test_objq_unit.py`、`test_objq.sh`

**Interfaces:**
- Consumes: `core.times`、`core.Rel`、`core.window_rel`、`core.When`、`Helper.vc/edge/rising/sig`。
- Produces（在 `objq.py`）：
  - `class HelperEdges(helper, idcode)`：`edge(x, n)` 调 `helper.edge`，`rising(b, e)` 调 `helper.rising`；
  - `clock_edges(ctx, a) -> HelperEdges or None`。`--clk` 的检查顺序：
    1. 名字带 `@<n>.` → exit 1 `--clk must be an RTL clock, not a class object field: <name>`；
    2. `sig()` 返回 None → exit 2 `signal not found: <name>`；
    3. 宽度不是 1 → exit 1 `--clk must be a 1-bit signal: <name> is <w> bits`；
  - `cmd_changes/cmd_find/cmd_sample(ctx, a)`：
    - 数据只用一次 `vc(ids, t0, t1)` 取。`changes`/`find` 取 `[b, e]`；`sample` 取 `[max(b-1, 0), e]`，每个上升沿 t 取 t-1 时刻的值（`--post` 时取 t 时刻的）；
    - `--when` 里的名字和要输出的名字一起放进同一个 `vc` 请求；
    - 对象在 b 之后才出生时，从出生那一刻开始（`vc` 在 t0 前没有值，自然就是这样）；
    - 行格式、`rel` 列、`# at` 注释、`(none in …)` 都与 fsdbq 的同名命令一致；
    - `info`/`fields`/`value`/`list` 也把 `clock_edges` 传给 `core.times`，这样 `@T+Ncyc` 能用。

- [ ] **Step 1: 写失败的单元测试**（假 helper）：
  - `changes F my_sb@1.match_cnt -b 0 -e 40ns` 含 `40000ps\t32'h00000004` 和 `0ps\t32'h00000000`；
  - `find F my_sb@1.match_cnt --eq 3` 含 `30000ps\t32'h00000003`；
  - `sample F --clk tb_top.clk my_sb@1.match_cnt -e 40ns` 含 `2\t25000ps\t32'h00000002`；
  - `sample F --clk tb_top.clk --when 'my_sb@1.match_cnt == 3' my_sb@1.match_cnt` 含 `3\t35000ps\t32'h00000003`；
  - `value F my_sb@1.match_cnt @5000ps+2cyc --clk tb_top.clk` 含 `# at 25000ps clk tb_top.clk` 和 `my_sb@1.match_cnt\t32'h00000002`；
  - Review Focus 4：
    - `--clk my_sb@1.match_cnt` 报 exit 1，含 `not a class object field`；
    - `--clk tb_top.bus`（假数据里宽度 8）报 exit 1，含 `1-bit`；
    - `--clk no.clk` 报 exit 2；
  - `changes F my_sb@1.last.addr` 报 exit 1，含 `only in value`；
  - `FAKE_OBJ_LOG`：一条 `sample --when` 命令只有一行 `start`，且只有一行 `vc`。
- [ ] **Step 2: 在 `test_objq.sh` 写 THU 用例。** 把 `test_fsdb_tool.sh` 里 `obj changes`、`obj changes 0`、`obj find`、`obj sample`、`obj sample when`、`deref in changes`、`deref hint`，以及 `many.fsdb` 的性能用例搬过来，阈值保持 10 s/5 s，但 objq 没有冷启动，所以不减去 `info` 的基线。新增：
  - `value $U my_sb@1.match_cnt @5000ps+2cyc --clk tb_top.clk` 含 `my_sb@1.match_cnt\t32'h00000002`；
  - 大 fixture（给了 `bigdir` 时），设 `C=tb_top.clk`、`N=ctr@1.cnt`：
    - `$O sample $BIG/long10.fsdb --clk $C $N -b 5ms -e 5001us`（100 个周期，在 long1 的 10ms 以内）的耗时，不超过 long1 上同样命令的 2 倍；
    - `$O value $BIG/long10.fsdb $N @5ms+5cyc --clk $C` 也做同样比较；
    - 打印四个耗时。
- [ ] **Step 3: 运行，确认失败**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit`
Expected: 新测试失败（`unknown command changes` 等）。

- [ ] **Step 4: 实现。**
- [ ] **Step 5: 运行本机和 THU 测试**

Run: `cd dv-debug/skills/fsdb-class-objects && python3 -m unittest -q test_objq_unit && bash run_tests.sh`
Expected: 本机 `OK`；THU 最后一行 `ALL PASS`，并打印出大 fixture 的耗时。

- [ ] **Step 6: 提交**（提交说明写上大 fixture 的耗时）

```bash
git add dv-debug/skills/fsdb-class-objects
git commit -m "objq: changes, find, sample; --clk is an RTL clock whose edges fsdbobj counts in a window"
```

---

### Task 7: MCP 新增 objq 工具族

**Files:**
- Modify: `dv-debug/mcp/dv_debug_mcp.py`、`dv-debug/mcp/test_dv_debug_mcp.py`、`dv-debug/mcp/executables`、`dv-debug/extensions/mcp.ts`

**Interfaces:**
- Consumes: `objq.build_parser`、`objq.parse_argv`。
- Produces:
  - `SRC["objq"] = <skills>/fsdb-class-objects`；`tool_path("objq")` 照现有规则（`DV_DEBUG_TOOL_DIR/objq`）；
  - `build_tools()`：对 `objq.build_parser()` 的每个子命令生成 `Tool("obj_" + cmd, "objq", [cmd], params_of(sp, None, {"obj": "object"}), DESCRIBE[name], READ_ONLY)`，不进 `SAVED`；
  - `DESCRIBE` 新增 7 条，每条点出"不需要 license"：
    - `obj_info`：时间单位、起止时间、顶层 scope；
    - `obj_list`：对象列表（class、uvm_path、born）；
    - `obj_fields`：某个时刻一个对象的全部字段；
    - `obj_value`：某个时刻的字段值，能顺着 handle 取值；
    - `obj_changes`；
    - `obj_find`；
    - `obj_sample`：`clk` 是 RTL 时钟；
  - `EXIT_MEANING["objq"] = {1: "the call is written wrong", 2: "a name is not in the FSDB", 3: "class-object helper unavailable", 4: "FSDB file or tool failure"}`；
  - `INSTRUCTIONS` 第一句加上：`class-object queries (obj_*, no Verdi license)`，并提到要先读 fsdb-class-objects skill；
  - `executables` 加一行 `skills/fsdb-class-objects/objq`；`mcp.ts` 的 description 加上 `class objects without a license (obj_*)`。

- [ ] **Step 1: 改测试**：
  - `ServerTest.setUp` 的假工具清单加 `objq`；
  - `test_tools_list` 的工具数改为执行时的基数加 7；
  - 断言 `tools["obj_fields"]["inputSchema"]["required"] == ["fsdb", "object"]`，且 `object` 的类型是 `string`；
  - 断言 `obj_value` 有 `signals`，`obj_sample` 必填 `clk`；
  - `RealParserTest.setUpClass` 加载 `objq.py`，`parse()` 对 `family == "objq"` 调 `objq.parse_argv(argv)`；
  - 新增 `test_obj_call_argv`：`call("obj_value", {"fsdb": "u.fsdb", "signals": ["my_sb@1.x"], "at": "25000ps"})` 后，假工具收到的是 `["value", "u.fsdb", "my_sb@1.x", "--at=25000ps"]`，`prog == "objq"`。
- [ ] **Step 2: 运行，确认失败**

Run: `cd dv-debug/mcp && python3 -m unittest -q test_dv_debug_mcp`
Expected: 工具数不对，`obj_fields` 不存在（KeyError）。

- [ ] **Step 3: 实现。**
- [ ] **Step 4: 运行，确认通过**

Run: `cd dv-debug/mcp && python3 -m unittest -q test_dv_debug_mcp`
Expected: `OK`。

- [ ] **Step 5: 提交**

```bash
git add dv-debug/mcp dv-debug/extensions/mcp.ts
git commit -m "dv-debug MCP: obj_* tools (objq, no license)"
```

---

### Task 8: fsdbq 去掉对象支持，加迁移提示；改写文档

**Files:**
- Modify: `fsdb-tool/fsdb_tool.py`：删掉 223–760 行的对象部分、`cmd_objs`、`_find_obj`、`_obj_fields`、`ObjUnavailable` 的处理、`Session.stop` 里的 `_OBJ.clear()`、`_goto_or_born` 的对象分支、`die_not_found` 里的 `obj_field_names`、`resolve_sig` 末尾的 `resolve_obj`、`open_sig` 里的 `is_deref`；在 `_run` 里加迁移检查；新增 `objq_prog()`
- Modify: `fsdb-tool/fsdbq_core.py`：删掉 `objs` 在 parser/`COLS`/`USAGE`/`USES`/`EXAMPLES` 里的条目；`EXIT_DOC` 中 3 的说明改为只指 KDB；新增 `obj_migration`
- Modify: `fsdb-class-objects/fsdbobj.cpp`：删掉一次性的 `index`/`vc`；`build_fsdbobj.sh` 去掉 `FSDBQ_CXX`
- Modify: `fsdb-tool/test_fsdb_tool.sh`、`test_fsdbq_core.py`、`test_skill_docs.py`、`SKILL.md`
- Modify: `fsdb-class-objects/SKILL.md`
- Modify: `dv-debug/mcp/dv_debug_mcp.py`（删掉 `DESCRIBE["fsdb_objs"]` 和 `{"items": "objects"} if cmd == "objs"` 这个分支；`EXIT_MEANING["fsdbq"][3]` 改为 `"KDB unavailable"`）、`test_dv_debug_mcp.py`（工具数减 1）

**Interfaces:**
- Produces（在 `fsdbq_core`）：`obj_migration(a, argv, fsdbq_prog, objq_prog) -> QError or None`，规则如下：
  - `a.cmd == "objs"`：exit 1，`class objects moved to objq (no license)`。`try:` 是 `<objq_prog> list <fsdb>`，若有 `--class`/`--grep`/`-b`/`-e` 原样保留；若给了对象和时间，则是 `<objq_prog> fields <fsdb> <obj> <@T>`；
  - 名字参数（`sigs`/`items`/`sig`/`valid`/`ready`/`--clk` 的值/`--when` 里的名字）中有一个能匹配 `@\d+\.`：
    - 命令是 `value`/`changes`/`find`/`sample`，且除 `--clk` 外的名字全是对象名：exit 1，`class object fields moved to objq (no license): <第一个对象名>`，`try:` 是把 argv[0] 前面的 prog 换成 objq_prog、其余词不变的同一条命令；
    - 名字里既有对象又有 RTL 信号：exit 1，`read RTL signals with fsdbq and class object fields with objq: <对象名>`，不给 try；
    - 其他命令：exit 1，`class object field has no RTL driver: <name> (objq reads class objects)`；
  - 其余情况返回 None。

  `fsdb_tool._run` 在 `core.parse_argv` 之后、`sess.start()` 之前调用它，所以不签 license。
- Produces（在 `fsdb_tool.py`）：`die_not_found` 遇到一个名字，而 FSDB 顶层有 `$object_root`、名字的第一段又不是任何不以 `$` 开头的顶层时，先 `core.note("not an RTL name; class object fields (UVM paths included) are read by objq")`，再照常报 exit 2。
- Produces（在 `fsdb-class-objects/SKILL.md`）：
  - 用 `obj_*` 调用和 `objq <cmd> F …` 命令改写第 1、3、4 节；
  - 开头写明不需要 Verdi license、不启动 fsdbq 后台进程，只要 g++ 加 FsdbReader；
  - 第 2 节（打开 dump）和第 5 节（UCLI 兜底）保持不变；
  - 退出码 3 的说明里，`FSDBQ_BUILDDIR`/`FSDBQ_DEBUG` 换成 `OBJQ_BUILDDIR`/`OBJQ_DEBUG`；
  - 保留 `exit 1 (` 这段措辞，`MUST_SAY` 要检查它。
- Produces（在 `fsdb-tool/SKILL.md`）：
  - 问题表里"类变量的值"一行改为 `the fsdb-class-objects skill (obj_* tools / objq, no license)`；
  - 退出码表与新的 `render_exit_table()` 一致。
- Produces（在 `test_skill_docs.py`）：
  - `TOOL_HEAD` 识别 `objq`，用 `objq.parse_argv` 解析；
  - `CALL_HEAD` 识别 `obj_`，`family == "objq"` 时用 `objq.parse_argv`；
  - `COLUMN_REFS` 的 `born` 改为对照 `objq.COLS["list"]`（对 `"objq list"` 这种写法查 objq 的 COLS）；
  - `SOURCES` 加上 `objq.py`、`fsdbobj_client.py`；
  - `STALE` 加入 `r"\bobjs F\b"`、`r"\bfsdb_objs\b"`、`r"FSDBQ_BUILDDIR"`、`r"FSDBQ_DEBUG=1 adds the compiler"`。

- [ ] **Step 1: 先写测试**：
  - `test_fsdbq_core.py` 新增 `test_obj_migration`：
    - `["objs", "u.fsdb", "--class", "my_item"]` 得到 code 1，`tries == ["objq list u.fsdb --class my_item"]`；
    - `["value", "u.fsdb", "my_sb@1.cnt", "@25000ps"]` 得到 `tries == ["objq value u.fsdb my_sb@1.cnt @25000ps"]`；
    - `["value", "u.fsdb", "tb.a", "my_sb@1.cnt", "@1ns"]` 得到 code 1，没有 try；
    - `["drivers", "u.fsdb", "my_sb@1.cnt"]` 的 msg 以 `class object field has no RTL driver` 开头；
    - `["value", "u.fsdb", "tb.a", "@1ns"]` 返回 None。

    `test_every_fsdb_command_takes_common` 去掉 `objs`。
  - `test_fsdb_tool.sh`：
    - 删掉 "class objects: fsdbobj"、"class objects: queries"、"objs / deref"、"helper down"、build 相关、`obj hs`、`many.fsdb` 性能这几节，以及 `drivers ... rejects object field` 的循环；
    - 新增：
      - `expect_err "objs moved" 1 "fsdbq objs: error: class objects moved to objq (no license)" $Q objs $U`；
      - `try_ok $Q objs $U`；
      - `expect_exit "obj field moved" 1 $Q value $U my_sb@1.match_cnt @25000ps`；
      - `try_ok $Q value $U my_sb@1.match_cnt @25000ps`；
      - `FSDBQ_DAEMON=0 FSDBQ_LICENSE=1@127.0.0.1 $Q value $U my_sb@1.match_cnt @0` 返回 1，不是 4，说明迁移提示在签 license 之前就报出来了；
      - `$Q value $U uvm_test_top.env.sb.match_cnt @0` 返回 2，stdout 或 stderr 含 `are read by objq`；
      - `$Q value $U tb_top.clk @0` 照常返回 `tb_top.clk\t0`；
      - 设 `OBJQ_CXX=false OBJQ_BUILDDIR=$OUT/nb` 后，跑任意一条 fsdbq 对象命令，`$OUT/nb` 都不存在（fsdbq 再也不碰 fsdbobj）。
  - `test_skill_docs.py` 照上面的 Interfaces 改。
- [ ] **Step 2: 本机运行，确认失败**

Run: `cd dv-debug/skills/fsdb-tool && python3 -m unittest -q test_fsdbq_core; python3 test_skill_docs.py`
Expected: `test_obj_migration` 失败；`test_skill_docs` 在改写 SKILL.md 之前，可能因为 objq 模板还没被识别而失败。

- [ ] **Step 3: 实现删除、迁移提示，并改写两份 SKILL.md**，按上面的 Interfaces。
- [ ] **Step 4: 运行全部测试**

Run:
```bash
cd dv-debug/skills/fsdb-tool && python3 -m unittest -q test_fsdbq_core && python3 test_skill_docs.py
cd ../../mcp && python3 -m unittest -q test_dv_debug_mcp
bash ../skills/fsdb-tool/run_tests.sh && bash ../skills/fsdb-class-objects/run_tests.sh
```
Expected: 本机三个都是 `OK`；THU 两个都以 `ALL PASS` 结尾。`grep -n "fsdbobj\|ObjIndex\|_OBJ" dv-debug/skills/fsdb-tool/fsdb_tool.py` 没有输出。

- [ ] **Step 5: 提交**

```bash
git add -A dv-debug/skills/fsdb-tool dv-debug/skills/fsdb-class-objects dv-debug/mcp
git commit -m "fsdbq: class objects moved to objq; object names and objs exit 1 before the license with the objq command to run"
```

---

### Task 9: 安装、说明文档，以及在 THU 上验收

**Files:**
- Modify: `dv-debug/scripts/install-tools.sh`：
  - 拷贝 `objq objq.py fsdbobj_client.py fsdbobj.cpp build_fsdbobj.sh`；
  - `chmod +x` 加上 `objq`；
  - 最后那个 `--help` 检查的循环加上 `objq`；
  - 输出文字改为 `installed fsdbq, covq, fsdbrc and objq`。
- Modify: `README.md`：
  - 第 38 行依赖说明改为 `fsdb-class-objects`：g++ 加 Verdi 的 FsdbReader，不需要 license；
  - MCP 那一节的工具数改为执行时的实际数字，并列出 `obj_value`。
- Modify: `docs/deploy.md`：第 59 行 `mcp/executables` 列出的程序加上 `objq`。

- [ ] **Step 1: 改上面三个文件。**
- [ ] **Step 2: 扁平安装验证（THU）**

`install-tools.sh` 要在 THU 上的一份仓库副本里运行。先把 `dv-debug` 推上去：`rsync -a dv-debug THU:pi-extensions-dev/`。然后：

Run:
```bash
cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
source ~/.bashrc >/dev/null 2>&1
U=~/Tools/fsdb_tool_dev/testdata/class_obj/uvm.fsdb
d=$(mktemp -d ~/objq-flat.XXXX)
bash ~/pi-extensions-dev/dv-debug/scripts/install-tools.sh $d 2>&1 | tail -6
$d/objq info $U >/dev/null; echo build_rc=$?          # 带 Verdi 环境，先编好 fsdbobj
env -i PATH=/usr/bin:/bin HOME=$HOME $d/objq value $U my_sb@1.match_cnt @25000ps; echo rc=$?
rm -rf $d ~/pi-extensions-dev
EOS
```
Expected:
- 安装输出里有 `objq --help ok`；
- `build_rc=0`；
- 第二条查询在没有任何 Verdi 或 license 环境的情况下输出 `my_sb@1.match_cnt\t32'h00000002`，`rc=0`。

- [ ] **Step 3: 按 spec 的验收标准逐条验证（THU）**，并记录数字：
  1. `bash dv-debug/skills/fsdb-class-objects/run_tests.sh` 以 `ALL PASS` 结尾。这个脚本本身就是在无效 license 环境下跑的。
  2. `bash dv-debug/skills/fsdb-tool/run_tests.sh` 以 `ALL PASS` 结尾；本机 `test_fsdbq_core`、`test_skill_docs`、`test_dv_debug_mcp` 都是 `OK`。
  3. fsdbobj 编好之后，`time objq value uvm.fsdb my_sb@1.match_cnt @25000ps` 小于 1 s。对比值：同一台机器上 fsdbq 后台进程冷启动约 10.4 s。
  4. `many.fsdb` 上，`objq list --class pkt --max 5` 和 `objq value … pkt@2999.addr @3000ps` 各小于 1 s。
  5. 长仿真的比值来自 Task 6 的测试输出（不超过 2 倍）。
  6. `lots.fsdb` 上，`objq list --max 5` 和 `objq value lots.fsdb pkt@100000.addr @0` 的耗时只记录，不设门槛。对象按创建顺序从 `@1` 编号。
- [ ] **Step 4: 提交**（提交说明逐条写上验收数字）

```bash
git add dv-debug/scripts/install-tools.sh README.md docs/deploy.md
git commit -m "objq: install-tools, README and deploy notes; acceptance numbers"
```

- [ ] **Step 5: 收尾**：
  - 向用户报告 `~/Tools/fsdb_tool_dev/big/` 的大小，问是否保留（后续决定要不要做常驻时还要用）；
  - 确认 THU 上没有残留的 `fsdbobj serve` 进程：`pgrep -u $USER -f 'fsdbobj serve'` 应无输出；
  - 删掉 `/tmp/fsdb.*.log` 里内容指向测试路径的那些文件。
