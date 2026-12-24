# dv-tools

dv-tools 是一组仿真调试和 RTL 查询的命令行工具，外加一个 MCP server，把这些工具包装成 MCP 工具。它不依赖任何 skill 包。pi、Claude Code、OpenCode、Codex 等任何 MCP 客户端都可以直接调用；dv-debug、dv-vp、dv-rampup 里的 skill 也调用它。

| 命令 | MCP 工具 | 用途 |
|---|---|---|
| `fsdbq` | `fsdb_*` | FSDB 波形：取值、变化、逐拍表、X 源头、驱动某信号的 RTL 语句；需要 Verdi |
| `vcdq` | `vcd_*` | VCD 波形：与 `fsdbq` 一致的读取接口（info/scopes/sigs/value/changes/sample/find/xscan/last-activity）；不需要 Verdi |
| `objq` | `obj_*` | FSDB 里的类对象（UVM 组件、事务），不需要 Verdi license |
| `covq` | `cov_*` | VCS 覆盖率库：洞、哪条测试覆盖了某项、增量、豁免文件 |
| `fsdbrc` | `fsdb_rc` | 生成 Verdi 的 signal.rc 视图 |
| `rtlq` | `rtl_*` | 只读 RTL、不需要仿真：层次、端口、参数、信号位宽、驱动/读取、组合依赖、时钟域；用 slang 分析 |

一共 52 个 MCP 工具。各工具的完整说明：`fsdb-tool/rtlq.md`（rtlq）；其余工具的用法在 dv-debug 的 skill 文档里。

## 需要

- Python 3.6 或更新。
- slang：给 `rtlq`，以及 fsdbq 的 drivers、loads 等追溯命令。按顺序找 `FSDBQ_SLANG`、PATH、`~/.local/bin/slang`。
- Verdi：给 `fsdbq`、`covq`、`fsdbrc`，从环境变量或 `~/.bashrc` 里读 `VERDI_HOME` 或 `NOVAS_HOME`。`objq` 只在第一次运行时用 Verdi 编译一个小程序。

## 在 pi 里

```
pi install <仓库>/dv-tools
```

装好后会做三件事：
- 注册 MCP server `dv-tools`，工具在需要时通过 tool_search 加载；
- 把 `dv-tools/bin` 放到 pi 执行的 shell 命令的 PATH 里，所以可以直接运行 `fsdbq`、`rtlq` 等命令；
- 把 `DV_TOOLS` 设为本目录。

`/mcp` 里应该显示 `dv-tools: connected, 52 tools (deferred)`。如果不想注册 server，设 `DV_TOOLS_MCP=0`。

## 在 Claude Code 里

```
<仓库>/dv-tools/scripts/setup-claude.sh
```

这个脚本做两件事：
- 用 `claude mcp add --scope user` 注册 server，所有项目都能用；
- 把 `bin/*` 链接到 `~/.local/bin`。

这样，`~/.claude/skills` 里链接进来的 skill 也能直接在命令行运行这些工具。脚本可以重复运行：已经存在的配置保持不变；同名但不是本包的命令不会被覆盖，脚本会提示出来。

## 在 OpenCode 里

```
<仓库>/dv-tools/scripts/setup-opencode.sh
```

这个脚本做两件事：
- 在 OpenCode 的全局配置里注册 server：已有 `opencode.jsonc` 或 `opencode.json`（按 `XDG_CONFIG_HOME`，默认 `~/.config/opencode`）就改已有文件，都没有就新建 `~/.config/opencode/opencode.json`。新配置写在 `mcp.servers.dv-tools`，已有旧格式 `mcp.dv-tools` 的保持原布局；原有字段、注释和 JSONC 的尾随逗号都保留。
- 把 `bin/*` 链接到 `~/.local/bin`（与 Claude Code 脚本相同）。

脚本可以重复运行：已经注册且路径一致的保持不变，指向别的 checkout 的条目会改到本目录。OpenCode 也会直接读取 `~/.claude/skills`，所以那里链接进来的 skill 不用再复制一份。

## 其他 MCP 客户端

server 通过 stdio 通信，启动命令是 `<仓库>/dv-tools/mcp/dv-tools-mcp`，不需要参数。例如 `.mcp.json`：

```json
{ "mcpServers": { "dv-tools": { "command": "/path/to/pi-extensions/dv-tools/mcp/dv-tools-mcp" } } }
```

