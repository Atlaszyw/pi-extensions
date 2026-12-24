# subagents：pi 的子代理（单扩展、零依赖）

把任务交给有名字的子代理去做。每个子代理在单独的 pi 进程里运行，有自己的上下文窗口，只拿到它定义里给的工具、skill 和提示词，做完把最终回答交回来。可以一次并行派发多个，可以带着原来的上下文续接一个已经结束的子代理，指定了 `allowNestedSubagents` 的子代理还可以再派发自己的子代理。

它替代第三方的 pi-subagents（有 5 个 npm 依赖），只实现本仓库的子代理和编排命令实际用到的部分。dv-rampup、dv-vp 的 23 个子代理和 `/ramp-up`、`/vp-orchestrator`、`/dv-mas` 不用改，直接可用。

整个扩展只有 `extensions/subagents/` 下的两个文件，`package.json` 没有 `dependencies`：只用 node 内置模块和 pi 自带的 `@earendil-works/pi-tui`、`typebox`，拷过去就能用，`./install.sh` 会直接识别。

## 安装

```sh
pi install ~/Projects/pi-extensions/subagents
```

服务器上随整个 pi-extensions 文件夹用 `./install.sh` 安装。不要和 pi-subagents 同时装：两者都注册 `subagent` 工具。

要用 `pi install` 装（写进 `settings.json`），不要只用 `-e` 临时加载：子代理进程按 settings 加载扩展，只有这样它们才能再派发子代理。

## agent 用的 `subagent` 工具

| 写法 | 作用 |
|---|---|
| `{agent, task}` | 派发一个子代理，返回它的最终回答和运行 id（`echo-1`、`flow-tracer-3`…） |
| `{tasks: [{agent, task}, …]}` | 并行派发多个（一次最多 16 个，同时最多跑 4 个，其余排队） |
| `{resume: "<运行 id>", task}` | 续接一个已结束的运行：它看到之前的全部对话，再加上这条新消息 |
| `{agent, task, background: true}` | 后台跑：调用立刻返回运行 id 和一个 `process` 进程号，结束时用一条消息把回答送回来 |

（以 `@` 开头的任务会自动加上 `Task: ` 前缀，否则 pi 会把它当成要附加的文件名。）

- `background: true` 可以写在整次调用上（所有 job 都后台跑），也可以写在单个 job 上。后台运行交给 bg-process 扩展当普通后台进程管：`process list/output/wait/watch/kill` 按运行 id 也能找到它，日志在 `.pi/log`，监控面板能看到；完成后由 subagents 发一条 `subagent-result` 消息（带回答和 `resume` 提示）并唤醒下一轮，所以 bg-process 必须装在当前 pi 里。后台运行不占前台并发队列，也不受工具调用中止影响，退出 pi 时随会话一起被杀。

- 每项都可以带 `cwd`（相对当前目录），默认是当前会话的目录；续接时沿用原来的目录。
- 一条消息里的多个 `subagent` 调用也会并行执行，和 `tasks` 共用同一个并发上限。
- 也接受 Claude Code 的 Task 写法（`subagent_type`、`prompt`），由扩展自动换成上面的参数。
- 工具说明里列出所有可用的子代理（名字和一句话描述），模型据此选择。
- 返回给模型的是每个运行的标题行（id、子代理名、状态、耗时、轮数）加它的最终回答。回答过长时截断（每个运行最多 50 KB，并行时按个数分摊，至少 8 KB），完整内容在它的会话文件里。
- 全部运行都失败时，工具结果标为错误；部分成功不算错误，失败的那几个会写明原因（子代理不存在、缺少 skill、pi 退出码和 stderr、模型 API 报错等）。
- 回答写到模型的输出上限被截断时，这个运行算失败（和 `pi -p` 一样），已经写出的部分照样返回。

续接是给编排用的。比如 `/vp-orchestrator` 在开始时派发 `traceability-audit`，之后每个阶段结束都 `resume` 同一个运行，让它带着前面的审计记录继续核对。

