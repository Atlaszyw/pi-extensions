# pi-extensions

我的 pi coding agent 扩展合集：数字验证（DV）的一组扩展（接手陌生 RTL、写验证计划、看波形和覆盖率定位问题），压缩模型选择，以及把这些扩展和第三方扩展打成离线包、装到不能联网的服务器上的工具。每个包目录是一个独立的 pi 包。

| 包 | 内容 | 命令 |
|---|---|---|
| `compaction-model` | 用指定的 provider/模型做上下文压缩（自动压缩和 `/compact`），对话模型不变；说明见 `compaction-model/README.md` | `/compaction-model` |
| `bg-process` | 后台进程管理：`process` 工具（start/output/wait/write/kill…），进程退出或输出匹配时主动通知 agent，bash 命令超过 60 秒自动转后台，拦截 bash 里的 `&`/`nohup`；单扩展、无 npm 依赖；说明见 `bg-process/README.md` | `/ps` |
| `dv-rampup` | 陌生 RTL 模块的 ramp-up 分析：结构拓扑、设计模式、行为、完整性审计（5 个 skill、5 个子代理） | `/ramp-up` |
| `dv-vp` | 验证计划全流程：特性提取、方法分配、覆盖模型、TB 架构、计划评审、追溯审计、覆盖代码、激励架构、DV MAS（17 个 skill、18 个子代理） | `/vp-orchestrator`、`/dv-mas` |
| `dv-debug` | 波形调试（FSDB）、覆盖率库查询（VCS vdb）、Verdi signal.rc 视图，DUT 行为检查器的生成、映射、分诊（10 个 skill），以及把 fsdbq/covq/fsdbrc 包成工具的 MCP server | – |

`dv-rampup` 和 `dv-vp` 互相引用对方的 skill，要一起装。

## 安装

```sh
git clone https://github.com/Atlaszyw/pi-extensions.git ~/Projects/pi-extensions
cd ~/Projects/pi-extensions
pi install ./compaction-model
pi install ./bg-process
pi install ./dv-rampup
pi install ./dv-vp
pi install ./dv-debug
```

pi 直接从这些目录加载，`git pull` 之后重启 pi 或 `/reload` 即可生效。按需挑着装，各包互不依赖，只有 `dv-rampup` 和 `dv-vp` 要一起装。

子代理（`agents/`）和编排命令需要 [pi-subagents](https://github.com/nicobailon/pi-subagents)：

```sh
pi install git:github.com/nicobailon/pi-subagents
```

## 依赖

- Python 3：各 skill 的脚本只用标准库
- `fsdb-tool` / `vcs-coverage-tool` / `debugging-with-waveforms`：Verdi（通过 Verdi 自带的 Python NPI 读 FSDB 和 vdb）；`fsdb-class-objects` 另需 g++（首次使用时编译一个读类对象的小程序）
- `generating-behavior-checkers` 一组：slang，以及 VCS + UVM 跑 smoke
- `dv-rampup`：可选 `pyslang`（`pip install pyslang`），有它结构和数据流分析更准

## dv-debug 的 MCP server

`dv-debug/mcp/dv-debug-mcp` 是一个 stdio MCP server，把 fsdbq（波形）、covq（覆盖率）、fsdbrc（signal.rc）的每个子命令包成一个工具：`fsdb_value`、`fsdb_timeline`、`cov_items`、`fsdb_rc` 等，共 28 个。

- 工具参数由命令行工具自己的 argparse 定义生成，调用结果和命令行完全一致；fsdbq 的后台进程照常工作：FSDB/KDB 常驻，covq 的命令也在同一个后台里运行，两者共用一个 Verdi license，只有第一次调用需要签出（约 10 秒）。
- timeline、errors、value、sample、changes、cov_items 的输出会自动保存：`fsdb_rc` 不传输入时直接用本会话保存的结果，`cov_delta` 用两份保存的 items 表做比较，不再需要 `| tee` 或 `> file`。
- 只用 Python 标准库，Python 3.6 及以上即可（Verdi 自带的 Python 也行）。
- **pi**：装上 dv-debug 包就会自动注册（exposure 为 `deferred`，调试时由 tool_search 按需加载）。设置 `DV_DEBUG_MCP=0` 可以不注册。
- **Verdi 在另一台机器上**：在 `~/.pi/agent/mcp.json` 里写一个同名条目，它会覆盖扩展的注册：
  ```json
  { "mcpServers": { "dv-debug": { "command": "ssh", "args": ["HOST", "<那台机器上的 dv-debug>/mcp/dv-debug-mcp"], "exposure": "deferred", "timeout": 600 } } }
  ```
- **Claude Code**：`claude mcp add dv-debug -- ~/Projects/pi-extensions/dv-debug/mcp/dv-debug-mcp`
- 环境变量：`DV_DEBUG_OUT`（保存输出的目录，默认 `~/fsdbq_out/mcp-<时间>-<pid>`）、`DV_DEBUG_TOOL_DIR`（改用一个平铺安装的工具目录）、`FSDBQ_LICENSE`（只列出提供 NPI 的 license 服务器，缩短第一次签出的时间）、`FSDBQ_DAEMON=0`（不用后台，每次调用单独签 license）。
- 行为检查器流程在远程机器上调用 `~/Tools/fsdb_tool/fsdbq`，用 `dv-debug/scripts/install-tools.sh [目录]` 在那台机器上平铺安装。
- 测试：`python3 dv-debug/mcp/test_dv_debug_mcp.py`（不需要 Verdi），`python3 dv-debug/skills/fsdb-tool/test_skill_docs.py`（文档里的每条命令和工具调用都要能被真实 parser 解析）。

## 离线打包

`offline/` 把这里的包和第三方扩展（pi-subagents、pi-goal-x）打成两个离线包，复制到不能联网的服务器上安装（服务器不需要 npm）：

```sh
cd offline
./sync.sh                       # 扩展包：pi-subagents、pi-goal-x、compaction-model
./sync.sh --conf skills.conf    # skill 包：dv-rampup、dv-vp、dv-debug
```

配置里本仓库的目录都是相对路径，仓库 clone 到哪里都能打包。在 Mac 上怎么准备、服务器上怎么安装，见 `docs/offline-bundle.md`。

## 目录约定

```
dv-xxx/
  package.json   # "pi": {skills, prompts, extensions}；"pi-subagents": {agents}
  skills/        # 每个子目录一个 skill（SKILL.md）
  agents/        # pi-subagents 子代理定义
  prompts/       # 编排命令（prompt 模板）
```

skill 之间按同级目录互相定位（`<skill>/../<other-skill>`），同一个包里的 skill 不要拆开放。

## 在 Claude Code 里用

把各个 skill 目录链接到 `~/.claude/skills/`：

```sh
for d in ~/Projects/pi-extensions/dv-*/skills/*/; do ln -sfn "$d" ~/.claude/skills/; done
```
