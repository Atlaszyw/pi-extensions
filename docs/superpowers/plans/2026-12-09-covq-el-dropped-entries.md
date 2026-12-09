# covq 失效 waiver 逐条提示与迁移 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** covq 逐条报出 `.el` 里 pynpi 悄悄丢掉的 waiver 条目（第一步），并新增 `covq remap`，把失效条目配对到当前设计、生成须人工确认的草稿（第二步）。

**Architecture:** 新代码全部放在 `covq.py`。fsdbq 的后台进程按路径加载 `covq.py`，文件改了会自动重新加载；拆出新模块会让部署和重新加载都要改。纯 Python 部分包括 `.el` 拆分、配对键、note 格式、结果分类，在本机做单元测试。用到 pynpi 的部分包括逐条加载、参考行、remap，在 THU 上用 covfix fixture 和新增的 covfix2 fixture 测试。MCP 只改一处写入标注和一条描述。

**Tech Stack:** Python 3.6+ 标准库，加 pynpi（Verdi S-2021.09-SP2-9 自带的 Python 3.6）、bash（THU 上的集成测试）、VCS（编 covfix2）。

**Spec:** `docs/superpowers/specs/2026-12-09-covq-el-dropped-entries-design.md`

## Global Constraints

- 代码要能在 Python 3.6 下运行（Verdi 自带）：不用 dataclasses、海象运算符、`subprocess.run(capture_output=)`。只用标准库加 pynpi。
- 所有新代码放在 `dv-debug/skills/vcs-coverage-tool/covq.py`，不新增 Python 模块。
- 提示用 `# note: ` 开头，写在 stdout 的表头之前。命令失败时，note 写进 stderr 的报错里，与 fsdbq 一致。
- 退出码沿用现有含义：1 用法错误或拒绝，2 找不到，3 Verdi/pynpi 不可用。只告警的情况，退出码和表格内容都不变。
- covq 永远不改项目的 `.el`。`remap` 只写 `--draft` 指定的新文件，已存在的文件不覆盖。
- 草稿的理由一律以 `UNCONFIRMED: ` 开头；`exclude` 拒绝以 `UNCONFIRMED:` 开头的理由（去掉首尾空白后比较，不分大小写）。
- 工具输出的文字用英文，与现有输出一致。
- 只有 THU 有 Verdi。本机只跑纯 Python 测试，THU 测试统一用 `bash dv-debug/skills/vcs-coverage-tool/run_tests.sh` 跑，最后一行是 `ALL PASS` 才算通过。

## Review Focus

1. **后台进程里 note 残留到下一次调用。** 后台进程会常驻 `covq` 模块，模块级的 note 列表必须在每次调用开头清空。带失效 `.el` 调一次之后，再不带 `.el` 调，不应出现 note。测试放在 Task 4。
2. **`.el` 用 CRLF 换行、行尾有空格**（在 Windows 上编辑过的 waiver）。拆出的条目和配对键应与 LF 版本完全一致。测试放在 Task 2。
3. **`ANNOTATION` 里带 tab。** 草稿是 TSV，理由里的 tab 会把一行拆成三列，`exclude` 随即报错。tab 必须换成空格。测试放在 Task 5。
4. **大 waiver。** 几百个条目时，逐条检查不能明显拖慢命令。200 个条目的 waiver 在 fixture 上应在 10 s 内完成。测试放在 Task 4。
5. **同一个 `--el` 传了两次。** 每条 note 只出现一次。测试放在 Task 3（单元）和 Task 4（THU）。

---

## File Structure

| 文件 | 改动 |
|---|---|
| `dv-debug/skills/vcs-coverage-tool/covq.py` | `.el` 拆分与配对键、note 机制、逐条检查、`remap` 子命令、`exclude` 的两条新拒绝规则 |
| `dv-debug/skills/vcs-coverage-tool/test_covq_unit.py` | 纯 Python 部分的单元测试 |
| `dv-debug/skills/vcs-coverage-tool/test_covq.sh` | THU 集成测试，新增两节 |
| `dv-debug/skills/vcs-coverage-tool/sync.sh`、`run_tests.sh` | 修复测试入口：推送到与 fsdbq 共用的平铺目录 |
| `dv-debug/skills/vcs-coverage-tool/testdata/covfix2/` | 新增“RTL 改过”的 fixture：`covfix2.sv`、`covfix_pkg.sv`、`build.sh` |
| `dv-debug/skills/vcs-coverage-tool/SKILL.md` | 文档 |
| `dv-debug/mcp/dv_debug_mcp.py`、`test_dv_debug_mcp.py` | `cov_remap` 的写入标注和描述 |
| `README.md`、`docs/dv-extensions.md` | 工具数由 28 改为 29 |

执行前：仓库的 `main` 上有与本计划无关的未提交改动（dv-memory 等）。请在新的 worktree 或分支里执行（superpowers:using-git-worktrees）。只提交本计划涉及的文件。

---

### Task 1: 修复 THU 测试入口，提交 spec 与计划

现状：`run_tests.sh` 把 covq 推到 `~/Tools/covq_dev`，但那里没有 `fsdbq_client.py`。covq 的启动脚本只好退到 `../fsdb-tool`，结果在 THU 上 113 项失败。实测过：把 covq 的文件推到 fsdbq 的开发目录 `~/Tools/fsdb_tool_dev`（平铺布局，与 `install-tools.sh` 相同），`test_covq.sh` 就能 142 项全部通过。

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/sync.sh`
- Modify: `dv-debug/skills/vcs-coverage-tool/run_tests.sh`
- Add: `docs/superpowers/specs/2026-12-09-covq-el-dropped-entries-design.md`、`docs/superpowers/plans/2026-12-09-covq-el-dropped-entries.md`

**Interfaces:**
- Produces：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh` 依次做三件事：本机跑 `python3 -m unittest -q test_covq_unit`；同步到 `THU:~/$TDIR`（默认 `Tools/fsdb_tool_dev`）；在 THU 上跑 `test_covq.sh ~/$TDIR/covq ~/Projects/fsdb_debug_lab/covfix`。最后一行是 `ALL PASS` 时退出码为 0。后面所有任务都用它做 THU 验证。