## 子代理的定义

一个 markdown 文件，frontmatter 加正文，正文是子代理的提示词：

```markdown
---
name: flow-tracer
description: 一句话说明它做什么（模型靠它来选）
tools: read, grep, find, ls, bash, edit, write
skills: analyzing-module-behavior, vplan-tools
inheritSkills: false
systemPromptMode: append
allowNestedSubagents: false
model: deepseek/deepseek-flash
thinking: high
---
你是……
```

| 字段 | 含义 | 不写时 |
|---|---|---|
| `name`、`description` | 必填 | – |
| `tools` | 对应 `pi --tools`（逗号分隔或 YAML 列表）：`read, grep` 这样的白名单，或者 `-write, -edit` 这样在 pi 默认工具上增减（两种写法不能混用） | pi 的默认工具 |
| `skills` | 这个子代理要用的 skill 名字 | 无 |
| `inheritSkills` | `false`：只给 `skills` 里列的 skill（`--no-skills --skill …`）；`true`：所有已安装的 skill 都在 | `true` |
| `systemPromptMode` | `append`：正文追加在 pi 的系统提示后面，保留 pi 自带的工具说明；`replace`：正文替换整个系统提示 | `append` |
| `allowNestedSubagents` | `true` 时子代理也有 `subagent` 工具 | `false` |
| `model`、`thinking` | 指定模型（`provider/id`）和思考强度 | 沿用派发它的会话当时的模型和思考强度 |

其他细节：

- **工具和 MCP**：`tools` 是白名单、而且没有 `mcp__…` 开头的工具（也没有 `*` 通配）时，加 `--no-mcp`，子代理进程不连 MCP server，启动更快，也不多开 server 进程。增减写法不动 MCP。
- **工具名单与嵌套**：`subagent` 工具只给 `allowNestedSubagents: true` 的子代理，其他子代理一律加 `--exclude-tools subagent`，写在 `tools` 里也会被去掉。
- **嵌套层数**：最多 3 层，顶层会话算第 0 层，由 `PI_SUBAGENT_MAX_DEPTH` 控制。到了上限的子代理不再拿到 `subagent` 工具。
- **skill 找不到**：子代理列出的 skill 在本机没有安装时，这次派发直接失败并写明缺哪个，不会带着残缺的指令去跑。dv-rampup 和 dv-vp 互相引用对方的 skill，所以要一起装。

## 去哪里找子代理

1. 已安装的包：`package.json` 里写 `"pi-subagents": {"agents": ["./agents"]}`（pi-subagents 的写法，本仓库的 dv 包就是这样）或 `"pi": {"subagents": {"agents": [...]}}`。包来自 `~/.pi/agent/settings.json` 的 `packages`，再加上项目 `.pi/settings.json` 的（项目可信时）；本地路径、`git:`、`npm:` 都认。
2. `~/.pi/agent/agents/*.md`
3. 项目的 `.pi/agents/*.md`，只看当前目录下的 `.pi`（和 pi 一样，不往上级目录找，也不算 `~/.pi`）

同名时后面的覆盖前面的，项目包里的覆盖用户包里的。

**项目里的子代理要你明确信任这个目录才加载。** 它们的描述会进主模型的工具说明，提示词会成为带 bash、edit 的子进程的系统提示，和 `.pi/extensions` 一样危险。但 pi 只对 `.pi/settings.json`、`.pi/extensions`、`.pi/skills` 这类资源问“信任这个目录吗”，一个只有 `.pi/agents` 的目录 pi 什么也不问。所以这里的规则是：

- `.pi` 里有 pi 会问的资源：跟随 pi 的决定（你回答过的、`--approve`、`--no-approve`）。
- 只有 `.pi/agents`：要 pi 的 `trust.json` 里记着“信任”（或者用 `--approve` 启动）。没有记录时不加载，启动时提示一次。运行 `/subagents trust` 会把“信任”写进 pi 的 `trust.json`，效果和你在 pi 的提问里选“是”一样：之后 pi 也会不经询问加载这个目录的 `.pi` 设置和扩展。
- `--no-approve` 启动时一律不加载。

