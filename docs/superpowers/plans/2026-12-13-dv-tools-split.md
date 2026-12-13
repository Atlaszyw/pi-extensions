# dv-tools 拆分 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal：** 把查询工具和 MCP server 从 dv-debug 搬进独立的 pi 包 `dv-tools`。其他 agent 可以直接通过 MCP 用这些工具（新增 `rtl_*` 工具），skill 包里只留 skill 和流程脚本。

**Architecture：**
- 四个工具目录用 `git mv` 原名搬进 `dv-tools/`。MCP server 和 pi 扩展也一起搬过去。
- 扩展做两件事：把 `dv-tools/bin` 加进 PATH，并设置 `DV_TOOLS`。
- 流程脚本通过一个小模块 `dvtools_path.py` 找到 dv-tools。查找顺序依次是：仓库里的同级目录（按 realpath 找）、`$DV_TOOLS`、`~/Tools/fsdb_tool`。

**Tech Stack：** Python 3.6 兼容（工具和 MCP），只用标准库；bash；pi 扩展用 TypeScript；slang 12.2。

**Spec：** `docs/superpowers/specs/2026-12-13-dv-tools-split-design.md`

## Global Constraints

- 工具的行为和输出不变，只搬家、改路径、改说明，外加 `rtl_*`。
- 每个现有测试都随代码搬过去，并在新位置通过；THU 上 fsdbq（含一致性对比）、covq、objq 的集成测试都通过。
- 工具和 MCP 的代码保持 Python 3.6 兼容、只用标准库。
- 文件移动用 `git mv`，先移动后修改，以便 git 跟踪历史。
- MCP server 名为 `dv-tools`。环境变量用 `DV_TOOLS_*`，旧名 `DV_DEBUG_*` 在新名未设时继续有效。不解析 mcp.json，不保留转发用的旧启动脚本。
- MCP 工具数为 51：39 个加上 12 个 `rtl_*`。
- dvtools_path 的查找顺序依次是：仓库同级目录（从脚本的 realpath 往上找含 `dv-tools/fsdb-tool/slang_db.py` 的目录）、`$DV_TOOLS`、`~/Tools/fsdb_tool`（平铺安装：文件直接在这个目录里）。

## Review Focus

1. 在 worktree 里运行、而 pi 的 `DV_TOOLS` 指向主仓库时，流程脚本和测试应该用 worktree 自己的 dv-tools。由 Task 4 的 `test_sibling_beats_DV_TOOLS` 验证。
2. 从 `~/.claude/skills/*` 软链接进来的 skill 目录运行时，dvtools_path 应该能按 realpath 找到 dv-tools。由 Task 4 的 `test_found_through_a_symlinked_skill` 验证。
3. MCP 启动脚本经软链接调用、或者 cwd 与仓库无关时（比如 Claude Code 里），server 仍然要找到工具。由 Task 2 的 `test_launcher_through_symlink` 验证。
4. 旧的环境变量名（`DV_DEBUG_TOOL_DIR`、`DV_DEBUG_OUT`）继续有效。由 Task 2 的 `test_old_env_names` 验证。
5. `bin/` 下的命令经 `~/.local/bin` 软链接调用时，找到的是真实的工具。由 Task 2 的 `test_bin_through_symlink` 验证。

---

### Task 1: 搬家（git mv）并修好路径

**Files：**
- Move（`git mv`）：
  - `dv-debug/skills/{fsdb-tool,vcs-coverage-tool,fsdb-class-objects,fsdb-rc}/` 下除 `SKILL.md` 和 `fsdb-tool/test_skill_docs.py` 之外的所有文件，移到 `dv-tools/<同名目录>/`；
  - `dv-debug/mcp/dv-debug-mcp` 移到 `dv-tools/mcp/dv-tools-mcp`；
  - `dv-debug/mcp/dv_debug_mcp.py` 移到 `dv-tools/mcp/dv_tools_mcp.py`；
  - `dv-debug/mcp/test_dv_debug_mcp.py` 移到 `dv-tools/mcp/test_dv_tools_mcp.py`；
  - `dv-debug/mcp/executables` 移到 `dv-tools/mcp/executables`；
  - `dv-debug/extensions/mcp.ts` 移到 `dv-tools/extensions/dv-tools.ts`；
  - `dv-debug/scripts/install-tools.sh` 移到 `dv-tools/scripts/install-tools.sh`。