- [ ] **Step 1：改 `sync.sh`。** `TDIR` 默认改为 `Tools/fsdb_tool_dev`。先 `TDIR=$TDIR bash ../fsdb-tool/sync.sh`，把 fsdbq、`fsdbq_client.py`、`verdi_env.sh` 等推过去，再 `rsync -a covq covq.py test_covq_unit.py testdata THU:$TDIR/`，最后 `chmod +x ~/$TDIR/covq`。删掉推送 `lab/covfix/spike` 的那段：仓库里已经没有这个目录。
- [ ] **Step 2：改 `run_tests.sh`。** `TDIR` 默认改为 `Tools/fsdb_tool_dev`。开头加本机单元测试：`python3 -m unittest -q test_covq_unit 2>&1 | tail -1 | grep -qx OK || { echo "FAIL: test_covq_unit (local)"; exit 1; }`。
- [ ] **Step 3：验证。**
  运行：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh; echo exit=$?`
  预期：输出 `pass=142 fail=0`、`ALL PASS`、`exit=0`。
- [ ] **Step 4：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/sync.sh dv-debug/skills/vcs-coverage-tool/run_tests.sh \
          docs/superpowers/specs/2026-12-09-covq-el-dropped-entries-design.md docs/superpowers/plans/2026-12-09-covq-el-dropped-entries.md
  git commit -m "covq: tests sync into fsdbq's flat dev directory; design and plan for stale waiver entries"
  ```

---

### Task 2: `.el` 拆分与配对键（纯 Python）

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/covq.py`
- Test: `dv-debug/skills/vcs-coverage-tool/test_covq_unit.py`

**Interfaces:**
- Produces（全部在 `covq.py`）：
  - `ElEntry = collections.namedtuple("ElEntry", "line checksum scope_kind scope context text kind metric annotation key")`，各字段含义：
    - `line`：int，条目自身所在行，从 1 开始；
    - `checksum`：如 `"1836372651 1089113957"`；作用域行之前紧挨着的非空行不是 `CHECKSUM:` 时为 `None`；
    - `scope_kind`：`"INSTANCE"` / `"MODULE"` / `"covergroup"` / `None`；
    - `scope`：作用域名，没有时为 `""`；
    - `context`：tuple，单独加载这一条时要写在它前面的原始行，按文件顺序：CHECKSUM 行、作用域行、`Fsm`/`coveritem` 头、本条的 `ANNOTATION` 行；
    - `text`：本条原始行，已去掉行尾空白和 `\r`，保留行首缩进；
    - `kind`：`text` 的第一个词；
    - `metric`：取自 `EL_METRIC.get(kind)`；
    - `annotation`：`ANNOTATION: "…"` 引号内的文字，没有时为 `""`；
    - `key`：tuple 或 `None`。
  - `EL_METRIC = {"Block": "line", "Branch": "branch", "Condition": "cond", "Toggle": "tgl", "Fsm": "fsm", "State": "fsm", "Transition": "fsm", "Assert": "assert", "coveritem": "group", "bins": "group"}`
  - `parse_el(text: str) -> (header: str, entries: list[ElEntry])`：`header` 是文件开头连续的 `//` 行，每行以 `\n` 结尾。
  - `entry_el_text(header: str, e: ElEntry) -> str`：返回 `header + "\n".join(e.context + (e.text,)) + "\n"`。
  - `el_quoted(s: str) -> list[str]`：一行里各个 `"…"` 的内容。

拆分规则：

- 空行跳过。
- `CHECKSUM:` 行记作“待用 checksum”。
- 作用域行（`INSTANCE: x`、`MODULE: x`、`covergroup x`）开启新的作用域：如果前一个非空行是 `CHECKSUM:`，就用它，否则 checksum 为 `None`。同时清空 `Fsm`/`coveritem` 头。
- `Fsm <var> "…"` 和 `coveritem "…"` 是头部行：其后的 `State`/`Transition`（对 `Fsm`）和 `bins`（对 `coveritem`）都带上它。如果头部行后面的下一个非空行不是它的子行，这一行本身就是一个条目。
- `ANNOTATION:` 挂到下一个条目上。
- 其余行各为一个条目，包括认不出的行。

配对键（各类条目格式均已在 THU 上实测）：

| kind | 例 | key |
|---|---|---|
| Block | `Block 17 "3928107587" "y = 2'd2;"` | `("line", "y = 2'd2;")`。引号字段少于 2 个时为 `None`（只有序号） |
| Branch | `Branch 0 "3665271031" "(!rst_n)" (3) "(!rst_n) 0,S_RUN ,-,1"` | `("branch", "(!rst_n)", "(!rst_n) 0,S_RUN ,-,1")`，即第 2 个和最后一个引号字段。少于 3 个时为 `None` |
| Toggle | `Toggle 0to1 a [2] "logic a[3:0]"` / `Toggle 1to0 tied "logic tied"` | `("tgl", "0to1", "a", "[2]")` / `("tgl", "1to0", "tied", "")` |
| State / Transition | 头 `Fsm st "315725111"`，行 `State S_ERR "3"` / `Transition S_RUN->S_ERR "1->3"` | `("fsm", "st", "State", "S_ERR")` / `("fsm", "st", "Transition", "S_RUN->S_ERR")` |
| Fsm（单独作条目） | `Fsm st "…"` | `("fsm", "st", "", "")` |
| bins | 作用域 `covergroup covfix::cg`，头 `\tcoveritem "cp_a"`，行 `\t\tbins "hi"` | `("group", "covfix::cg", "cp_a", '"hi"')`，最后一项是 `bins ` 之后的原文，去掉首尾空白 |
| coveritem（单独作条目） | `\tcoveritem "cp_b"` | `("group", "covfix::cg", "cp_b", "")` |
| Condition、Assert、其他 | | `None`（Task 6 再确定 Condition/Assert） |