一个包如果只有子代理、没有 pi 资源，`package.json` 里仍要写 `"pi"` 清单（例如 `"pi": {"skills": ["./skills"]}`），否则 pi 会把整个目录当成扩展去加载而报错。

## 子代理怎么运行

- 每次运行是一个 `pi --mode json -p` 进程，单独的进程组，标准输入关闭。参数包括：
  - 子代理的工具名单，追加的提示词（临时文件，运行结束就删）；
  - 模型和思考强度；
  - 任务放在 `--` 之后，以 `-` 开头的任务不会被当成选项。
- **信任**：子代理在当前目录运行时，跟随当前会话（会话信任就传 `--approve`，否则 `--no-approve`）。在别的目录（`cwd` 参数）运行时不传 `--approve`，由 pi 按它对那个目录的记录决定：`--approve` 会直接信任子代理所在的目录，模型给一个陌生 clone 的路径，那里的 `.pi/extensions` 就会被执行。子进程不能弹提问，没有记录、又有需要信任的资源的目录就不信任。当前会话不信任时，一律 `--no-approve`。
- **`--offline`**：只在本机已有 rg 和 fd（PATH 上，或 `~/.pi/agent/bin` 里）时才加，省掉每个子进程启动时访问 pi.dev（版本检查、模型目录刷新）。没有时不加，让子代理的 grep/find 能去下载它们；离线模式下 pi 会直接放弃下载。当前 pi 本身是离线的（`--offline` 或 `PI_OFFLINE`），子代理也跟着离线。
- **APPEND_SYSTEM.md**：传了 `--append-system-prompt`，pi 就不再自己找 APPEND_SYSTEM.md。所以有提示词的子代理会先拿到 pi 本来会用的那份（项目可信时是项目的，否则是 `~/.pi/agent/` 的），再拿到子代理自己的提示词。
- 子代理进程按 `settings.json` 加载你装的所有包，`--agent-dir` 通过环境变量继承。
- **会话保存**：
  - 子代理的会话存在 `~/.pi/agent/subagent-sessions/<当前会话 id>/`，不放在 pi 的会话目录里，所以 `pi -c`、`/resume` 不会选到它们。
  - 想看某个子代理具体做了什么，用 `pi --export <会话文件>` 导出成 HTML，或者直接看 jsonl。展开工具结果（ctrl+o）能看到会话文件的路径。
  - 这些会话不会自动删除，和 pi 自己的会话一样。
- **当前会话不保存时**（`--no-session`）：子代理会话放在临时目录，同一个会话里照样可以续接（`/reload`、`/fork` 之后也可以），pi 进程退出时删除。
- **续接记录**：每个结束的运行都在当前会话里记一条（`subagent-run` 自定义条目，不进模型上下文）。重启 pi 继续同一个会话（`pi -c`、`/resume`）后，仍然可以续接之前的运行，新运行的编号也接着往下排。
- **续接不改原来的文件**：续接时用 `pi --fork` 把那个运行的会话复制成一个新文件再继续，记录指向新文件。所以：
  - 用 `/tree` 回到早先的位置、或者 `/fork` 出一个新会话后再续接，看到的是那个位置上的子代理状态，不会带上另一条分支里续接时说过的话；
  - 两个 pi 同时续接同一个运行，各写各的文件，不会把同一个 jsonl 写乱。
  代价是每次续接多一个会话文件。
