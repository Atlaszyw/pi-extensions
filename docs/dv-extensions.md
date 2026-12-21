# DV 扩展：dv-rampup、dv-vp、dv-debug

skill 按流程分成 3 个 extension：本仓库的 `dv-rampup/`、`dv-vp/`、`dv-debug/`。每个目录本身就是一个完整的 pi 包：`package.json`、`skills/`、`agents/`（子代理，由 `subagents` 包派发）、`prompts/`（编排命令），dv-debug 还有 `extensions/` 和 `mcp/`。部署方式和其他包一样，见 `deploy.md`。

| extension | skill | 子代理 | 编排命令 | 依赖 |
|---|---|---|---|---|
| **dv-rampup** | ramping-up-on-legacy-rtl 及其 4 个阶段 skill（共 5 个） | structural-topology、pattern-classification、behavior-analysis、flow-tracer、completeness-audit | `/ramp-up` | dv-vp（子代理都用到 vplan-tools） |
| **dv-vp** | verification-planning、vplan-tools、特征提取、方法分配、覆盖率模型、TB 架构、计划评审、追溯审计、writing-coverage-code、designing-verification-environment，以及 stimulus 规划的 7 个（共 17 个） | feature-extraction、extraction-scout/worker、method-assignment、coverage-planning/worker/implementation/fill、tb-architecture、plan-review、traceability-audit、mas-*（7 个），共 18 个 | `/vp-orchestrator`、`/dv-mas` | dv-rampup（流程里会引用） |
| **dv-debug** | debugging-with-waveforms、fsdb-tool、fsdb-rc、fsdb-class-objects、vcs-coverage-tool（共 5 个） | – | – | dv-tools（工具和 MCP） |
| **dv-tools** | 没有 skill：fsdbq、objq、covq、fsdbrc、rtlq 和它们的 MCP server（51 个工具） | – | – | – |

- **本机直接改仓库就行**：本机 pi 已经用 `pi install` 把 `~/Projects/pi-extensions` 下的 personalize（原 compaction-model）、dv-rampup、dv-vp、dv-debug 作为本地包装上了（2026-12-14 拆分后还要加装 dv-tools：`pi install ~/Projects/pi-extensions/dv-tools`，否则 dv 系列 skill 用到的命令和 MCP 工具都没有），pi 直接从这些目录加载，改完重启 pi 或执行 `/reload` 就生效。改完提交并推送，Mac 上 `git pull` 后把文件夹拷到服务器。
- **仓库的来历**：2026-12-01 新建，原名 dv-extensions，同日改名为 pi-extensions，并把 compaction-model 从 `~/Projects/pi` 移了进来（那个目录不是 git 仓库，现在只留一个说明；GitHub 会把旧仓库地址重定向过来）。2026-12-02 起不再打 tar 包，改为整个文件夹拷到服务器（`deploy.md`）。各个 skill 原来的开发历史没有推到 GitHub，因为旧历史里有清华 license 服务器的地址。这些历史（main、stimulus-skills、feat/behavior-checker-skills 三个分支，共 95 个提交）归档在本机的裸仓库 `~/Projects/dv-skills-history.git`，例如可以用 `git -C ~/Projects/dv-skills-history.git log feat/behavior-checker-skills` 查看。
- `.superpowers/`、`.removed/`、`__pycache__/` 都写进了 `.gitignore`，不进仓库。
- **新加 skill**：放进对应 extension 的 `skills/<名字>/` 下，同组内仍按同级目录互相引用。新子代理按 `subagents/README.md` 里的格式（与 pi-subagents 相同）放进 `agents/`，新编排命令放进 `prompts/`。
- **子代理的格式**（从 opencode 一次性转换过来，以后直接维护这个格式）：
  - `tools:` 用逗号分隔，例如 `read, grep, find, ls, bash, edit, write`
  - 需要再派发子代理的，写 `allowNestedSubagents: true`
  - skill 白名单写 `skills: a, b`，同时写 `inheritSkills: false`
  - `systemPromptMode: append`，保留 pi 自带的工具说明
  - 转换时 `plan-review` 原来的 shell="ask" 改成了允许（pi 的子代理不能交互），edit 仍然禁止。