- [ ] **Step 1：写失败的测试。** 在 `test_covq_unit.py` 新增 `class ElParse`，样例文本 `EL_SAMPLE` 如下（第 1–7 行是注释头）：

  ```python
  EL_SAMPLE = "\n".join([
      "//==================================================",
      "// This file contains the Excluded objects",
      "// Generated By User: zhangyw",
      "// Format Version: 2",
      "// Date: Wed Dec  9 20:36:18 2026",
      "// ExclMode: default",
      "//==================================================",
      'CHECKSUM: "1836372651 315725111"',          # 8
      "INSTANCE: covfix.u_dut",
      'Fsm st "315725111"',
      'State S_ERR "3"',                            # 11
      'Transition S_RUN->S_ERR "1->3"',             # 12
      'CHECKSUM: "1836372651 648971464"',
      "INSTANCE: covfix.u_dut",
      'Branch 0 "3665271031" "(!rst_n)" (3) "(!rst_n) 0,S_RUN ,-,1"',   # 15
      'CHECKSUM: "2359805894 2302991782"',
      "MODULE: covfix_leaf",
      'Block 3 "1449726307" "q <= (~q);"',          # 18
      'CHECKSUM: "1836372651 1089113957"',
      "INSTANCE: covfix.u_dut",
      'ANNOTATION: "y=2 only in debug mode"',
      "Block 17 \"3928107587\" \"y = 2'd2;\"",      # 22
      'Block 25 "1324430327" "dead <= 1;"',          # 23
      'CHECKSUM: "1836372651 4197024124"',
      "INSTANCE: covfix.u_dut",
      'Toggle 0to1 a [2] "logic a[3:0]"',            # 26
      'Toggle 1to0 tied "logic tied"',               # 27
      'CHECKSUM: "3709936981 1751819096"',
      "covergroup covfix::cg",
      '\tcoveritem "cp_a"',
      '\t\tbins "hi"',                                # 31
      '\tcoveritem "cp_b"',                           # 32
      "INSTANCE: covfix.u_dut",
      'Block 9 "1"',                                  # 34
      "Frobnicate 7",                                 # 35
  ]) + "\n"
  ```

  断言：
  - `[e.line for e in entries] == [11, 12, 15, 18, 22, 23, 26, 27, 31, 32, 34, 35]`；
  - `header` 以第 7 行加 `\n` 结尾；
  - 第 11 行：`checksum == "1836372651 315725111"`，`scope_kind == "INSTANCE"`，`context == ('CHECKSUM: "1836372651 315725111"', "INSTANCE: covfix.u_dut", 'Fsm st "315725111"')`，`key == ("fsm", "st", "State", "S_ERR")`；
  - 第 12 行：key 为 `("fsm", "st", "Transition", "S_RUN->S_ERR")`；
  - 第 15 行：key 为 `("branch", "(!rst_n)", "(!rst_n) 0,S_RUN ,-,1")`；
  - 第 18 行：`scope_kind == "MODULE"`，`scope == "covfix_leaf"`，key 为 `("line", "q <= (~q);")`；
  - 第 22 行：`annotation == "y=2 only in debug mode"`，`context[-1]` 是那行 ANNOTATION；
  - 第 23 行：`annotation == ""`，context 里没有 ANNOTATION 行；
  - 第 26、27 行：key 分别为 `("tgl", "0to1", "a", "[2]")`、`("tgl", "1to0", "tied", "")`；
  - 第 31 行：key 为 `("group", "covfix::cg", "cp_a", '"hi"')`，`context[-1] == '\tcoveritem "cp_a"'`；
  - 第 32 行：key 为 `("group", "covfix::cg", "cp_b", "")`；
  - 第 34 行：`checksum is None`，`key is None`，`metric == "line"`；
  - 第 35 行：`kind == "Frobnicate"`，`metric is None`，`key is None`；
  - `entry_el_text(header, e22)` 等于 `header` 加上第 19、20、21、22 行（各以 `\n` 结尾）；
  - Review Focus 第 2 条：把 `EL_SAMPLE` 的换行换成 `\r\n`、每行末尾加两个空格后，`parse_el` 得到的 `(line, key, context, text)` 与原文完全一致。

- [ ] **Step 2：确认测试失败。**
  运行：`cd dv-debug/skills/vcs-coverage-tool && python3 -m unittest -q test_covq_unit`
  预期：FAIL，报 `AttributeError: module 'covq' has no attribute 'parse_el'`。
- [ ] **Step 3：在 `covq.py` 实现 `ElEntry`、`EL_METRIC`、`el_quoted`、`parse_el`、`entry_el_text`。** 放在 `delta()` 之前。
- [ ] **Step 4：确认测试通过。**
  运行：`python3 -m unittest -q test_covq_unit`
  预期：`OK`。
- [ ] **Step 5：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/covq.py dv-debug/skills/vcs-coverage-tool/test_covq_unit.py
  git commit -m "covq: parse exclusion files into entries with matching keys"
  ```

---

### Task 3: note 机制、读取方跳过 `#` 行、note 文案（纯 Python）

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/covq.py`
- Test: `dv-debug/skills/vcs-coverage-tool/test_covq_unit.py`

**Interfaces:**
- Consumes：Task 2 的 `ElEntry`。
- Produces：
  - `NOTES`：模块级 list。
  - `note(text: str) -> None`：追加 `"# note: " + text`；同一行已存在时不重复加。
  - `emit(header, rows)`：先输出 `NOTES` 里的行（tab 换成空格），再输出表头和各行，然后清空 `NOTES`。
  - `die(code, msg)`：先把 `NOTES` 写到 stderr，再写 `covq: msg`。
  - `run(argv, guard)`：开头清空 `NOTES`。
  - `read_items(path)`、`read_ids(path)`：跳过以 `#` 开头的行。
  - `DROP_REASONS`：dict，失效原因代码对应的文案（见下）。
  - `el_notes(shown: str, vdb: str, n_entries: int, dropped: list) -> list[str]`：返回 note 正文（不带 `# note: ` 前缀）。`dropped` 的元素是 `(ElEntry, code, detail)`。

失效原因文案（写死，`{}` 处填值）：

```python
DROP_REASONS = {
    "no_checksum": "no CHECKSUM line: pynpi ignores such entries, URG still applies them",
    "no_instance": "no instance {scope} in the vdb",
    "no_module": "no instance of module {scope} in the vdb",
    "stale_checksum": "CHECKSUM stale (file {old}, design {new}): RTL changed since the waiver was written",
    "no_item": "CHECKSUM matches but the item no longer exists",
    "unknown": "covq does not recognize this entry; pynpi applied nothing for it",
}
```

`stale_checksum` 的 `detail` 是 `(old, new)`，其他原因的 `detail` 是 `None`。

`el_notes` 的输出，按顺序：

- 每条失效条目一行，最多 20 行：`"{shown}:{line} excluded nothing: {text} ({scope_kind} {scope}): {reason}"`。`text` 去掉首尾空白；`scope_kind` 为 `None` 时，括号部分写 `(no scope)`。
- 超过 20 条时，加一行：`"{shown}: ... and {m} more: {code} x{n}, {code} x{n}"`，按条数从多到少排。
- 最后一行，二选一：
  - `"{shown}: {k} of {n} entries excluded nothing; `covq remap {vdb} {shown}` shows what they map to now"`；
  - 全部失效时：`"{shown}: none of its {n} entries excluded anything (mostly: {最常见原因的文案})"`。
