# pi-extensions

我的 pi coding agent 扩展合集：数字验证（DV）的一组扩展（接手陌生 RTL、写验证计划、看波形和覆盖率定位问题）和个性化设置（压缩模型选择、防止恢复正在运行的会话、不让模型往代码里加注释）。每个包目录是一个独立的 pi 包，都没有 npm 依赖。整个文件夹可以拷到不能联网的服务器上安装。

| 包 | 内容 | 命令 |
|---|---|---|
| `personalize` | 个性化设置，共用 `~/.pi/agent/personalize.json`：上下文压缩（自动压缩和 `/compact`）改用指定的 provider/模型，对话模型不变；上下文用到 `上限 - keepRecentTokens` 时就在后台生成压缩摘要（学 opencode 的 `reserved`，keep 用 pi 设置里的 `compaction.keepRecentTokens`），正常对话不受影响，到 pi 真正压缩时直接切到已算好的摘要；`/resume` 窗口里标出正在别的 pi 里打开的会话，不让恢复，启动时打开了这样的会话就警告（集群上跨节点也成立）；模型用 edit / write 往代码里加注释时拒绝这次修改，让它去掉注释重交（`/comments allow` 可放开）；原名 `compaction-model`；另带个人常用 skill：`slang-lint`（用 slang 做 lint 和编译检查，可直接复用 VCS filelist）；说明见 `personalize/README.md` | `/compaction-model`、`/comments` |
| `subagents` | 子代理：`subagent` 工具把任务交给有名字的子代理，每个在单独的 pi 进程里运行，可并行、嵌套、续接；dv-rampup / dv-vp 的子代理和编排命令靠它派发；替代 pi-subagents，无 npm 依赖；说明见 `subagents/README.md` | `/subagents` |
| `bg-process` | 后台进程管理：`process` 工具（start/output/wait/write/kill…），进程退出或输出匹配时主动通知 agent，bash 命令超过 60 秒自动转后台，拦截 bash 里的 `&`/`nohup`；输入框上方实时监视输出，长输出只给模型关键行摘要，定时检查进展（模型按任务时长自动定间隔，也可在面板里选）；底部状态栏上一行的进程信息、`[Move to background]` 和 `[Processes]`（紧接在 intercom 的 `[Group chat]` 右边，同一行） 和进程面板用鼠标操作，面板里也有快捷键（`Esc` 返回和关闭、方向键、`Enter`、翻页），界面来自 `tui-kit`；单扩展、无 npm 依赖；说明见 `bg-process/README.md` | – |
| `intercom` | 同一文件夹下 pi 会话之间的通信：`intercom` 工具（list/send/ask/reply/pending/status），会话互相发消息、提问并等回复；消息先写进项目里的 `.pi/intercom/` 收件箱，再用带鉴权的 TCP 门铃通知，节点间网络不通时退回轮询；为 LSF 集群设计（节点不固定、共享 NFS、作业可能被 bkill）；底部状态栏上一行的 `[Group chat]`（bg-process 的进程信息和 `[Processes]` 紧接在它右边，同一行）打开浮动聊天窗口，用鼠标操作，窗口里也有快捷键（`Esc` 关闭、`Tab` 切标签、翻页），界面来自 `tui-kit`；单扩展、无 npm 依赖；说明见 `intercom/README.md` | `/intercom` |
| `output-guard` | 输出拦截：工具输出、模型回复和 `!` 命令输出里出现 SSH 密钥（OpenSSH/PEM/PuTTY 私钥、SSH 公钥）时拦下，替换成不含密钥的错误说明，不送进模型也不写入会话；系统提示提醒模型别读密钥文件；`/output-guard` 可切换 block/allow；单扩展、无 npm 依赖；说明见 `output-guard/README.md` | `/output-guard` |
| `token-ps` | Token/s 速率计算：流式生成期间在底部状态栏实时刷新估算或精确 `tok/s` 与首字延迟（TTFT），结束后结算纯解码速率（decode）与端到端速率（e2e），支持会话加权均值、按模型分组汇总与恢复会话历史重建；`/tps` 查看明细、切换显示口径或开关状态栏；单扩展、无 npm 依赖；说明见 `token-ps/README.md` | `/tps` |
| `goal` | 轻量级目标管理：持久化目标、任务列表、有序/灵活模式、自动续跑、自定义 `verify` 验收命令与默认开启的独立只读审计；支持 `waiting` 状态并与 `bg-process` 联动（等待后台进程/子代理期间不反复唤醒，定时检查保持等待，退出或命中 watch 自动恢复）；底部按钮行 `[Goal]` 与圆角浮窗复用 `tui-kit`；单扩展、无 npm 依赖；说明见 `goal/README.md` | `/goal`、`/goal-ordered`、`/goal-pause`、`/goal-resume`、`/goal-verify`、`/goal-clear`、`/goal-focus` |
| `dv-rampup` | 陌生 RTL 模块的 ramp-up 分析：结构拓扑、设计模式、行为、完整性审计（5 个 skill、5 个子代理） | `/ramp-up` |
| `dv-vp` | 验证计划全流程：特性提取、方法分配、覆盖模型、TB 架构、计划评审、追溯审计、覆盖代码、激励架构、DV MAS（17 个 skill、18 个子代理） | `/vp-orchestrator`、`/dv-mas` |
| `dv-debug` | 仿真调试的 skill：波形调试（FSDB）、覆盖率库查询（VCS vdb）、类对象查询、Verdi signal.rc 视图（5 个 skill）；用到的工具在 `dv-tools` | – |
| `dv-tools` | 仿真调试和 RTL 查询的命令行工具 fsdbq、objq、covq、fsdbrc、rtlq，以及把它们包成 43 个 MCP 工具的 server；不依赖任何 skill 包，Claude Code、OpenCode 等其他 agent 也能直接用；说明见 `dv-tools/README.md` | – |