要在另一台机器上运行（比如波形和 Verdi 在服务器上），可以用 ssh：`"command": "ssh", "args": ["HOST", "<那台机器上的仓库>/dv-tools/mcp/dv-tools-mcp"]`。在 pi 里，把这样一个名为 `dv-tools` 的条目写进 mcp.json，它就会代替本机的 server。

## 环境变量

| 变量 | 作用 |
|---|---|
| `DV_TOOLS_OUT` | MCP 保存输出的目录，默认 `~/fsdbq_out/mcp-<时间>-<pid>` |
| `DV_TOOLS_TOOL_DIR` | 改用一个平铺安装的工具目录 |
| `DV_TOOLS_PROGRESS` | 长查询每隔几秒报告一次进度，默认 10 |
| `DV_TOOLS_PYTHON` | 运行 server 用的 Python |
| `DV_TOOLS_MCP=0` | pi 里不注册 server |
| `DV_TOOLS` | 本包的目录；pi 扩展会设置它；其他包的流程脚本靠它找到这里 |

旧名 `DV_DEBUG_OUT`、`DV_DEBUG_TOOL_DIR`、`DV_DEBUG_PROGRESS`、`DV_DEBUG_PYTHON`、`DV_DEBUG_MCP` 仍然有效，只在新名没有设置时才读。

## 平铺安装

```
scripts/install-tools.sh [目录]
```

它把 fsdbq、vcdq、covq、objq、fsdbrc、rtlq 以及它们加载的文件，都复制到同一个目录里，默认是 `~/Tools/fsdb_tool`。这样的目录可以用来部署到服务器、给 `DV_TOOLS_TOOL_DIR` 指向，其他包的流程脚本找不到本包时也会用它。

## 从 dv-debug 迁移

工具和 MCP server 原来放在 dv-debug 包里。迁移时注意以下几点：
- server 改名为 `dv-tools`，启动脚本是 `dv-tools/mcp/dv-tools-mcp`。如果 mcp.json 里有名为 `dv-debug` 的条目，要改名，路径也要改，因为旧的启动脚本已经删除了。
- skill 里调用工具，改为直接写命令名，或者用 MCP 工具，不再写某个 skill 目录下的路径。
- 只装 dv-debug、不装 dv-tools 时，skill 里的命令会提示 `command not found`。

## 测试

在本机运行以下测试：

- `fsdb-tool/` 目录下：`python3 -m unittest test_slang_db test_rtlq test_fsdbq_core`
- `vcd-tool/` 目录下：`python3 -m unittest test_vcdq`
- `mcp/` 目录下：`python3 test_dv_tools_mcp.py`
- `fsdb-class-objects/` 目录下：`python3 -m unittest test_objq_unit`
- `vcs-coverage-tool/` 目录下：`python3 -m unittest test_covq_unit test_covq_daemon`
- `fsdb-rc/` 目录下：`python3 -m unittest test_fsdbrc`
- `scripts/` 目录下：`python3 -m unittest test_dvtools_path test_setup_claude test_setup_opencode`
- 本包根目录下：`node --experimental-strip-types --no-warnings test/test_extension.mjs`

在服务器上运行：各工具目录下的 `run_tests.sh`。它会先把文件同步到 THU 的 `~/$TDIR`，再在那里跑集成测试。fsdbq 加上 `PARITY=1`，还会把 slang 和 KDB 的结果对照一遍。

集成测试读取 THU 上 `~/Projects/fsdb_debug_lab/` 中的设计。这些设计由 `lab/` 生成，各目录在 THU 上只读：

- `fixture/`：`lab/fixture/rebuild.sh`，检查用 `check_fixture.sh`
- `covfix/`（covq 用）：`lab/covfix/rebuild.sh`，检查用 `check_covfix.sh`；`lab/covfix/spike/` 是当初探 pynpi cov 接口用的脚本
- `cases/`（带种子 bug 的用例）：`lab/gen_cases.sh`，用 `lab/check_cases.sh` 检查。`lab/src/` 和 `lab/src_soc/` 是用例的源码，生成时先在本机展开 `BUG_*` 条件编译、去掉答案标记，再推到 THU。答案表写到 `$SCRATCH`（默认 `${TMPDIR:-/tmp}/fsdb_debug_lab`），不放进仓库，也不上传 THU。`lab/tools/test_strip_bugs.sh` 可在本机运行。