- 没有失效条目时返回 `[]`。

- [ ] **Step 1：写失败的测试。** 新增 `class Notes`：
  - `emit` 加 notes：调用 `note("a\tb")`、`note("a\tb")` 后再 `emit(["x"], [[1]])`，捕获 stdout，结果为 `"# note: a b\nx\n1\n"`，并且之后 `NOTES == []`。
  - `read_items` 读一个前两行是 `# note: x` 的 items 表，得到的行数与没有 note 的版本相同。
  - `read_ids` 读同样的文件，不包含以 `#` 开头的 id。
  - `el_notes("w.el", "simv.vdb", 4, [(e22, "stale_checksum", ("1 2", "3 4"))])`（`e22` 是 Task 2 样例里第 22 行的条目）返回两行：
    - `"w.el:22 excluded nothing: Block 17 \"3928107587\" \"y = 2'd2;\" (INSTANCE covfix.u_dut): CHECKSUM stale (file 1 2, design 3 4): RTL changed since the waiver was written"`
    - ``"w.el: 1 of 4 entries excluded nothing; `covq remap simv.vdb w.el` shows what they map to now"``
  - 全部失效：`el_notes("w.el", "v", 2, [(e22, "no_checksum", None), (e23, "no_checksum", None)])` 的最后一行是 `"w.el: none of its 2 entries excluded anything (mostly: no CHECKSUM line: pynpi ignores such entries, URG still applies them)"`。
  - 截断：25 条 `no_item` 时，返回 20 条明细、一行 `"w.el: ... and 5 more: no_item x5"`，以及汇总行，共 22 行。
  - `no_instance` 的文案里填入作用域名：`"no instance covfix.u_nope in the vdb"`。
- [ ] **Step 2：确认测试失败。**
  运行：`python3 -m unittest -q test_covq_unit`
  预期：FAIL，报 `note` 或 `el_notes` 未定义。
- [ ] **Step 3：实现。** 按 Interfaces 修改 `emit`、`die`、`run`、`read_items`、`read_ids`；新增 `NOTES`、`note`、`DROP_REASONS`、`el_notes`。
- [ ] **Step 4：确认测试通过。**
  运行：`python3 -m unittest -q test_covq_unit`
  预期：`OK`。
- [ ] **Step 5：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/covq.py dv-debug/skills/vcs-coverage-tool/test_covq_unit.py
  git commit -m "covq: '# note:' lines before the header; readers skip them; stale-entry note text"
  ```

---

### Task 4: 逐条检查接入各命令，`exclude` 拒绝过期的 `--out`（THU）

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/covq.py`
- Modify: `dv-debug/skills/vcs-coverage-tool/test_covq.sh`（在 `# ---- fsdbq's background server runs covq too` 一节之前，新增 `# ---- stale waiver entries` 一节）
- Modify: `dv-debug/skills/vcs-coverage-tool/SKILL.md`

**Interfaces:**
- Consumes：`parse_el`、`entry_el_text`、`ElEntry`（Task 2）；`note`、`el_notes`、`die`（Task 3）；现有的 `walk`、`_instances`、`select_tests`、`merge`。
- Produces（Task 6 会用到）：
  - `scope_instances(db, e: ElEntry) -> list[str] | None`：
    - `INSTANCE` 且存在：返回 `[scope]`；
    - `INSTANCE` 但不存在：返回 `[]`；
    - `MODULE`：返回所有 `def_name() == scope` 的实例的 full name（已实测 `def_name()` 返回模块名），没有时返回 `[]`；
    - `covergroup` 或 `None`：返回 `None`，表示全部遍历。
  - `ref_line(t, leaf) -> list[str] | None`：步骤为 `t.unload_exclusion()` → `leaf.handle.set_status_excluded(t, 1)`（返回值不是 1 时返回 `None`；实测有的 line 叶子项会失败）→ `t.save_exclude_file(tmp, "w")` → 读回非 `//` 行（已去行尾空白）→ `t.unload_exclusion()`。临时文件用 `tempfile.mkstemp(suffix=".el")`，读完即删。
  - `check_el(db, t, path: str) -> (entries: list[ElEntry], dropped: list[(ElEntry, code, detail)])`：逐条执行 `unload_exclusion` → 加载一个只含 `entry_el_text` 的临时文件 → 在 `scope_instances`（或全部）和 `[e.metric]`（`None` 时用全部 `METRICS`）里数 `status == "excluded"` 的项。数到 0 就是失效，原因按 spec 的顺序判断：
    1. `checksum is None` → `no_checksum`；
    2. 实例列表为 `[]` → `no_instance` 或 `no_module`；
    3. `metric is None` → `unknown`；
    4. 取该作用域、该指标里第一个能生成参考行的项，参考行的 CHECKSUM 与条目的不同 → `stale_checksum`，`detail` 为 `(旧, 新)`；
    5. 其余 → `no_item`。

    结束时调用 `unload_exclusion()`。作用域不存在时，不能调用 `walk`（它会 `die(2)`）。
  - `prepare(db, tests, els=(), vdb="")`：`els` 是 `(shown, abs_path)` 的列表。合并 test 后，对每个 `.el` 调 `check_el`，并把 `el_notes(shown, vdb, len(entries), dropped)` 的每一行都 `note()` 出去。然后 `unload_exclusion()`，再照旧逐个 `load_exclude_file`。所有调用点（`_leaves`、`hits`、`cmd_asserts`、`cmd_exclude`）都要改，并传入 `a.vdb`。`check_filters` 要同时保留用户输入的原样 `--el` 字符串。
  - `cmd_exclude`：`--out` 已存在时，先对它调 `check_el`。有失效条目时，先 `note()` 出全部明细，再 `die(EXIT_USAGE, "%s has entries that exclude nothing in this vdb (above); rewriting it would drop them: run `covq remap VDB OUT`, then exclude into a new --out" % a.out)`。此时什么都不写。