`dv-rampup` 和 `dv-vp` 互相引用对方的 skill，要一起装。`dv-debug`、`dv-vp`、`dv-rampup` 里调用的工具都在 `dv-tools`，用到工具时要装它。

## 安装

```sh
git clone https://github.com/Atlaszyw/pi-extensions.git ~/Projects/pi-extensions
cd ~/Projects/pi-extensions
pi install ./personalize
pi install ./subagents
pi install ./bg-process
pi install ./intercom
pi install ./output-guard
pi install ./token-ps
pi install ./goal
pi install ./dv-rampup
pi install ./dv-vp
pi install ./dv-debug
pi install ./dv-tools
```

pi 直接从这些目录加载，`git pull` 之后重启 pi 或 `/reload` 即可生效。按需挑着装：`dv-rampup` 和 `dv-vp` 要一起装，三个 dv skill 包用到工具时要装 `dv-tools`，其余各包互不依赖（`bg-process` 和 `intercom` 用到仓库里的 `tui-kit/` 目录，它不用装，留在文件夹里就行）。

子代理（`agents/`）和编排命令由 `subagents` 包派发，用 dv-rampup / dv-vp 时要一起装。它读的是 pi-subagents 的子代理格式，不要再装 pi-subagents，两者都注册 `subagent` 工具。

## 依赖

- Python 3：各包的脚本只用标准库
- `dv-tools` 的 fsdbq、covq、fsdbrc：Verdi（通过 Verdi 自带的 Python NPI 读 FSDB 和 vdb）；objq：g++ 加 Verdi 的 FsdbReader（首次使用时编译一个读类对象的小程序），不需要 license
- fsdbq 的追溯命令（drivers/loads/fanin/xtrace/path）和 rtlq：slang（`FSDBQ_SLANG`、PATH 或 `~/.local/bin`）。fsdbq 按 `simv.daidir/vcs_rebuild` 展开设计，编译不需要 `-kdb`；没有 slang 时退回 Verdi KDB（要用 `-kdb` 编译）。rtlq 只读 RTL，不需要仿真
- `dv-rampup`：可选 slang，rtlq 让结构和数据流分析更准
- `dv-vp`：可选 slang，`scan-rtl` 的 fsm/param/uninit-q/cdc 四类改由 slang 精确给出（经 rtlq，需要 dv-tools），没有时用 grep

## dv-tools 的 MCP server

`dv-tools/mcp/dv-tools-mcp` 是一个 stdio MCP server，把 fsdbq（波形）、objq（类对象）、covq（覆盖率）、fsdbrc（signal.rc）、rtlq（只读 RTL）的每个子命令包成一个工具：`fsdb_value`、`fsdb_fanin`、`fsdb_sva`、`obj_value`、`cov_items`、`cov_remap`、`fsdb_rc`、`rtl_tree`、`rtl_depends` 等，共 43 个。工具说明本身就够用，不需要先读 skill，所以 Claude Code 等其他 agent 也能直接调用。

