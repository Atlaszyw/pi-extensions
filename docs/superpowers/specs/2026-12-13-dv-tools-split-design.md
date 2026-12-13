# dv-tools：把工具和 MCP 从 skill 包里拆出来（设计）

日期：2026-12-13 · 范围：新包 `dv-tools`，以及 `dv-debug`、`dv-vp`、`dv-rampup` 三个 skill 包里所有指向工具的地方

## 为什么做

用户要的是：**让其他 agent（Claude Code、Codex 或任何 MCP 客户端）也能直接通过 MCP 用这些工具**，不必装 pi，也不必读我们的 skill。

现在做不到，原因有两个。

- **工具藏在 skill 目录里。** fsdbq 和 slang_db、rtlq 在 `dv-debug/skills/fsdb-tool/`，covq、objq、fsdbrc 各在一个 skill 目录。MCP server 在 `dv-debug/mcp/`，由 `dv-debug/extensions/mcp.ts` 注册。用工具就得装整个 dv-debug skill 包。
- **MCP 工具的说明默认读者看过 skill。** server 说明写的是 "read the fsdb-tool, … skills before the first call"，rtlq 没有 MCP 工具。

同一个原因也造成了第二批的 rtlq 副本：dv-vp、dv-rampup 要用 rtlq，只能各复制一份。

## 目标、非目标、反目标

**目标**

- 新建 pi 包 `dv-tools`，内容是查询工具（fsdbq 及 slang_db、rtlq、covq、objq、fsdbrc）、MCP server、注册它的 pi 扩展和平铺安装脚本。它不依赖任何 skill 包。
- MCP 工具的说明要能独立使用：不读 skill 也能用对。新增 `rtl_*` 工具，覆盖 rtlq 的全部命令。
- 在 Claude Code 里一条 `claude mcp add` 就能用；其他 stdio MCP 客户端照同样方式配置。
- skill 包（dv-debug、dv-vp、dv-rampup）只留 skill、参考文档、子代理、编排命令和**流程脚本**。skill 通过 MCP 工具名或命令名调用工具，不再通过 skill 目录路径。
- 删掉 rtlq 的两份副本。

**非目标**

- 流程脚本不进 dv-tools，也不做成 MCP 工具：chkgen（`generating-behavior-checkers/chkgen.py` 和 `chklib/`）、`vplan.py` 和 `vplanlib/`、`stimplan.py` 和 `stimlib/`、`dvmas.sh`、`verification-planning/dispatch.py`、`rampup.sh` 和 `rampup_lint.awk`。它们读写流程自己的产物，跟着 skill 文本一起改。
- 不改变任何工具的行为和输出。这次只是搬家和改说明，外加 `rtl_*` MCP 工具。
- 不做 pip 或 npm 打包。dv-tools 仍是本仓库里的一个目录，用 `pi install ./dv-tools` 安装，或者在别的 agent 里直接指向这个目录。
- `personalize` 包的 slang-lint skill 不动，它有自己的 vcs-compat.f。

**反目标（做成这样就算失败）**

- skill 包能单独装，但调用工具时悄悄失败。各 SKILL.md 的前置条件写明要装 dv-tools（命令要在 PATH 上）。shell 里直接调用工具时，找不到就报 `command not found`，配合前置条件说明已经够用。Python 流程脚本把工具当库导入时，找不到要打印一句明确的说明（"dv-tools not found: …"），不能悄悄降级。
- 其他 agent 通过 MCP 拿到的工具，说明里引用只有 skill 里才有的概念。
- 搬家后测试变少了：每个现有测试都要随代码搬过去并继续运行，包括 THU 上的集成测试和一致性对比。

## 做法（用户选定）

选的是 A：新建 dv-tools 工具包，流程脚本留在 skill 包里。

另外两个方案都没选：
- **B**：只让现有 MCP 在 pi 之外也能用，不搬文件。没有真正解耦，副本也还在。
- **C**：把流程脚本也做成 MCP 工具。流程脚本离开 skill 的步骤说明几乎用不对，而且很多会写文件。