- Create：`dv-tools/package.json`（`{"name":"dv-tools","private":true,"keywords":["pi-package"],"pi":{"extensions":["./extensions"]}}`）。
- Modify：
  - `dv-debug/package.json`：去掉 `extensions`；
  - `dv_tools_mcp.py` 的 `SRC`：改为 `dirname(HERE)/<tool>`；
  - `dv-tools-mcp` 找 `verdi_env.sh` 的路径；
  - `executables` 的条目；
  - `install-tools.sh` 的 `$s` 路径；
  - `dv-debug/skills/fsdb-tool/test_skill_docs.py`：工具源码从 `../../../dv-tools/<tool>` 读；
  - `test_covq_daemon.py` 和 `test_rtlq.py` 里的相对路径；
  - chkgen 的 `lint._slang_db` 和 `dispatch._rtlq_path`：暂时改指 `../../../dv-tools/fsdb-tool`，Task 4 再换成 dvtools_path。

**Interfaces：**
- Produces：上面列出的目录结构；`dv_tools_mcp.SRC = {"fsdbq": <dv-tools>/fsdb-tool, "covq": …/vcs-coverage-tool, "fsdbrc": …/fsdb-rc, "objq": …/fsdb-class-objects}`。

- [ ] **Step 1：记录搬家前的文件清单**：`git ls-files dv-debug > <workspace>/before.txt`。
- [ ] **Step 2：执行 `git mv`**，单独提交：`git commit -m "dv-tools: move the query tools, the MCP server and its pi extension out of dv-debug (git mv only)"`。这个提交不改内容，测试可能失败。
- [ ] **Step 3：修好路径**（见 Files），运行：
  - `cd dv-tools/fsdb-tool && python3 -m unittest test_slang_db test_rtlq test_fsdbq_core`
  - `cd dv-tools/mcp && python3 test_dv_tools_mcp.py`
  - `cd dv-tools/fsdb-class-objects && python3 -m unittest test_objq_unit`
  - `cd dv-tools/vcs-coverage-tool && python3 -m unittest test_covq_unit`
  - `cd dv-tools/fsdb-rc && python3 -m unittest test_fsdbrc`
  - `cd dv-debug/skills/fsdb-tool && python3 test_skill_docs.py`
  - `cd dv-debug/skills/generating-behavior-checkers && python3 -m unittest discover -s tests`

  预期全部 OK。
- [ ] **Step 4：核对文件清单**：before.txt 里每个文件，要么还在 dv-debug，要么在 dv-tools 的对应位置，`git ls-files` 能找到。运行 `python3 - <<'EOF' … EOF` 做这个比对，预期输出 `missing: 0`。
- [ ] **Step 5：提交**：`git commit -m "dv-tools: paths after the move (tests pass in the new place)"`。

### Task 2: pi 扩展、bin 命令、环境变量改名

**Files：**
- Modify：
  - `dv-tools/extensions/dv-tools.ts`：注册 server `dv-tools`（`DV_TOOLS_MCP=0` 时不注册，旧名 `DV_DEBUG_MCP` 也认）；`process.env.DV_TOOLS ??= <dv-tools 目录>`；把 `<dv-tools>/bin` 加到 PATH 前面（已有就不重复加）；
  - `dv_tools_mcp.py`：`env(name)` 先读 `DV_TOOLS_<name>`，再读 `DV_DEBUG_<name>`，用于 `TOOL_DIR`、`OUT`、`PROGRESS`；docstring 改为新名；
  - `dv-tools-mcp`：`DV_TOOLS_PYTHON`，旧名 `DV_DEBUG_PYTHON` 也认；
  - `executables`：加上 `bin/*`。
- Create：`dv-tools/bin/{fsdbq,covq,objq,fsdbrc,rtlq}`。每个都是小 sh 脚本：用 `readlink -f "$0"` 找到真实位置，再 `exec` 对应的工具（rtlq 是 `exec python3 <dir>/../fsdb-tool/rtlq.py "$@"`）。
- Test：`dv-tools/mcp/test_dv_tools_mcp.py` 新增测试类 `TestPackaging`。