- 工具参数由命令行工具自己的参数定义生成，调用结果和命令行完全一致；fsdbq 的后台进程照常工作：FSDB 和设计库常驻，covq 的命令也在同一个后台里运行，两者共用一个 Verdi license，只有第一次调用需要签出（约 10 秒）。
- value、sample、changes、cov_items 的输出会自动保存：`fsdb_rc` 不传输入时直接用本会话保存的结果，`cov_delta` 用两份保存的 items 表做比较，不再需要 `| tee` 或 `> file`。
- 只用 Python 标准库，Python 3.6 及以上即可（Verdi 自带的 Python 也行）。
- **pi**：装上 dv-tools 包就会自动注册（exposure 为 `deferred`，调试时由 tool_search 按需加载），同时把 `dv-tools/bin` 放进 pi 执行命令的 PATH，skill 里直接写 `fsdbq`、`rtlq` 等命令。设置 `DV_TOOLS_MCP=0` 可以不注册。
- **Verdi 在另一台机器上**：在 `~/.pi/agent/mcp.json` 里写一个同名条目，它会覆盖扩展的注册：
  ```json
  { "mcpServers": { "dv-tools": { "command": "ssh", "args": ["HOST", "<那台机器上的 dv-tools>/mcp/dv-tools-mcp"], "exposure": "deferred", "timeout": 600 } } }
  ```
- **Claude Code**：运行 `dv-tools/scripts/setup-claude.sh`，它用 `claude mcp add --scope user` 注册 server，并把 `fsdbq`、`rtlq` 等命令链接到 `~/.local/bin`，`~/.claude/skills` 里链接进来的 skill 也就能在命令行直接调用。
- **OpenCode**：运行 `dv-tools/scripts/setup-opencode.sh`，它在全局 `~/.config/opencode/opencode.json(c)`（遵循 `XDG_CONFIG_HOME`）里写好 `mcp.servers.dv-tools`（已有旧的 `mcp.dv-tools` 条目就原地更新），并把 `fsdbq`、`rtlq` 等命令链接到 `~/.local/bin`。OpenCode 也会直接读 `~/.claude/skills`，链接进去的 skill 不用再复制。
- 环境变量：`DV_TOOLS_OUT`（保存输出的目录，默认 `~/fsdbq_out/mcp-<时间>-<pid>`）、`DV_TOOLS_TOOL_DIR`（改用一个平铺安装的工具目录）、`FSDBQ_LICENSE`（只列出提供 NPI 的 license 服务器，缩短第一次签出的时间）、`FSDBQ_DAEMON=0`（不用后台，每次调用单独签 license）。旧名 `DV_DEBUG_*` 在新名没设时仍然有效。
- 平铺安装：`dv-tools/scripts/install-tools.sh [目录]` 把所有工具复制到一个目录（默认 `~/Tools/fsdb_tool`），给 `DV_TOOLS_TOOL_DIR` 用，或者部署到服务器。
- 从旧的 dv-debug MCP 迁移：mcp.json 里名为 `dv-debug` 的条目改名为 `dv-tools`，路径改为 `dv-tools/mcp/dv-tools-mcp`（旧的启动脚本已删除）；Claude Code 里旧的 `dv-debug` 注册用 `claude mcp remove dv-debug` 去掉。
- 测试：`python3 dv-tools/mcp/test_dv_tools_mcp.py`（不需要 Verdi），`python3 dv-debug/skills/fsdb-tool/test_skill_docs.py`（文档里的每条命令和工具调用都要能被真实 parser 解析）；其余见 `dv-tools/README.md`。

## 部署到不能联网的服务器

```sh
git pull
# 把整个文件夹拷到服务器，然后在那里：
./install.sh      # 对还没装的包执行 pi install（已装的跳过），就地加载，并补上 MCP 启动脚本的可执行权限；更新文件夹后再运行一次
```

服务器只需要 pi，不需要联网、node、npm。仓库不负责下载第三方扩展，需要的话自己装。细节见 `docs/deploy.md`；DV 扩展的维护说明见 `docs/dv-extensions.md`。

## 目录约定

```
dv-xxx/
  package.json   # "pi": {skills, prompts, extensions}；"pi-subagents": {agents}
  skills/        # 每个子目录一个 skill（SKILL.md）
  agents/        # 子代理定义（由 subagents 包派发，格式与 pi-subagents 相同）
  prompts/       # 编排命令（prompt 模板）
```

skill 之间按同级目录互相定位（`<skill>/../<other-skill>`），同一个包里的 skill 不要拆开放。

`tui-kit/` 不是 pi 包，是插件共用的界面库：按钮行、点击区域、圆角浮窗和窗口里的快捷键。`bg-process` 和 `intercom` 运行时按相对路径引用它，所以这两个插件的目录不能脱离仓库单独拷走，部署时拷整个文件夹即可。新插件要画界面时也用它，说明见 `tui-kit/README.md`。

## 在 Claude Code / OpenCode 里用

把各个 skill 目录链接到 `~/.claude/skills/`：

```sh
for d in ~/Projects/pi-extensions/dv-*/skills/*/; do ln -sfn "$d" ~/.claude/skills/; done
```

OpenCode 也直接读取 `~/.claude/skills`，会自动发现这些 skill；MCP 工具用 `dv-tools/scripts/setup-opencode.sh` 接入（见上文 dv-tools 的说明）。