- [ ] **Step 1：写失败的 THU 测试。** 在 `test_covq.sh` 新增一节：

  ```bash
  # ---- stale waiver entries: each entry that excludes nothing is a '# note:', the table is pynpi's
  T=$(mktemp -d)
  $Q items $V --holes --metric line,tgl > $T/h.tsv
  { printf 'id\treason\n'; row 'NR>1 && (($2=="line" && $3=="covfix.u_dut" && $5==34) || ($2=="tgl" && $3=="covfix.u_dut" && $6=="tied") || ($2=="line" && $3=="covfix.u_dut.g[0].u_leaf")) {print $1"\twaiver test"}' < $T/h.tsv; } > $T/r.tsv
  expect_row "el test waiver" $'excluded\t4' $Q exclude $V --ids $T/r.tsv --out $T/ok.el
  notes() { "$@" 2>/dev/null | grep '^# note: '; }
  [ -z "$(notes $Q summary $V --el $T/ok.el)" ] && pass || fail "a valid el gives no note"
  awk '{l[NR]=$0} END{for(i=1;i<=NR;i++){s=l[i]; if(s ~ /^CHECKSUM/ && l[i+1]=="INSTANCE: covfix.u_dut") sub(/"[0-9]+ /,"\"1111111111 ",s); print s}}' $T/ok.el > $T/stale.el
  L=$(grep -n "y = 2'd2;" $T/stale.el | cut -d: -f1)
  notes $Q summary $V --el $T/stale.el | grep -qF "# note: $T/stale.el:$L excluded nothing: Block" && pass || fail "stale block noted with its line"
  notes $Q summary $V --el $T/stale.el | grep -qF 'CHECKSUM stale (file 1111111111' && pass || fail "stale reason"
  notes $Q summary $V --el $T/stale.el | grep -qF "$T/stale.el: 3 of 4 entries excluded nothing" && pass || fail "stale count"
  expect_row "table is what pynpi applied" $'line\t61\t65\t93.8' $Q summary $V --el $T/stale.el --metric line
  expect_exit "notes keep exit 0" 0 $Q summary $V --el $T/stale.el
  grep -v '^CHECKSUM' $T/ok.el > $T/nosum.el
  notes $Q summary $V --el $T/nosum.el | grep -qF "none of its 4 entries excluded anything (mostly: no CHECKSUM line" && pass || fail "no-checksum file"
  { cat $T/ok.el; awk 'p!="" && $0=="INSTANCE: covfix.u_dut" {getline b; if (b ~ /^Block/) {print p; exit}} {p = /^CHECKSUM/ ? $0 : ""}' $T/ok.el; echo 'INSTANCE: covfix.u_dut'; echo 'Block 99 "1" "nosuch = 1;"'; } > $T/unknown.el
  notes $Q summary $V --el $T/unknown.el | grep -qF 'nosuch = 1;" (INSTANCE covfix.u_dut): CHECKSUM matches but the item no longer exists' && pass || fail "missing item"
  sed 's/^INSTANCE: covfix.u_dut.g\[0\].u_leaf$/INSTANCE: covfix.u_nope/' $T/ok.el > $T/noinst.el
  notes $Q summary $V --el $T/noinst.el | grep -qF 'no instance covfix.u_nope in the vdb' && pass || fail "missing instance"
  sed 's/^INSTANCE: covfix.u_dut.g\[0\].u_leaf$/MODULE: covfix_leaf/' $T/ok.el > $T/mod.el
  [ -z "$(notes $Q summary $V --el $T/mod.el)" ] && pass || fail "module scope applies, no note"
  # readers of saved tables skip the notes
  $Q items $V --el $T/nosum.el > $T/a.tsv; $Q items $V > $T/b.tsv
  expect_exit "delta reads a table with notes" 0 $Q delta $T/a.tsv $T/b.tsv
  expect_exit "hits --ids reads a table with notes" 0 $Q hits $V --ids $T/a.tsv
  # Review Focus 1: no note left over in the server; 5: one note per line for a repeated --el
  [ -z "$(notes $Q summary $V)" ] && pass || fail "no note leaks into the next call"
  [ "$(notes $Q summary $V --el $T/stale.el --el $T/stale.el | wc -l)" -eq "$(notes $Q summary $V --el $T/stale.el | wc -l)" ] && pass || fail "repeated --el, notes once"
  # Review Focus 4: 200 entries (the 4 of ok.el, 50 times) checked quickly
  awk 'BEGIN{n=0} /^\/\//{print; next} {b[++n]=$0} END{for(k=0;k<50;k++) for(i=1;i<=n;i++) print b[i]}' $T/ok.el > $T/big.el
  s=$(date +%s); $Q summary $V --el $T/big.el >/dev/null; [ $(( $(date +%s) - s )) -lt 10 ] && pass || fail "200-entry waiver under 10 s"
  # exclude refuses to rewrite its own --out with stale entries
  cp $T/stale.el $T/st.el; cp $T/ok.el.reasons.tsv $T/st.el.reasons.tsv; cp $T/st.el $T/st.bak
  expect_exit "exclude refuses a stale --out" 1 $Q exclude $V --ids $T/r.tsv --out $T/st.el
  cmp -s $T/st.el $T/st.bak && pass || fail "refused --out untouched"
  $Q exclude $V --ids $T/r.tsv --out $T/st.el 2>&1 >/dev/null | grep -qF 'covq remap' && pass || fail "refusal points to remap"
  rm -rf $T
  ```

- [ ] **Step 2：确认失败。**
  运行：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh`
  预期：新节里出现 `FAIL: stale block noted with its line` 等。
- [ ] **Step 3：实现。** 在 `covq.py` 实现 `scope_instances`、`ref_line`、`check_el`，按 Interfaces 修改 `prepare` 及其调用点、`check_filters`、`cmd_exclude`。
- [ ] **Step 4：确认通过。**
  运行：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh; echo exit=$?`
  预期：`ALL PASS`，`exit=0`。原有的 142 项不受影响。
- [ ] **Step 5：更新 `SKILL.md`。**
  - “Exclusions” 一节加一段，写明三点：
    - pynpi 会丢弃三类条目，且不给任何提示：没有 CHECKSUM、CHECKSUM 与编译不符、条目或实例不存在；URG 对前两类仍然生效。
    - covq 对每个 `--el` 逐条检查，失效的条目以 `# note: <file>:<line> excluded nothing: …` 列出；表格是 pynpi 实际应用后的结果。
    - 有这类 note 时，不要把 covq 的数字当作签核数字，以 URG 为准；可以用 `remap` 迁移（Task 6 补上 `remap` 的说明）。
  - `exclude` 的拒绝条件里加一条：`--out` 里有失效条目（先 `remap`，再写到新的 `--out`）。
  - “Common mistakes” 表加一行：`| 有 "excluded nothing" note 时仍把 covq 的数字当签核数字 | 以 URG 为准，迁移或修正 waiver |`，英文写法与表里其他行一致。