- [ ] **Step 1：写失败测试**
  - `test_bin_launchers`：五个 bin 命令不带参数运行，退出码等于直接运行对应工具时的退出码，stderr 和直接运行一样以 usage 开头。
  - `test_bin_through_symlink`：在临时目录里建软链接 `fsdbq -> dv-tools/bin/fsdbq` 后运行，结果与直接运行相同。
  - `test_launcher_through_symlink`：经软链接、并在 `/` 作为 cwd 下启动 `dv-tools-mcp`，发 `initialize` 和 `tools/list`，返回的工具数等于 `len(build_tools())`。
  - `test_old_env_names`：`DV_DEBUG_TOOL_DIR` 指向一个假工具目录时，server 用那里的工具；`DV_TOOLS_TOOL_DIR` 同时设置时以新名为准。
- [ ] **Step 2：运行 `python3 test_dv_tools_mcp.py`**，预期新测试失败。
- [ ] **Step 3：实现**（见 Files）。
- [ ] **Step 4：运行**，预期全部 OK。
- [ ] **Step 5：做扩展的冒烟检查**：用 node 以类型剥离方式加载 `dv-tools.ts`，传入一个假的 `pi` 对象（只记录 `registerMcpServer` 的调用）。检查三件事：注册名是 `dv-tools`、`process.env.DV_TOOLS` 被设置、PATH 以 `<dv-tools>/bin` 开头。node 不支持类型剥离时跳过，记一条 Ruling。检查脚本放在 `dv-tools/extensions/test_dv_tools.mjs`。
- [ ] **Step 6：提交**：`git commit -m "dv-tools: pi extension puts bin/ on PATH and sets DV_TOOLS; bin launchers; DV_TOOLS_* env names (DV_DEBUG_* still read)"`。

### Task 3: `rtl_*` MCP 工具与自足的说明

**Files：**
- Modify：
  - `dv-tools/fsdb-tool/rtlq.py`：加 `build_parser() -> argparse.ArgumentParser`，只用来描述参数。每个命令一个子解析器：
    - 位置参数按 `_ARITY`：`tree`/`params`/`fsm`/`clocks`/`cdc`/`uninit` 是 `inst`（可选），`ports`/`signals`/`procs` 是 `inst`，`drivers`/`loads` 是 `signal`，`depends` 是 `signal` 和 `frm`；
    - `sources` 是 `nargs="*"`；
    - 选项 `--cmd`、`--top`、`--scope`、`--max`，以及各命令自己的 `--depth`、`--match`、`--through-regs`。

    `main()` 仍用自己的 `parse()`。
  - `dv_tools_mcp.py`：
    - `build_tools()` 加入 `rtl_<cmd>`（`depends` 对应 `rtl_depends`），family 为 `rtlq`，`SRC["rtlq"] = SRC["fsdbq"]`，`tool_path("rtlq")` 指向 `rtlq.py`，由解释器运行；
    - 每个 `rtl_*` 都在 `DESCRIBE` 里写一句话；
    - 重写 `INSTRUCTIONS`：只用工具自己的概念（时间带单位、全层次名、TSV 与 `# note:`、退出码 2/3、`cwd`），加一句 `rtl_*` 只要 RTL（`sources` 或 `cmd`），最后一句 "In pi, the dv-debug skills hold the debugging procedures."；
    - `cov_remap` 的说明改成自足。
  - `EXIT_MEANING["rtlq"] = {1: "usage", 2: "a name not in the design", 3: "slang unavailable or no AST"}`。
- Test：`test_dv_tools_mcp.py`。

- [ ] **Step 1：写失败测试**
  - `test_tool_count`：工具数为 51，所有 `rtl_*` 都在。
  - `test_rtl_call_matches_cli`：在 `dv-tools/fsdb-tool` 目录调用 `rtl_tree`（参数 `sources=["testdata/slang/rtl"]`）和 `rtl_depends`（`signal="top.rdy"`、`frm="top.vld"`、`sources=[…]`），输出与命令行 `rtlq` 相同。
  - `test_rtl_sources_with_options`：`sources=["-f","<tmp>/files.f"]` 能用。
  - `test_descriptions_stand_alone`：`INSTRUCTIONS` 和所有工具说明里都没有 "skill"，那句指路的话除外。