## 设计

### 1. 目录结构

```
dv-tools/
  package.json            pi 包：extensions ./extensions（没有 skills）
  README.md               在 pi、Claude Code、其他 MCP 客户端里怎么接上；每个工具一句话；环境变量
  extensions/dv-tools.ts  注册 MCP server "dv-tools"；设置 DV_TOOLS，把 dv-tools/bin 加到 PATH 前面
  bin/                    fsdbq covq objq fsdbrc rtlq：指向各工具的启动脚本
  mcp/                    dv-tools-mcp（启动脚本）、dv_tools_mcp.py、executables、test_dv_tools_mcp.py
  fsdb-tool/              fsdbq、fsdb_tool.py、fsdbq_core.py、fsdbq_client.py、verdi_env.sh、
                          slang_db.py、vcs-compat.f、rtlq.py、rtlq.md、测试、testdata、run_tests.sh、sync.sh
  vcs-coverage-tool/      covq、covq.py、测试、sync.sh、run_tests.sh
  fsdb-class-objects/     objq、objq.py、fsdbobj_client.py、fsdbobj.cpp、build_fsdbobj.sh、测试
  fsdb-rc/                fsdbrc、fsdbrc.py、测试
  scripts/install-tools.sh   THU 平铺安装（原 dv-debug/scripts/install-tools.sh）
```

四个工具目录**保留原名**。这样现有的同级相对引用不用改：objq 找 `../fsdb-tool/fsdbq`，covq 的 sync 复制 `../fsdb-tool/...`，测试里的 `..` 路径也一样。

`dv-debug/scripts/sync-rtlq.sh` 删除，`dv-debug/mcp/` 和 `dv-debug/extensions/` 也删除。dv-debug 的 `package.json` 去掉 `extensions`。

### 2. skill 包里留下什么

- **dv-debug**：10 个 skill 的 SKILL.md、reference 和 prompts 照旧。
  - fsdb-tool、vcs-coverage-tool、fsdb-class-objects、fsdb-rc 四个 skill 目录只剩文档，以及**检查文档的测试**（`test_skill_docs.py` 这类）。这些测试从 dv-tools 读工具源码：先找 `DV_TOOLS`，再找仓库里的同级目录 `../../../dv-tools`。都找不到时跳过并说明，不算通过。
  - chkgen 和 chklib 留在 generating-behavior-checkers。
- **dv-vp**：删除 `vplan-tools/rtlq/` 和 scan-rtl 的 `testdata/scan/err.sv.txt` 之外的副本。scan.py 按下面第 4 节的规则找 rtlq，找不到就用 grep 引擎，并在 stderr 说明。
- **dv-rampup**：删除 `ramping-up-on-legacy-rtl/rtlq/`。文档改为调用 `rtlq` 命令，或 MCP 工具 `rtl_*`。

### 3. MCP server（`dv-tools/mcp/dv_tools_mcp.py`）

- **名字**：server 名 `dv-tools`，启动脚本 `dv-tools-mcp`。
- **环境变量**：`DV_TOOLS_OUT`、`DV_TOOLS_TOOL_DIR`、`DV_TOOLS_PROGRESS`、`DV_TOOLS_PYTHON`、`DV_TOOLS_MCP=0` 替代原来的 `DV_DEBUG_*`。旧名仍然认：新名没设时读旧名，这样已有配置不会坏。
- **mcp.json 覆盖**：pi 本身就让 mcp.json 里同名（`dv-tools`）的条目覆盖扩展注册的 server，例如经 ssh 在别的机器上跑 server。扩展不解析 mcp.json，不处理旧名 `dv-debug`。已有的 `dv-debug` 条目指向的 `dv-debug/mcp/dv-debug-mcp` 会被删掉，所以 `docs/deploy.md` 和 README 写一段迁移说明：把条目改名为 `dv-tools`，路径改为 `dv-tools/mcp/dv-tools-mcp`。（是否保留一个转发用的旧启动脚本，见文末"待用户决定"。）
- **新增 `rtl_*` 工具**：每个 rtlq 命令一个，共 12 个，即 `rtl_tree`、`rtl_ports`、`rtl_params`、`rtl_signals`、`rtl_procs`、`rtl_drivers`、`rtl_loads`、`rtl_depends`、`rtl_fsm`、`rtl_clocks`、`rtl_cdc`、`rtl_uninit`。
  - 参数为 `cwd`、`sources`（源参数列表）、`cmd`（整条编译命令）、命令自己的名字参数和选项。
  - 参数从 rtlq 的命令行定义生成，和现有工具一样。rtlq 要补一个 argparse 风格的参数描述，或者由 MCP 侧按 `rtlq.USAGE` 和 `_ARITY` 生成，由实现者决定。
  - 工具总数从 38 增加到 50。