- [ ] **Step 6：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/covq.py dv-debug/skills/vcs-coverage-tool/test_covq.sh dv-debug/skills/vcs-coverage-tool/SKILL.md
  git commit -m "covq: report each --el entry that excludes nothing; exclude refuses a stale --out"
  ```

第一步到此可以单独交付。

---

### Task 5: remap 的纯逻辑，`exclude` 拒绝未确认的理由（纯 Python）

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/covq.py`
- Test: `dv-debug/skills/vcs-coverage-tool/test_covq_unit.py`

**Interfaces:**
- Consumes：`ElEntry`（Task 2）；`read_reasons`（现有）。
- Produces：
  - `remap_result(statuses: list[str]) -> str`：`statuses` 是每个不同候选的状态，已去重，空列表表示没有候选。
    - 空 → `"gone"`；
    - 一个候选：`uncovered` → `"matched"`，`covered` → `"now_covered"`，`excluded` → `"already_excluded"`，其他 → `"not_a_hole"`；
    - 多个候选：至少一个 `uncovered` → `"ambiguous"`，否则 → `"no_hole"`。
  - `draft_reason(e: ElEntry, shown: str) -> str`：返回 `"UNCONFIRMED: " + (e.annotation or "migrated from %s:%d (%s)" % (shown, e.line, e.text.strip()))`，其中所有 `\t` 换成空格。
  - `unconfirmed(reason: str) -> bool`：`reason.strip().lower().startswith("unconfirmed:")`。
  - `read_reasons(path)`：现有检查之后，如果有理由满足 `unconfirmed`，就 `die(EXIT_USAGE, "reasons still marked UNCONFIRMED for %s: check each against the current RTL, then rewrite its reason" % ", ".join(ids))`。
  - `drop_lines(dropped) -> list[int]`：返回 `code in ("stale_checksum", "no_item", "no_instance", "no_module")` 的条目行号，升序排列。

- [ ] **Step 1：写失败的测试。** 新增 `class Remap`：
  - `remap_result([]) == "gone"`；`remap_result(["uncovered"]) == "matched"`；`(["covered"]) == "now_covered"`；`(["excluded"]) == "already_excluded"`；`(["unreachable"]) == "not_a_hole"`；`(["covered", "covered", "uncovered"]) == "ambiguous"`；`(["covered", "excluded"]) == "no_hole"`。
  - `draft_reason(e22, "old.el") == "UNCONFIRMED: y=2 only in debug mode"`。
  - `draft_reason(e23, "old.el") == 'UNCONFIRMED: migrated from old.el:23 (Block 25 "1324430327" "dead <= 1;")'`。
  - Review Focus 第 3 条：一个 `annotation` 为 `"a\tb"` 的条目，`draft_reason` 的结果里没有 `\t`。
  - `unconfirmed(" unconfirmed: x")` 为真；`unconfirmed("confirmed: UNCONFIRMED: x")` 为假。
  - `read_reasons` 读到 `id\treason\nabc\tUNCONFIRMED: x\n` 时引发 `SystemExit`，`code == 1`；读到 `abc\tchecked: x` 时正常返回。
  - `drop_lines([(e22, "stale_checksum", ("1", "2")), (e34, "no_checksum", None), (e35, "unknown", None), (e18, "no_module", None)]) == [18, 22]`。
- [ ] **Step 2：确认失败。**
  运行：`python3 -m unittest -q test_covq_unit`
  预期：FAIL。
- [ ] **Step 3：按 Interfaces 实现。**
- [ ] **Step 4：确认通过。**
  运行：`python3 -m unittest -q test_covq_unit`
  预期：`OK`。
- [ ] **Step 5：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/covq.py dv-debug/skills/vcs-coverage-tool/test_covq_unit.py
  git commit -m "covq: remap result classes, UNCONFIRMED draft reasons, exclude refuses them"
  ```

---

### Task 6: `covq remap`、covfix2 fixture、MCP 与文档（THU）

**Files:**
- Modify: `dv-debug/skills/vcs-coverage-tool/covq.py`
- Create: `dv-debug/skills/vcs-coverage-tool/testdata/covfix2/covfix2.sv`、`testdata/covfix2/covfix_pkg.sv`、`testdata/covfix2/build.sh`
- Modify: `dv-debug/skills/vcs-coverage-tool/test_covq.sh`（新增 `# ---- remap` 一节，放在 Task 4 那一节之后）
- Modify: `dv-debug/skills/vcs-coverage-tool/SKILL.md`
- Modify: `dv-debug/mcp/dv_debug_mcp.py`、`dv-debug/mcp/test_dv_debug_mcp.py`
- Modify: `README.md`（“共 28 个”改为 29）、`docs/dv-extensions.md`（第 23 行的“28 个子命令”改为 29；第 24 行是历史上的验证记录，不改）

**Interfaces:**
- Consumes：`parse_el`、`ElEntry`（Task 2）；`note`、`emit`（Task 3）；`scope_instances`、`ref_line`、`check_el`、`prepare`（Task 4）；`remap_result`、`draft_reason`、`drop_lines`（Task 5）。
- Produces：
  - 子命令用法：`covq remap VDB WAIVER [--tests T] [--draft FILE]`。argparse 的位置参数 `dest` 是 `vdb` 和 `waiver`，所以 MCP 的参数名也是 `vdb` 和 `waiver`。`--tests` 的语义与其他命令相同。不接受 `--scope`、`--metric`、`--el`。
  - 输出列：`el_line result id status metric instance file line entry reason`。

`cmd_remap` 的流程：

1. `--draft` 已存在 → `die(EXIT_USAGE)`，什么都不写。`WAIVER` 不存在 → `die(EXIT_NOT_FOUND)`。
2. `t` 取所选 test 的合并结果，此时不加载任何 `.el`。`entries, dropped = check_el(db, t, waiver)`。然后 `load_exclude_file(waiver)`，pynpi 只会应用其中仍然生效的条目。在这个状态下记下需要的作用域和指标里每一项的状态：`{leaf.id: leaf.status}`。
3. 生成参考行。`ref_line` 会卸载排除，所以必须在第 2 步记完状态之后再做。按 `(实例, 指标)` 缓存，每一项只生成一次。
4. 对每个失效条目：
   - `no_instance` / `no_module` → 一行 `no_scope`；
   - `key is None` → 一行 `unsupported`；
   - 其他：对每个实例（`MODULE` 逐个实例，`covergroup` 不分实例），取参考行的键等于 `e.key` 的项，再按参考行的最后一行（条目行，含序号）分组。每组是一个候选：代表项优先取 `uncovered` 的那一项，候选状态取代表项的状态。然后 `result = remap_result([各候选状态])`：
     - 有候选时，每个候选一行；
     - 没有候选时，一行，`id`、`status`、`file`、`line` 都写 `-`。