- [ ] **Step 2：运行**，预期失败。
- [ ] **Step 3：实现**。
- [ ] **Step 4：运行 `python3 test_dv_tools_mcp.py && cd ../fsdb-tool && python3 -m unittest test_rtlq`**，预期 OK。
- [ ] **Step 5：提交**：`git commit -m "dv-tools MCP: rtl_* tools (rtlq), self-contained instructions and descriptions"`。

### Task 4: dvtools_path，删掉 rtlq 副本

**Files：**
- Create：`dv-tools/scripts/dvtools_path.py`（原件），`find(rel: str) -> str|None` 和 `why() -> str`。
  - `rel` 是要找的文件，例如 `"fsdb-tool/slang_db.py"`。找到时返回它所在的目录，平铺安装时返回 `~/Tools/fsdb_tool`。
  - `why()` 返回 `"dv-tools not found (install the dv-tools pi package or set DV_TOOLS)"`。
- 副本：`dv-debug/skills/generating-behavior-checkers/chklib/dvtools_path.py`、`dv-vp/skills/vplan-tools/vplanlib/dvtools_path.py`。
- Delete：`dv-vp/skills/vplan-tools/rtlq/`、`dv-rampup/skills/ramping-up-on-legacy-rtl/rtlq/`、`dv-debug/scripts/sync-rtlq.sh`；`test_rtlq.TestCopies` 改为检查 dvtools_path 的两份副本与原件一致。
- Modify：
  - chkgen 的 `lint._slang_db`、`dispatch._rtlq_path`，scan.py 的 `_rtlq`：用 `dvtools_path.find`。找不到时：scan-rtl 打印 `NOTE: slang engine unavailable (<why()>)`；lint 给出 `s2/slang-skipped: <why()>`；dispatch 不给 rtlq 那一行。
  - `test_rampup.sh` 的 bundle 测试：先找 PATH 上的 `rtlq`，再找 `../../../dv-tools/fsdb-tool/rtlq.py`。
- Test：`dv-tools/scripts/test_dvtools_path.py`。

- [ ] **Step 1：写失败测试**
  - `test_sibling_beats_DV_TOOLS`：临时目录里放两个假的 dv-tools，脚本位于其中一个的同级位置，`DV_TOOLS` 指向另一个；`find` 应返回同级那个。
  - `test_found_through_a_symlinked_skill`：用软链接 `<tmp>/claude/skills/x -> <repo>/dv-debug/skills/generating-behavior-checkers`，从链接路径导入的副本也找到仓库里的 dv-tools。
  - `test_DV_TOOLS_then_flat_install`：没有同级目录时用 `$DV_TOOLS`；`$DV_TOOLS` 也没有时，用把 HOME 换成临时目录后的 `~/Tools/fsdb_tool`。
  - `test_not_found_says_why`。
  - `test_copies_identical`。
  - scan 测试 `test_no_dv_tools_falls_back`：用一份拷到临时目录、旁边没有 dv-tools 的 vplan-tools，并清空 DV_TOOLS 和 HOME，stderr 出现 "dv-tools not found"。
- [ ] **Step 2：运行**，预期失败。
- [ ] **Step 3：实现并删除副本。**
- [ ] **Step 4：运行**：`dv-tools/scripts/test_dvtools_path.py`、`test_rtlq`、chkgen 全部测试、`dv-vp/skills/vplan-tools`（`test_scan_rtl` 和三个 sh 套件）、`test_rampup.sh`（失败数仍为原有的 44），预期都通过。
- [ ] **Step 5：提交**：`git commit -m "dvtools_path: flow scripts find dv-tools (sibling, DV_TOOLS, flat install); rtlq copies removed"`。

### Task 5: skill 文本改为命令名或 MCP