- **编排命令**：`/ramp-up`、`/vp-orchestrator`、`/dv-mas` 在主会话里运行，用仓库里的 `subagents` 包派发子代理（2026-12-02 起替代第三方的 pi-subagents）。命令后面跟的文字会放到提示末尾作为任务，例如 `/ramp-up 分析 rtl/foo.sv`。没装 `subagents` 时，这些编排命令派发不出子代理。`/vp-orchestrator` 对 `traceability-audit` 用的“续接”就是 `subagent` 工具的 `resume`。
- **同级目录在组内依然成立**：`verification-planning/dispatch.py` 以及文档里 `../<skill>` 这类路径照常可用。组与组之间只按名字引用。搬迁前后各跑了一遍全部测试，结果完全一致。
- **dv-debug 带一个 MCP server**（2026-12-01 起；fsdbq/covq 原来在 `~/Projects/fsdb-waveform-skills` 单独开发，已经合并进来；2026-12-17 它的测试设计生成脚本搬到 `dv-tools/lab/`，那个仓库已删除）：fsdbq、covq、fsdbrc 的 29 个子命令都是工具（`fsdb_value`、`cov_items`、`fsdb_rc` 等），装上 dv-debug 后 pi 自动注册，调试时由 tool_search 按需加载。服务器上需要 Verdi（fsdbq/covq 自己加载 Verdi 环境），以及 3.6 以上的 python3；没有的话会自动改用 Verdi 自带的 Python。用法、ssh 远程配置、Claude Code 配置见仓库根目录的 README。
  - 已验证：本机 pi 能连上 server，28 个工具全部注册；断网安装到全新的 pi 配置目录后同样能连上；在清华服务器上用真实的 Verdi（Python 3.14 和 Verdi 自带的 3.6）跑通了单元测试和波形/覆盖率查询；DeepSeek 在 pi 里自己通过 tool_search 找到工具，答对了一个失败用例的错误、取值和驱动语句。
  - 2026-12-14 起 MCP server 和工具搬到了 **dv-tools** 包（server 名 `dv-tools`，51 个工具，新增只读 RTL 的 `rtl_*`）。skill 用命令名或 MCP 调用工具，不再写 skill 目录里的路径。说明见 `dv-tools/README.md`。
  - covq 也在 fsdbq 的后台进程里运行（2026-12-01 起），两个工具共用一个 Verdi license：只有第一次调用要签出（清华服务器上约 10 秒），之后每次调用都在 1 秒内。参数里带 `/dev/fd/N`（bash 的 `<(...)`）的调用会改为直接运行，因为后台打不开调用方的文件描述符。
- dv-memory 已经删除（2026-12-10，实际用处不大）：包、它的设计和计划文档、`docs/dv-memory-research/` 一起去掉了，本机 pi 也已卸载。备份（含当时未提交的改动和 `docs/dv-memory-optimization.md`）在 `~/Projects/pi-extensions/.removed/dv-memory-20261210.tar.gz`（已加入 `.gitignore`）。它写过的 agent 记忆（`~/.pi/agent/memory/`）也已删除。服务器上装过的，要在那边执行 `pi remove <pi-extensions 目录>/dv-memory`。
- **依赖**：dv-rampup 和 dv-vp 互相引用对方的 skill，**应该一起装**；dv-debug 可以单独装。连接 THU 服务器的 `thu-remote-eda` skill 只在本机用，是 pi 的本地 skill（`~/.pi/agent/skills/thu-remote-eda/`，`~/.claude/skills/` 里的链接也指向它），不在这个仓库里。
- **Claude Code 照常可用**：`~/.claude/skills` 是一个普通目录，里面是指向 `~/Projects/pi-extensions/*/skills/*` 的软链接，Claude Code 自己的 `synced/` 也在里面。以后新加 skill，要在这里补一个软链接，Claude Code 才能看到。工具要另外接上：运行一次 `dv-tools/scripts/setup-claude.sh`（注册 MCP server `dv-tools`，并把 `fsdbq`、`rtlq` 等命令链接到 `~/.local/bin`）。
- **OpenCode 也能用**：工具运行 `dv-tools/scripts/setup-opencode.sh`（在全局 `~/.config/opencode/opencode.json(c)` 写 `mcp.servers.dv-tools`，已有旧格式 `mcp.dv-tools` 就原地更新，并链接 `bin/*`）；OpenCode 自动读取 `~/.claude/skills`，已经链接的 skill 不用再复制。本机没装 opencode，脚本由 `dv-tools/scripts/test_setup_opencode.py` 验证。
- analyse-tool 已经删除，其他 skill 里对它的引用也清理掉了。备份在 `~/Projects/pi-extensions/.removed/analyse-tool-20261201.tar.gz`（已加入 `.gitignore`）。
- 行为检查器流程（generating-behavior-checkers、extracting-checker-rules、mapping-checker-signals、writing-behavior-checkers、triaging-checker-failures）已经删除（2026-12-14）：personalize 的注释拦截不许模型往代码里加注释，而生成的 checker 要求带注释，用户选择删掉整个流程。备份在 `~/Projects/pi-extensions/.removed/behavior-checkers-20261213.tar.gz`（已加入 `.gitignore`）。THU 上它生成过的 `chkgen_*` 目录还在，dv-tools 的 slang/KDB 一致性测试用到其中两个 daidir。
- opencode 已经从本机删除（2026-12-01）：配置、数据（包括会话记录和 `auth.json`）、state 目录，以及 `config.fish` 里的 PATH 设置。