5. `reason` 列写 `e.annotation`。
6. 输出 note：
   - `"{shown}: {applied} of {n} entries still apply"`；
   - 有 `MODULE` 条目被配对时：`"MODULE entries are matched per instance: the draft excludes them per instance"`；
   - `drop_lines` 非空时：`"lines to drop from {shown} after migrating: " + " ".join(...)`。
7. 有 `--draft` 时，只写 `result == "matched"` 的行，格式 `id<TAB>draft_reason(e, shown)`，表头 `id\treason`。

covfix2 fixture 的做法：从 THU 取 `~/Projects/fsdb_debug_lab/covfix/covfix.sv` 和 `covfix_pkg.sv`，复制为 `testdata/covfix2/`，再对 `covfix.sv` 做下面 4 处修改，保存为 `covfix2.sv`。这 4 处修改已在 THU 上实测过，用的 diff 就是：

```diff
18,19c18,25
<   logic tied;                                   // HOLE:tgl
<   assign tied = 1'b0;
---
>   logic tied_lo;                                // covfix2: tied renamed
>   assign tied_lo = 1'b0;
>
>   logic extra;
>   always_comb begin                             // covfix2: new block, shifts block/branch numbers
>     extra = 1'b0;
>     if (c) extra = 1'b1;
>   end
25c31
<       S_RUN:  if (a == 4'hf) st <= S_ERR;       // HOLE:fsm
---
>       S_RUN:  if (a == 4'hf) st <= S_DONE;      // covfix2: S_RUN->S_ERR removed
42c48
<     else if (cnt == 2'd3) dead <= 1;            // UNREACH:line
---
>     else if (cnt == 2'd2) dead <= 1;            // covfix2: now reachable
```

`build.sh OUTDIR` 的写法：

```bash
#!/usr/bin/env bash
# Build covfix2.vdb in OUTDIR: covfix with the RTL changed (see covfix2.sv comments); same tests as covfix.
set -e
here=$(cd "$(dirname "$0")" && pwd); cd "$1"
CM=line+cond+fsm+tgl+branch+assert
vcs -full64 -sverilog -cm $CM -cm_dir covfix2.vdb "$here/covfix_pkg.sv" "$here/covfix2.sv" -o simv -l comp.log >/dev/null
./simv -cm $CM -cm_name t_a -l run_a.log >/dev/null
./simv -cm $CM -cm_name t_b +MODE=1 -l run_b.log >/dev/null
./simv -cm $CM -cm_name t_c +MODE=2 -l run_c.log >/dev/null
```

- [ ] **Step 1：建 fixture。** 按上面的做法建好 `testdata/covfix2/` 下的三个文件，`build.sh` 加可执行位。
- [ ] **Step 2：确定 Condition 和 Assert 的配对键。**
  - 在 THU 上，对 `covq items $V --tests t_a --metric cond --holes`（`b && c` 的 cond 空洞只在 t_a 里出现）中的一项，以及对 `--metric assert` 的一项，各自用 `ref_line` 看 pynpi 写出的行。可以写一个只调用 `ref_line` 的小脚本，像 Task 4 那样用 `verdi_env.sh` 的 `$py` 运行。
  - 如果行里带有表达式或断言名这类不随序号变化的文本，就在 `parse_el` 的键表里加上 `Condition`、`Assert` 两行，并在 Task 2 的 `ElParse` 里各加一个断言；否则它们的键保持 `None`（`unsupported`）。
  - 把结论写进提交说明。
- [ ] **Step 3：写失败的 THU 测试。** 新增 `# ---- remap` 一节：

  ```bash
  # ---- remap: stale entries of a covfix waiver, matched against covfix2 (RTL changed)
  T=$(mktemp -d); mkdir $T/c2
  bash $D/testdata/covfix2/build.sh $T/c2 && pass || fail "covfix2 builds"
  V2=$T/c2/covfix2.vdb
  $Q items $V --holes --metric line,branch,fsm,tgl > $T/h.tsv
  { printf 'id\treason\n'; row 'NR>1 && (($2=="line" && $3=="covfix.u_dut" && ($5==25||$5==28||$5==34||$5==42)) || ($2=="branch" && $3=="covfix.u_dut" && $5==25) || ($2=="fsm" && ($7=="states/S_ERR"||$7=="transitions/S_RUN->S_ERR")) || ($2=="tgl" && $3=="covfix.u_dut" && $6=="tied" && $7=="0 -> 1") || ($2=="line" && $3=="covfix.u_dut.g[0].u_leaf")) {print $1"\tx"}' < $T/h.tsv; } > $T/r.tsv
  expect_row "old waiver" $'excluded\t9' $Q exclude $V --ids $T/r.tsv --out $T/old0.el
  awk '/y = 2.d2;/{print "ANNOTATION: \"y=2 only in debug mode\""} {print}' $T/old0.el > $T/old.el
  R=$($Q remap $V2 $T/old.el 2>&1)
  res() { printf '%s\n' "$R" | awk -F'\t' -v e="$1" 'index($9, e) {print $2}' | sort | uniq -c | awk '{print $2"x"$1}' | tr '\n' ' '; }
  [ "$(res 'State S_ERR')" = "matchedx1 " ] && pass || fail "State S_ERR matched ($(res 'State S_ERR'))"
  [ "$(res 'S_RUN ,-,1')" = "matchedx1 " ] && pass || fail "branch arm matched"
  [ "$(res 'st <= S_ERR;')" = "gonex1 " ] && pass || fail "removed statement gone"
  [ "$(res 'st <= S_IDLE;')" = "ambiguousx3 " ] && pass || fail "repeated statement ambiguous ($(res 'st <= S_IDLE;'))"
  printf '%s\n' "$R" | awk -F'\t' 'index($9,"st <= S_IDLE;") {print $4}' | sort | tr '\n' ' ' | grep -qx 'covered covered uncovered ' && pass || fail "ambiguous rows carry status"
  [ "$(res "y = 2'd2;")" = "matchedx1 " ] && pass || fail "shifted block matched"
  printf '%s\n' "$R" | awk -F'\t' 'index($9,"y = 2") {print $10}' | grep -qx 'y=2 only in debug mode' && pass || fail "annotation carried"
  [ "$(res 'dead <= 1;')" = "now_coveredx1 " ] && pass || fail "now covered"
  [ "$(res 'Toggle 0to1 tied')" = "gonex1 " ] && pass || fail "renamed signal gone"
  printf '%s\n' "$R" | grep -qF "# note: $T/old.el: 1 of 8 entries still apply" && pass || fail "leaf entry still applies"
  printf '%s\n' "$R" | grep -qF "# note: lines to drop from $T/old.el after migrating:" && pass || fail "drop list"
  [ "$(printf '%s\n' "$R" | grep -F 'lines to drop' | awk -F': ' '{print $NF}' | wc -w)" -eq 7 ] && pass || fail "seven lines to drop"
  # draft: matched rows, UNCONFIRMED until rewritten
  expect_exit "remap --draft" 0 $Q remap $V2 $T/old.el --draft $T/d.tsv
  [ "$(tail -n +2 $T/d.tsv | wc -l)" -eq 3 ] && pass || fail "three matched rows in the draft"
  [ "$(tail -n +2 $T/d.tsv | cut -f2 | grep -c '^UNCONFIRMED: ')" -eq 3 ] && pass || fail "draft reasons UNCONFIRMED"
  expect_exit "exclude refuses an unconfirmed draft" 1 $Q exclude $V2 --ids $T/d.tsv --out $T/new.el
  [ ! -e $T/new.el ] && pass || fail "refusal writes nothing"
  sed 's/\tUNCONFIRMED: /\tchecked against covfix2: /' $T/d.tsv > $T/ok.tsv
  expect_row "confirmed draft excludes" $'excluded\t3' $Q exclude $V2 --ids $T/ok.tsv --out $T/new.el
  [ -z "$($Q summary $V2 --el $T/new.el 2>/dev/null | grep '^# note: ')" ] && pass || fail "migrated waiver applies fully"
  expect_exit "draft never overwrites" 1 $Q remap $V2 $T/old.el --draft $T/d.tsv
  expect_exit "missing waiver" 2 $Q remap $V2 $T/nosuch.el
  rm -rf $T
  ```