- **说明要自足**：
  - server 的 `instructions` 和每个工具的说明都只用工具自己的概念：FSDB、信号名写法、时间写法、`@T`、`--clk`、退出码、`# note:` 行。
  - 最常用的规则写进 server 说明：时间带单位；名字用全层次名；输出是 TSV，开头可能有 `# note:` 行；退出码 2 表示名字不对，3 表示没有设计库或许可证。
  - 不再要求"先读 skill"。改成一句：在 pi 里装了 dv-debug skill 时，那里有调试流程。
- **测试**：`test_dv_tools_mcp.py` 由 `test_dv_debug_mcp.py` 搬来，期望 50 个工具；新增 rtl 工具的调用测试，对比结果和命令行一致。另加一个测试：server 说明和工具说明里不出现 "skill"，那一句指路的话除外。

### 4. skill 怎么找到工具

- **pi 里**：dv-tools 扩展加载时设置 `process.env.DV_TOOLS`（如果已经设了就不覆盖），并把 `<dv-tools>/bin` 加到 `PATH` 最前面。pi 的 bash 工具每次执行都带上 `process.env`（`getShellEnv`，pi 1.10.0），子代理是新的 pi 进程，也会加载这个扩展。所以 skill 里直接写 `fsdbq …`、`rtlq …`。
- **pi 之外**（Claude Code 等）：
  - 用 MCP；
  - 要用命令行，就把 `<路径>/dv-tools/bin` 加进 PATH。`DV_TOOLS` 只给 Python 导入用，单设它不会让命令可用。README 写明。
- **Claude Code**：本机的 `~/.claude/skills/*` 是指向仓库 skill 的软链接，docs/dv-extensions.md 写明这是支持的用法。这个用法要继续能用命令行，这是我的决定。新增 `dv-tools/scripts/setup-claude.sh`，它做三件事：
  - `claude mcp add --scope user dv-tools -- <绝对路径>/dv-tools/mcp/dv-tools-mcp`；
  - 把 `bin/*` 链接到 `~/.local/bin`（本机已在 PATH 上）；
  - 输出它做了什么。

  脚本可以重复运行，已有的链接如果指向别处就不覆盖，并提示。docs/dv-extensions.md 的 Claude Code 一节同步更新。
- **Python 流程脚本作为库导入**，例如 scan-rtl 导入 rtlq、chkgen 的 lint 导入 slang_db。查找顺序是：
  1. 仓库里的同级目录：从脚本的 **realpath** 往上找含 `dv-tools/fsdb-tool/slang_db.py` 的目录。用 realpath 是因为 `~/.claude/skills/*` 是指向仓库的软链接。
  2. `$DV_TOOLS/fsdb-tool`；
  3. `~/Tools/fsdb_tool`，即平铺安装。

  同级目录排第一（我的决定）：pi 里的 dv-tools 扩展会把 `DV_TOOLS` 设成主仓库那一份。如果它排第一，在 worktree 里跑测试或改 rtlq 时，就会悄悄用到主仓库的代码。

  这个查找逻辑只写一份，放在一个很小的 `dvtools_path.py` 里。流程包各带一份副本，由测试保证一致，与原来 rtlq 副本的做法相同但小得多。另一种做法是每处各写几行，由实现者选择，但三处的行为必须一样。