- **中止和退出**：中止当前回合（Esc）或退出 pi 时，正在跑的子代理收到 SIGTERM，宽限期过后还在就 SIGKILL。排队中的子代理直接取消。
  - 退出时 pi 会等子代理结束（最多等完宽限期）。所以嵌套的子代理会先停掉自己的子代理，再退出。
  - 宽限期顶层 5 秒，每深一层少 1.5 秒（最少 1 秒）。这样内层先升级到 SIGKILL，外层的 SIGKILL 不会把孙子进程留成孤儿。
  - pi 没走正常退出流程就结束时（别的扩展让它崩溃、连按两次 Ctrl+C 等），进程退出前还会给所有子代理发一次 SIGTERM。只有 `kill -9` 这类没法拦截的情况，子代理才会留下来。
- **传给子代理的环境变量**：
  - `PI_SUBAGENT_DEPTH`：嵌套层数；
  - `PI_SUBAGENT_RUN_ID`：运行 id；
  - `PI_SUBAGENT_SKILLS`：skill 名字到 SKILL.md 的映射。用了 `--no-skills` 的子代理靠它找到孙子代理要的 skill。

## 界面

- 工具调用显示派发了谁、任务开头。
- 运行时每个子代理一行：状态、运行 id、轮数和 token，下面是它最近的工具调用（`$ make`、`read rtl/top.sv`…）。
- 结束后，折叠视图显示每个回答的第一行；展开视图（ctrl+o）显示任务、全部工具调用、渲染后的完整回答和会话文件路径。
- 有子代理在跑时，状态栏显示 `⏳ N subagents`。

## `/subagents` 命令

列出当前能派发的所有子代理：来源（package、user、project）、指定的模型、能否嵌套、要用的 skill，以及哪些 skill 本机没有。还会列出：

- 被跳过的文件和原因（frontmatter 不全、同一目录重名等）；
- 因为目录没被信任而没加载的 `.pi/agents`；
- 当前分支上的运行和它们的会话目录。

`/subagents trust`：信任当前目录，加载它的 `.pi/agents`（见上面“去哪里找子代理”）。

## 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `PI_SUBAGENT_CONCURRENCY` | 4 | 每个 pi 进程同时运行的子代理数，多的排队 |
| `PI_SUBAGENT_MAX_DEPTH` | 3 | 嵌套层数上限（顶层会话是第 0 层） |

## 和 pi-subagents 的区别

只实现了上面这些。pi-subagents 还有：

- 链式执行（`chain`，前一步的输出填进下一步）；
- 后台异步运行；
- 子代理的 `output` 文件约定；
- agent 管理命令；
- 内置的 scout、worker 等子代理；
- 各种工作流。

本仓库的子代理和编排命令都用不到这些。frontmatter 里不认识的字段会被忽略。

## 限制

- 子代理看不到派发它的对话。它只知道 task 里写的内容，所以 task 要写清文件路径和要交付什么。
- 同一个运行不能同时续接两次，第二次会提示它正在运行。
- 子代理进程的 token 和费用显示在工具结果里，不计入当前会话的统计。
- 并发上限是每个 pi 进程各自的：嵌套时，每一层都可以再开 4 个。

## 测试

```sh
cd subagents
npm test                    # 纯逻辑：发现、命令行、事件流、并发（node --test，不需要 pi）
npm run test:integration    # 真实 pi（RPC 模式）+ 本地 mock 模型，约 30 秒，不联网
```

集成测试把本包和一个测试包写进临时的 `settings.json`，子代理进程也照常加载它们。mock 模型根据系统提示里的标记分辨是哪个进程在提问。覆盖的场景：

- 子代理拿到的工具、skill、提示词和 APPEND_SYSTEM.md，工具增减写法，`@` 开头的任务；
- 并行和并发上限，以及同一条消息里多个调用的 id 不重复；
- 续接（复制出新文件、原文件不变），包括 pi 重启后续接；
- 嵌套和层数上限；
- 各种失败（子代理不存在、缺少 skill、pi 退出、API 报错、回答被截断）和部分成功；
- 中止和退出时结束子进程，退出时排队中的运行不再启动；
- `--no-session` 下的临时目录；
- 项目子代理要明确信任，`/subagents trust`；在别的目录运行时不信任那个目录；
- `/subagents` 命令。