- [ ] **Step 4：确认失败。**
  运行：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh`
  预期：新节出现 `FAIL`，因为还没有 `remap` 子命令，argparse 报用法错误。
- [ ] **Step 5：实现 `cmd_remap`。** 在 `build_parser` 加 `remap` 子命令（位置参数 `vdb`、`waiver`，选项 `--tests`、`--draft`），加入 `DB_COMMANDS`，并让 `check_filters` 也能处理只有 `--tests` 的子命令。
- [ ] **Step 6：确认 THU 测试通过。**
  运行：`bash dv-debug/skills/vcs-coverage-tool/run_tests.sh; echo exit=$?`
  预期：`ALL PASS`，`exit=0`。
- [ ] **Step 7：改 MCP，先写测试。**
  - 在 `test_dv_debug_mcp.py` 的 `test_tools_list` 里，把 `assertEqual(len(tools), 28)` 改为 29，并加上：
    - `assertFalse(tools["cov_remap"]["annotations"]["readOnlyHint"])`
    - `assertEqual(tools["cov_remap"]["inputSchema"]["required"], ["vdb", "waiver"])`
    - `assertEqual(sorted(tools["cov_remap"]["inputSchema"]["properties"]), ["cwd", "draft", "tests", "vdb", "waiver"])`
  - 运行 `python3 dv-debug/mcp/test_dv_debug_mcp.py`，预期失败：readOnlyHint 为 True。
- [ ] **Step 8：改 `dv_debug_mcp.py`。**
  - `build_tools` 里 `ann = dict(WRITES, idempotentHint=False) if cmd in ("exclude", "remap") else READ_ONLY`。
  - `DESCRIBE` 加：`"cov_remap": "Waiver (.el) entries that no longer apply in this vdb, each matched to what it is now (matched, ambiguous, now_covered, gone, ...); draft writes the matched ones as an id<TAB>reason file for cov_exclude, every reason marked UNCONFIRMED until checked against the new RTL."`
  - 再运行 `python3 dv-debug/mcp/test_dv_debug_mcp.py`，预期 `OK`。`test_every_parameter` 会自动覆盖 `cov_remap` 的参数映射。
- [ ] **Step 9：更新文档。**
  - `SKILL.md` 的问题表加一行：`| Which waiver entries no longer apply, and what are they now? | remap V W.el (--draft d.tsv) |`。
  - Exclusions 一节写清迁移流程：`remap --draft` → 逐条对照新 RTL，把 `UNCONFIRMED: …` 改写成确认后的理由 → `exclude --ids d.tsv --out <new flow>.el` → 按 note 列出的行号，删掉项目 `.el` 里的旧行。还要写明：没有 CHECKSUM 的条目和认不出的条目不进删行清单，因为 URG 仍然应用它们。
  - Columns 一节加 `remap` 的列与各个 `result` 的含义，取自 spec 的结果表。
  - `README.md` 和 `docs/dv-extensions.md` 的工具数改为 29。
- [ ] **Step 10：全部重跑。**
  运行：
  - `bash dv-debug/skills/vcs-coverage-tool/run_tests.sh; echo exit=$?`，预期 `ALL PASS`、`exit=0`；
  - `python3 dv-debug/mcp/test_dv_debug_mcp.py`，预期 `OK`。
- [ ] **Step 11：提交。**
  ```bash
  git add dv-debug/skills/vcs-coverage-tool/covq.py dv-debug/skills/vcs-coverage-tool/test_covq.sh \
          dv-debug/skills/vcs-coverage-tool/testdata/covfix2 dv-debug/skills/vcs-coverage-tool/SKILL.md \
          dv-debug/skills/vcs-coverage-tool/test_covq_unit.py \
          dv-debug/mcp/dv_debug_mcp.py dv-debug/mcp/test_dv_debug_mcp.py README.md docs/dv-extensions.md
  git commit -m "covq: remap stale waiver entries to the current design, draft for exclude"
  ```

---

## 收尾

- 删掉 THU 上本次设计期间建的临时目录 `~/spike_covannotate`，确认没有遗留进程：`ps -u zhangyw -o pid,args | grep spike_covannotate`。
- 部署到正式目录 `~/Tools/fsdb_tool` 不在本计划内，按 `docs/deploy.md` 另行操作。