**Files：**
- Modify：
  - dv-debug 的 `fsdb-tool`、`vcs-coverage-tool`、`fsdb-class-objects`、`fsdb-rc`、`debugging-with-waveforms` 的 SKILL.md 和 reference：
    - `Q=<this skill's directory>/fsdbq` 改成 `Q=fsdbq`，`<fsdb-tool dir>/fsdbq` 改成 `fsdbq`；`covq`、`objq`、`fsdbrc` 同理；
    - `python3 <this skill's directory>/rtlq.py` 改成 `rtlq`；
    - 各 SKILL.md 加一行前置条件："Needs the dv-tools package (its commands on PATH; in pi installing it is enough)."
  - `mapping-guide.md` 第 2 节：`R="python3 <rtlq>"` 改成 `R=rtlq`；dispatch 的 rtlq 那一行改为 `` `rtlq`（dv-tools） ``。
  - dv-vp：`scan-rtl.md`、`vplan-tools/SKILL.md`、`extracting-verification-features/SKILL.md` 里的 `rtlq/rtlq.py` 改成 `rtlq`，或 MCP 的 `rtl_*`。
  - dv-rampup：`rtlq-usage.md` 改为 `RQ=rtlq`；`ramping-up-on-legacy-rtl/SKILL.md` 的前置条件改为 dv-tools。
  - `test_skill_docs.py` 的 STALE 规则加入：`this skill's directory>/(fsdbq|covq|objq|fsdbrc)`、`<fsdb-tool dir>`、`<fsdb-rc dir>`、`rtlq/rtlq.py`、`python3 <rtlq>`。
- [ ] **Step 1：先在 `test_skill_docs.py` 里加 STALE 规则**，运行后应列出所有旧写法，测试失败。
- [ ] **Step 2：改文本**，然后运行 `test_skill_docs.py`、chkgen 的 `test_skill_text`/`test_docs`/`test_dispatch`、dv-vp 的 skill 文本测试（如果有）和 `test_rampup.sh`，预期通过（rampup 失败数仍为 44）。
- [ ] **Step 3：提交**：`git commit -m "skills: call the tools by command name or MCP; prerequisites name dv-tools"`。

### Task 6: 文档、部署与验收

**Files：**
- Create：
  - `dv-tools/README.md`：在 pi、Claude Code、其他 MCP 客户端里怎么接上；每个工具一句话；环境变量；旧名的迁移说明。
  - `dv-tools/scripts/setup-claude.sh`：运行 `claude mcp add --scope user dv-tools -- <绝对路径>/mcp/dv-tools-mcp`，并把 `bin/*` 链接到 `~/.local/bin`。已有同名链接指向别处时不覆盖，给出提示。可以重复运行。
- Modify：
  - 根目录 `README.md`：包表加 dv-tools，MCP 一节改为 dv-tools（51 个工具），依赖说明，删掉 rtlq 副本那条；
  - `docs/deploy.md`：`/mcp` 应显示 `dv-tools: connected, 51 tools (deferred)`，并加旧 `dv-debug` 条目的迁移说明；
  - `docs/dv-extensions.md`：Claude Code 一节写明运行 setup-claude.sh；
  - 各工具的 `sync.sh`/`run_tests.sh`，以及 `install-tools.sh`：检查路径，确保搬家后可用。
- [ ] **Step 1：THU 验收**，在后台运行：
  - `cd dv-tools/fsdb-tool && PARITY=1 TDIR=Tools/fsdb_tool_slang bash run_tests.sh`
  - `cd ../vcs-coverage-tool && TDIR=Tools/fsdb_tool_slang bash run_tests.sh`
  - `cd ../fsdb-class-objects && TDIR=Tools/fsdb_tool_slang bash run_tests.sh`

  预期：fsdbq 403 条加 PARITY OK，covq 213 条，objq 163 条，全部通过。
- [ ] **Step 2：MCP 独立验收**：直接用 stdio 启动 `dv-tools/mcp/dv-tools-mcp`，发 `initialize`、`tools/list`（51 个），再调用 `rtl_tree`。把输出记进台账。
- [ ] **Step 3：Claude Code 验收**：运行 setup-claude.sh 会改用户的 Claude Code 配置和 `~/.local/bin`，执行前先征得用户同意，不同意就只记录"未在本机执行"。执行后，在 Claude Code 里调用一次 `rtl_tree`，并在 bash 里运行 `fsdbq info …` 和 `rtlq tree …`。
- [ ] **Step 4：运行本机完整套件**（同 Task 4 Step 4，外加 objq、covq、fsdbrc 的单元测试和 MCP 测试），预期全部通过。
- [ ] **Step 5：提交**：`git commit -m "docs: dv-tools README, deploy migration note, Claude Code setup"`。