- **找不到时**：给出一句说明。scan-rtl 退回 grep，并在 stderr 说明。chkgen lint 给 `s2/slang-skipped`，原因写"dv-tools not found (set DV_TOOLS)"。skill 文档在"前置条件"里写明需要 dv-tools。
- **skill 文本里的写法**：
  - `Q=<this skill's directory>/fsdbq` 改成 `Q=fsdbq`；
  - `<fsdb-tool dir>/fsdbq` 改成 `fsdbq`；
  - `objq` 等同理；
  - `rtlq` 的 `python3 <dir>/rtlq.py` 改成 `rtlq`。
  - MCP 写法（`fsdb_value cwd=…`）保持不变。

### 5. 安装与部署

- 根目录 `install.sh` 照旧遍历所有包，dv-tools 自然在内。
- README：
  - 包表里加 dv-tools；
  - 说明 dv-debug、dv-vp、dv-rampup 用工具时需要 dv-tools；
  - MCP 一节改为 dv-tools，并写 Claude Code 的接法：`claude mcp add dv-tools -- <路径>/dv-tools/mcp/dv-tools-mcp`。
- THU 平铺安装：`dv-tools/scripts/install-tools.sh` 内容不变，只改相对路径，结果仍是 `~/Tools/fsdb_tool`。检查器流程的 `remote.fsdbq` 默认值不变。
- 各工具的 `sync.sh` 和 `run_tests.sh` 随目录搬家，路径相应调整。

### 6. 验证

- 本机：所有搬过去的测试在新位置通过，包括 slang_db、rtlq、fsdbq_core、MCP、objq、covq、fsdbrc 的单元测试；dv-debug 的文档测试从新位置读工具源码也通过；chkgen、vplan-tools、scan-rtl、dvmas、stimplan、rampup 套件和搬家前结果相同（原有的 test_schema、test_rampup 失败数不变）。
- THU：fsdbq 403 条加一致性对比、covq 160 条、objq 163 条，在新目录结构下通过。
- MCP 独立可用：
  - 在一个只有 dv-tools 的临时 pi 环境里，或者直接用 stdio 测试，启动 server、列出 50 个工具、调用 `rtl_tree` 和 `fsdb_info` 都成功；
  - 在 Claude Code 里运行 `setup-claude.sh` 后，做一次手工验收并记录结果：通过 MCP 调用一次 `rtl_tree`；在 bash 里经链接的 skill 用命令行跑一次，例如 `fsdbq info` 和 `rtlq tree`。
- 搬家前后对比 `git ls-files`：每个文件要么在新位置，要么是有意删除（MCP 和扩展的旧位置、rtlq 副本、sync-rtlq.sh），没有文件丢失。

## 留给实现者

- `rtl_*` 工具参数的生成方式（见第 3 节）。
- `dvtools_path.py` 是做成共享副本，还是每处各写几行。
- bin/ 里的启动脚本是符号链接还是小 shell 脚本：考虑 Windows 和 git 的符号链接处理，倾向小 shell 脚本。
- 每次搬家提交的拆分方式：先 `git mv`，再改路径，以便 git 跟踪文件历史。

## 待用户决定

1. **以哪个分支为基础。** `worktree-objq-split`（PR #4）比 main 多 54 个提交，main 也已经有它没有的 7 个提交（personalize）。`worktree-covq-stale-waivers` 有 10 个提交没进任何地方，内容是新增 `cov_remap`，工具数变成 51，几乎改到了这次要搬的每个 covq 和 MCP 文件。三种顺序：
   - 先把 PR #4 和 covq-stale-waivers 都并进 main，再从 main 拆分（推荐，搬家只做一次，不用跨 `git mv` 变基）；
   - 在当前分支上直接拆分，covq-stale-waivers 以后再跨搬家变基；
   - 其他顺序。
2. **Mac 或服务器上是否有名为 `dv-debug` 的 MCP 配置。** 有的话，是保留一个转发用的 `dv-debug/mcp/dv-debug-mcp`（dv-debug 包里多留一个小文件），还是只写迁移说明、到时候手动改。
