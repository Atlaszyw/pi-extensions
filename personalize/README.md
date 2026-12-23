# personalize：pi 的个性化设置

一个放个人定制的 pi 包。每项功能是一个独立模块，共用一个设置文件 `~/.pi/agent/personalize.json`。目前有六项：

| 功能 | 作用 | 命令 |
|---|---|---|
| 压缩模型 | 上下文压缩（自动压缩和 `/compact`）改用你指定的 provider/模型，对话模型不变 | `/compaction-model` |
| 提前压缩 | 上下文进入 `上限 - keepRecentTokens`（学 opencode 的 `reserved`）就在后台生成摘要，正常对话不受影响；到 pi 触发压缩时直接用已算好的摘要切换，keep 用 pi 设置里的 `compaction.keepRecentTokens` | 无 |
| 打开中的会话 | `/resume` 窗口里标出正在别的 pi 里打开的会话，不让恢复；启动时打开了这样的会话就警告 | 无 |
| 注释拦截 | 模型用 edit / write 往代码里加注释时，拒绝这次修改，让它去掉注释重交 | `/comments` |
| Git 仓库状态 | 在 git 仓库里时，底部状态栏显示分支和改动状态 | 无 |
| 退出指令 | `/exit` 与 pi 的 `/quit` 等效，优雅退出 pi | `/exit` |

这个包原名 `compaction-model`，2026-12-11 改名并扩成现在的样子。压缩模型的命令、参数、环境变量都没变。

另外带有个人常用的 skill（`skills/`），不用设置文件：

| skill | 用途 |
|---|---|
| `slang-lint` | 用 slang 给 RTL 或 UVM 测试平台做 lint 和编译检查。它能直接复用 VCS 的 filelist：附带的 `vcs-compat.f` 会跳过 VCS 专用选项。skill 里有环境报错和代码报错的对照表，说明怎么处理 VCS 加密的 UVM、`$fsdb*` 系统任务、宏跨文件可见和 timescale，什么时候不该用 `--lint-only`，以及怎么开警告、怎么屏蔽第三方代码 |

`slang-lint` 需要 slang 在 PATH 里。目前在 slang 12.2 上验证过，CentOS 7 可以用 musl 静态版。

## 设置文件

```json
{
  "compactionModel": "deepseek-anthropic/deepseek-v4-flash",
  "comments": "block"
}
```

- 由 `/compaction-model` 和 `/comments` 写入，也可以手改。写入时只改对应的键，其他键原样保留，包括本版本不认识的键。旧版画胶囊标签时留下的 `capsule` 键会被忽略，原样保留。
- 旧版把压缩模型存在 `~/.pi/agent/compaction-model.json`（`{"model": …}`）。`personalize.json` 里没有 `compactionModel` 时会读这个旧文件。下一次通过任一命令保存时，旧值会并入 `personalize.json`，旧文件随之删除，以免之后重置的设置又被它带回来。旧文件读不了（格式坏了）时直接忽略，也不删除，留给你自己处理。
- 文件格式不对（不是 JSON、类型错）时，命令会报出文件路径和原因。压缩照常回退到 pi 默认。

## 打开中的会话

两个 pi 同时开着同一个会话时，两边都往同一个会话文件里追加记录，会话树会交错写乱。pi 自己不记录哪个会话被谁打开了。这项功能让每个 pi 登记自己开着的会话，在 `/resume` 窗口里标出来，并拦下恢复。

在 `/resume` 窗口里能看到：

```
Resume Session (Current Folder)                  ◉ Current Folder | ○ All  Name: All  Sort: Threaded
● open in another pi (1); resuming is blocked
tab scope · re:<pattern> regex · "phrase" exact
…
› ● 修 bg-process 的 tail 检测                                                            12 3m
    写 slang-lint skill                                                                    8 1d
```

- 正在别的 pi 里打开的会话前面有绿色的 `●`，标题下多一行说明，写着有几个。
- 在这样的会话上按回车不会恢复，窗口也不关，提示行显示它开在哪：`Not resumed: this session is open in another pi: pid 12345 on node07 (zellij session main, pane 3), in ~/proj`。同一台机器上不写主机名；不在 zellij 里时不写 zellij 那一段。
- 窗口打开时检查一次，之后每次重画时，如果上次检查已经超过 3 秒，就再查一次。
- 窗口之外的恢复也会被拦下：pi 恢复会话前，扩展会再检查一次，命中就取消，并发一条错误通知。检查超过 2 秒没读完登记目录（例如 NFS 卡住）时放行，并提示"没检查"。
- 用 `pi -c`、`pi -r`、`pi --session` 启动时，pi 在扩展加载之前就选好了会话，拦不了。会话打开后，如果它同时在别的 pi 里开着，会立刻弹出警告：`this session is also open in another pi: …`。

没有命令，也没有设置项。

### 工作原理

- 每个 pi 进程在 `~/.pi/agent/open-sessions/` 里写一个 `<主机名>-<pid>.json`，内容是它开着的会话文件、目录、启动时间、心跳计数，在 zellij 里时还有 zellij 会话名和窗格号（取自 `ZELLIJ_SESSION_NAME`、`ZELLIJ_PANE_ID`）。切换会话时改写，退出时删除（最多等 1 秒）。`--no-session` 的 pi 不登记。RPC 和 print 模式的 pi 也登记，它们一样会写会话文件。
- 每 20 秒重写一次文件（心跳）。环境变量 `PI_OPEN_SESSIONS_HEARTBEAT_MS` 可以改这个间隔，测试时用。
- 怎么判断别的 pi 还在运行：检查时先在同一目录写一个参照文件，拿它的修改时间当"现在"，和各登记文件的修改时间比较。两者都由同一个文件系统给出（NFS 上是服务器的时钟），所以哪个节点的时钟不准都不影响。别的节点上的 pi，最近 90 秒（心跳的 4.5 倍）内更新过才算在运行。pid 只在同一台机器上比较，因为集群各节点的 pid 会重复。
- 同一台机器上看进程本身：登记里记着进程的启动时间（Linux 的 `/proc/<pid>/stat`）。那个 pid 的进程还在、启动时间也对得上，就算在运行，不管心跳停没停。所以用 Ctrl+Z 挂起的 pi、笔记本睡眠刚醒时的 pi，它们的会话照样受保护。进程已经不在，或者启动时间对不上（pid 被别的程序复用了），登记就被删掉。读不到 `/proc` 的系统（macOS）退回看心跳：pid 还在且 90 秒内更新过才算在运行。
- 一天没更新的登记、进程死在半路留下的临时文件和参照文件，谁检查到谁顺手删掉。
- `/resume` 窗口：pi 导出了窗口组件 `SessionSelectorComponent`，但没有留扩展接口。扩展在它构建界面的 `buildBaseLayout` 外面包一层，只改那一个窗口：列表行前缀、标题区、选中回调。这一层每个进程只包一次，`/reload` 之后由新加载的代码接替。找不到预期的内部字段时（换了 pi 版本），窗口保持原样，只剩恢复前的拦截。

### 已知限制

- `pi -r` 启动时的会话选择器在扩展加载之前运行，标不了也拦不了，只能在会话打开后警告。
- 别的节点上的作业被 bkill 或者节点宕机后，它开着的会话在 90 秒内仍算在运行。同一台机器上的进程退出后，马上就不算了。
- 别的节点上被 Ctrl+Z 挂起超过 90 秒的 pi，心跳停了，它的会话会被当成没在运行（跨节点只能看心跳）。同一台机器上不受影响。
- 不拦 Ctrl+D 删除别处正开着的会话。
- 只认得用同一个 agent 目录（`~/.pi/agent`，或 `PI_CODING_AGENT_DIR`）的 pi。

## 注释拦截

模型写代码、改代码时爱加解释性注释。这项功能在模型用 edit / write 修改代码文件时检查注释：注释行变多，这次修改就不落盘，模型收到错误，看到新增了哪几行，去掉后重新提交。

```
/comments           # 交互选择：block / allow
/comments block     # 拦截（默认）
/comments allow     # 放开，不检查
/comments status    # 当前模式和来源
```

设置存在 `personalize.json` 的 `comments` 键（`"block"` 或 `"allow"`）。设置文件格式不对时按 `block` 处理，`/comments status` 会报出原因。

### 规则

- 比较修改前后整个文件的注释行数，变多就拒绝。edit 的各段替换先套到文件原文上，得到修改后的全文再比较，所以字符串、块注释从哪里开始都按整篇算，不会因为替换片段从中间截断而误判。
- 改写已有注释（行数不变）、删除注释都放行。新建文件没有"修改前"，里面的注释都算新增。
- 块注释跨几行就算几行；行尾注释所在的行也算注释行；Python 的 docstring（三引号字符串前面只有空白，而且不在括号里）算注释，括号里换行写的三引号字符串（如 `textwrap.dedent("""…""")`、`cur.execute("""SQL""")`）是值，不算。
- 不算注释的：第 1 行的 shebang（`#!`），以及各种工具指令和会影响行为的"魔法注释"：
  - Python：`# noqa`/`# NOQA`、`# ruff: noqa`、`# nosec`、`# type: ignore`、`# pylint:`、`# fmt: off`、`# -*- coding -*-`
  - JS/TS：`// eslint-disable…`、`// @ts-expect-error`、`// prettier-ignore`、`/// <reference …/>`、`/*#__PURE__*/`、`/* webpackChunkName: … */`
  - Go、C、Haskell、Ruby、shell：`//go:build`、`// +build`、`//export`、`// NOLINT`、`// clang-format off`、`/* fallthrough */`、`{-# LANGUAGE … #-}`、`# frozen_string_literal:`、`# shellcheck disable`
  - HDL：`// synopsys …`、`// synthesis translate_off`（VHDL 的 `-- synthesis` 也算）、`// pragma`、`// verilator lint_off`、`// coverage off`、`//VCS coverage off`、`// spyglass disable_block`、`// verilog_lint: waive`
  - 其他：`// SPDX-License-Identifier:`、`// #region`

  这些词要单独成词：`// regional`、`# pragmatic` 照样是注释。
- 字符串里的内容跳过：URL 里的 `//`、shell 的 `$#` 和 `${#a[@]}`、SV 的 `8'hFF`、Rust 的生命周期 `'a` 都不会被当成注释。字符串外的反斜杠也会转义下一个字符，所以正则字面量里的 `\//`（如 `p.replace(/^\//, "")`）不算注释。sh/bash/zsh/ksh 的 heredoc（`<<EOF` … `EOF`）内容是数据，里面的 `#!/bin/bash`、`#include` 不算注释。

检查的文件（按扩展名，`Makefile`、`Dockerfile`、`CMakeLists.txt` 按文件名）：

| 注释写法 | 语言 |
|---|---|
| `//`、`/* */` | C/C++、Objective-C、Java、Kotlin、Scala、Groovy、Go、Rust、Swift、C#、Dart、Zig、JS/TS、SystemVerilog/Verilog、PHP、proto、Solidity、SCSS/Less；CSS 只有 `/* */` |
| `#` | Python、shell（sh/bash/zsh/fish/ksh）、Ruby、Perl、R、Tcl、Makefile、CMake、YAML、TOML、Nix、Elixir、Julia、PowerShell、Dockerfile、awk、conf/cfg |
| `--` | Lua（另有 `--[[ ]]`）、SQL（另有 `/* */`）、Haskell/Elm（另有 `{- -}`）、VHDL、Ada |
| `<!-- -->` | HTML、XML、SVG |
| `;` | Lisp 系（el、clj、scm、lisp）、ini（另有 `#`） |

Markdown、纯文本、JSON、CSV 和认不出的扩展名都不检查。

### 模型看到什么

- 拦截打开时，系统提示里有这段话：

  ```
  Do not add comments when writing or editing code: no new comment lines, docstrings or trailing comments. Rewording or removing existing comments is fine. Tool directives are not comments and are fine to write: a shebang, lint, type-checker and formatter pragmas (# noqa, // eslint-disable-next-line, // @ts-expect-error), synthesis and coverage directives (// synthesis translate_off, // coverage off). An edit or write that adds comments to a code file is rejected. If the user explicitly asks for a comment, say that comments are blocked in this session and that running /comments allow lifts the block.
  ```

  中间那句是因为实测时模型把 `// synthesis translate_off` 也当注释，自己不敢写；最后一句让模型在你明确要注释时直接告诉你用 `/comments allow`，而不是含糊地拒绝。
- 被拒时，工具返回错误，例如：

```
personalize: edit of code.py rejected: it adds 1 comment line(s):
  L1: # set x
The user does not want comments added to code (this includes docstrings and trailing comments). Resubmit the change without them. Rewording or removing existing comments is fine. If a listed line is code rather than a comment, do not change it to satisfy this check; tell the user, who can run /comments allow.
```

  最后一句是给误判留的出路：列出的行其实是代码时，模型不该为了过检查去改代码，而是告诉你，由你决定要不要 `/comments allow`。

  最多列 5 行，多出的写成 `… and N more`。codemode 等工具里发起的 edit / write 同样检查。

### 已知限制

- 用 bash 写的文件（heredoc、`sed -i`、python 脚本）pi 看不到写入，不检查。
- pi 的 edit 允许替换文本和原文有细微出入（模糊匹配）。扩展精确匹配不上时，只比较替换前后的文本片段，报出的注释行不带行号。
- 读不到的已有文件被 write 整个覆盖时，当作新文件处理，里面原有的注释也会算成新增。
- 这是按行扫描，不是语法解析，以下写法可能被误判成注释：正则字面量 `/[/*]/`；JSX 文本里的 URL；没建模的多行字符串（Rust 的跨行 `"…"` 和 `r#"…"#`、C++ 的 `R"(…)"`、Java/Kotlin/Swift/Dart/TOML 的 `"""`、Lua 的 `[[…]]`、YAML 的块标量）；fish、Ruby、Perl 的 heredoc；SCSS 不带引号的 `url(http://…)`；SV 转义标识符里的 `/*`。误判时可以先 `/comments allow`。

## Git 仓库状态

当前目录在一个 git 仓库里时，底部第一行末尾（右对齐）显示仓库状态；第一行左边还是 pi 自带的工作目录和分支。不在仓库里（或 git 命令失败）就不显示。

pi 没有往 footer 第一行追加内容的接口，扩展在 pi 导出的 `FooterComponent` 的 `render` 外面包一层，把 `git-status` 从扩展状态行搬到第一行末尾，并保持原来其他扩展状态（比如 `compact: …`）在原来的行上。找不到预期的内部字段时（换了 pi 版本），状态退回 pi 默认的扩展状态行显示。RPC / print 模式照常通过 `setStatus` 发出。

```
git: main ↑2 ↓1 U1 S3 M2 ?2
```

- 分支名放在最前面。detached HEAD 显示成 `@<短提交号>`；还没有提交的仓库显示 `main (no commits)`。
- `↑N` / `↓N`：领先 / 落后上游分支的提交数。
- `U`：冲突文件数。`S`：已暂存的文件数（index 与 HEAD 不同）。`M`：未暂存的文件数（工作区与 index 不同，包含删除）。`?`：未跟踪文件数。同一文件既暂存又修改时会同时计入 `S` 和 `M`。
- 工作区和暂存区都干净时显示 `✓`，领先/落后上游时仍会一起显示。

刷新时机：会话开始；工具调用出结果、每轮结束、`!` 命令之后（合并成一次，延迟 0.3 秒）；以及每 15 秒一次（照顾在 pi 外面改仓库的情况）。`git status` 超时 3 秒或失败时清掉这条状态。切换会话后按新的工作目录重新显示。

## 压缩模型

pi 默认用**当前对话模型**生成压缩摘要（自动压缩和 `/compact` 都一样），自身没有"压缩用哪个模型"的设置。这项功能让压缩改走你指定的 provider/模型，对话本身不受影响。

### 工作原理

- 扩展监听 `session_before_compact` 钩子，用选定的模型调用 pi 自己导出的 `compact()`。所以摘要格式、长轮次拆分（split turn）处理、`<read-files>`/`<modified-files>` 文件追踪都和 pi 默认实现完全一致，只换了模型。
- 请求通过 `ctx.modelRegistry.streamSimple` 发出，`models.json` 里的 provider 和扩展注册的 provider 都能用。
- pi 只会从**它自己生成的**压缩里延续文件列表，扩展生成的会被跳过（`fromHook: true`）。为此扩展会读取上一次压缩记录在 `details` 里的文件列表，合并进本次压缩，连续多次压缩也不会丢失文件记录。
- 压缩记录的 `details` 里会额外写入 `compactionModel` 和 `thinkingLevel`，方便事后查看是哪个模型生成的摘要。

### 选择压缩模型

按优先级从高到低，先匹配到的生效：

| 方式 | 示例 | 作用范围 |
|---|---|---|
| 命令行参数 | `pi --compaction-model deepseek-anthropic/deepseek-v4-flash` | 本次进程 |
| 环境变量 | `PI_COMPACTION_MODEL=deepseek/deepseek-flash:high pi` | 当前 shell |
| 设置文件 | `personalize.json` 的 `compactionModel`，由 `/compaction-model` 写入 | 持久，所有项目 |
| 都没设置 | 走 pi 默认（当前对话模型） | — |

格式为 `provider/model[:thinking]`。model 部分可以包含 `/`，比如 `openrouter/anthropic/claude-x`。`:thinking` 只在后缀是合法思考级别（`off|minimal|low|medium|high|xhigh|max`）时才会被识别，因此 `ollama/llama3:8b` 这类模型名不受影响。**不写思考级别时默认 `off`**：摘要通常不需要推理，这样更便宜也更快。如果写的级别不被该模型支持，会自动降为 `off`。

```
/compaction-model                         # 交互式选择：先选模型，模型支持推理时再选思考级别
/compaction-model deepseek/deepseek-flash # 直接设置（会先校验模型是否存在、思考级别是否被支持）
/compaction-model deepseek/deepseek-v4-pro:high
/compaction-model default                 # 清除设置，恢复 pi 默认（也可以写 reset / off / none / clear）
/compaction-model status                  # 查看当前生效的模型和来源
```

参数支持 Tab 补全。设置了压缩模型时，底部状态栏会显示 `compact: <provider/model>`。如果当前生效的是命令行参数或环境变量，命令保存后会提示：设置文件里的值暂时被覆盖。

### 回退行为

以下情况扩展会发出警告，然后**交回 pi 默认压缩**（用对话模型），压缩本身不会失败：

- 指定的模型不存在，或格式不合法
- 该 provider 没有可用凭据
- 压缩请求出错（比如 4xx/5xx）

用户中途取消压缩时，扩展直接返回取消，不会再回退去调用默认压缩。

### DeepSeek API 在 pi 里的配置

最初的 key 来自 fish 的 `cs` 函数，它配置的是 DeepSeek 的 Anthropic 兼容端点 `https://api.deepseek.com/anthropic`。后来那个 key 失效了，`cs.fish` 也已经删除，现在 key 以明文字符串保存在 pi 自己的配置里：

| 文件 | 条目 | 说明 |
|---|---|---|
| `~/.pi/agent/auth.json` | `deepseek` | pi 内置的 DeepSeek provider（OpenAI 兼容接口，`https://api.deepseek.com`），模型 `deepseek-flash`、`deepseek-v4-pro`。key 由你手动写入 |
| `~/.pi/agent/models.json` | `deepseek-anthropic` | Anthropic 兼容端点（即原来 `cs` 用的那个），模型 `deepseek-v4-flash`、`deepseek-v4-pro`。`apiKey` 和 `auth.json` 里 `deepseek` 的 key 是同一个字符串 |

同一个 key 被注册成两个 provider（OpenAI 协议和 Anthropic 协议），正好可以用来验证"主对话走一个 provider、压缩走另一个 provider"。

**换 key 之后的操作：** 先改 `auth.json`，再运行 `npm run setup:deepseek`（即 `scripts/setup-deepseek.mjs`）。它会读取 `auth.json` 里 `deepseek` 的 key，以字符串形式写入 `models.json` 的 `deepseek-anthropic`，其他 provider 保持不变。因为 `models.json` 里含有 key，脚本会把它的权限设为 600。

`deepseek-anthropic` 模型的价格和上下文参数是从 pi 内置的 DeepSeek 目录复制的，仅用于显示费用估算。DeepSeek 的 Anthropic 端点即使在不开推理时，也会在回复前附带一个空的 thinking 块。压缩只读取文本块，所以不受影响。

### 已知限制

- 只接管上下文压缩。`/tree` 切换分支生成的分支摘要（`session_before_tree`）仍然使用对话模型。

## 提前压缩

pi 默认在 `上下文 > 上下文上限 - reserveTokens`（`reserveTokens` 默认 16384）时才压缩，压缩时才开始生成摘要，窗口快满了还得停下来等摘要。这项功能学习 opencode 的 `compaction.reserved`：**上下文一进入 `上限 - keepRecentTokens` 这个区间就在后台开始生成摘要**，但正常对话（上下文里还是完整消息）不受影响；等 pi 自己触发压缩（窗口快满、溢出或手动 `/compact`）时，直接把已经算好的摘要交给 pi，立刻切换，不再等一次摘要请求。

### 工作原理

- 在每轮结束（`turn_end`）和运行结束前（`agent_before_settle`）两个边界检查上下文用量：`tokens >= contextWindow - keepRecentTokens` 就开始在后台调用模型生成摘要（只发请求，不改会话）。
- keep 用的是 pi 自己的设置 `compaction.keepRecentTokens`（`~/.pi/agent/settings.json`，支持 `compaction.modelOverrides`），插件不另设参数；压完保留多少上下文也由它决定。默认 `keepRecentTokens` 20000 比 `reserveTokens` 16384 大一点，所以摘要能比 pi 的压缩点早一点开始算；想给摘要更多时间就把 `keepRecentTokens` 调大。
- 摘要的切点、上一份摘要的迭代更新、长轮次拆分（split turn）、`<read-files>` / `<modified-files>` 文件追踪都用 pi 导出的 `estimateTokens` / `compact()`，格式和 pi 默认压缩一致。文件列表会从上一份压缩记录（无论 pi 生成的还是扩展生成的）延续下来。
- 用 `compaction-model.ts` 选定的压缩模型（设置、参数、环境变量都生效）；没设置或指定的模型不可用、请求失败时回退到对话模型。
- pi 触发压缩时（`session_before_compact`）：已经算好的摘要直接返回给 pi 使用，切点用当时算好的 `firstKeptEntryId`，因此只会压缩当时已经摘要过的旧消息，之后新增的消息原样保留；pi 的 `tokensBefore` 和压缩格式照常。后台请求还没跑完时会等它（并跟着本次压缩的取消信号一起取消）；算出的摘要已经失效（例如会话被切走、分支变化、之前的消息被 `context_edit` 改过）就丢弃，交回 pi 正常压缩。
- 手动 `/compact` 带了指令时不用预计算的摘要，丢弃它，让 pi 按指令重新生成。
- pi 的 `compaction.enabled` 为 `false` 时整个功能跟着关掉；后台摘要失败会发警告并交回 pi 正常压缩，当前叶节点变化前不重试。摘要成功应用后记录带 `details.earlyCompaction: true`。

没有命令，也没有自己的设置项。后台开始时底部状态栏显示 `early-compact: summarizing…`，算完或失败时清除，并发出对应的 `[early-compact]` 通知。

### 已知限制

- 只在轮次边界开始后台摘要；如果单轮对话一步就从阈值以下冲到窗口溢出，仍由 pi 自己的溢出恢复处理（可能触发得比后台摘要更早）。
- `keepRecentTokens` 设成 0 或非常小（小于 `reserveTokens`）时，pi 自己的压缩更早，后台摘要来不及提前算完，就是普通的 pi 压缩。
- 压不下去的上下文（整段对话都还没超过 `keepRecentTokens`）不会开始后台摘要。

## 当前状态（2026-12-13）

- 注释拦截在 2026-12-13 用真实模型（deepseek-v4.1-flash）在 pi 里试过：正常写代码时它一行注释都没加，工具层拦截没被触发；正则 `/^\//`、括号里的 `dedent("""…""")`、heredoc 里的 `#` 都顺利写入，没被误拦。当时模型连 `// synthesis translate_off` 也不敢写，用户要注释时只说"配置里能关"，于是在系统提示里补了工具指令和 `/comments allow` 两句。

- 以本地包形式安装：在 pi-extensions 仓库根目录执行 `pi install ./personalize`，写入 `~/.pi/agent/settings.json` 的 `packages`（原来的 `./compaction-model` 条目已用 `pi remove` 删掉）。pi 直接从这个目录加载，不复制文件，修改代码后重启 pi（或执行 `/reload`）即可生效。下面的 `npm run …` 都在 `personalize/` 目录里执行。部署到服务器见仓库的 `docs/deploy.md`。
- 压缩模型目前没有设置：`~/.pi/agent/compaction-model.json` 自 12-05 起就是 `{}`，压缩跟随对话模型。
- 胶囊标签（方括号标签画成彩色胶囊，`/capsule`）在 2026-12-13 删除。
- 打开中的会话在 2026-12-13 用真实 pi 1.10.0（全屏模式，两个 zellij 窗格）看过：窗口里有 `●` 和说明行；回车被拦下，提示里有 pid、zellij 会话和窗格号；退出那个 pi 后标记消失，可以恢复；`pi -c` 打开别处正开着的会话时弹出警告。跨节点的情况没在集群上试过。
- 真实 API 测试（`npm run test:real`）在 2026-12-01 通过：对话回复全部来自 `deepseek/deepseek-flash`，压缩摘要由 `deepseek-anthropic/deepseek-v4-flash` 生成，是 pi 标准的结构化格式。一次压缩约消耗 600 个输入 token 和 650 个输出 token。

## 测试

```bash
npm test                  # 单元测试：模型引用解析、设置文件读写与旧文件迁移、会话登记与存活判断、注释识别、提前压缩阈值与切点（80 个）
npm run test:integration  # 端到端：真实 pi 进程（RPC 模式）+ 本地 mock（同时模拟 OpenAI/Anthropic 两种接口），18 个场景
npm run test:resume       # /resume 窗口标记接 pi 真实的 SessionSelectorComponent：圆点、说明行、回车被拦下、只包一层、关掉后不标、/reload 后由新代码接管（5 个）
npm run test:real         # 真实 DeepSeek：主对话 deepseek/deepseek-flash，压缩 deepseek-anthropic/deepseek-v4-flash
                          # 可用 --main / --compact 换模型，例如：
                          # node test/real-deepseek.mjs --compact deepseek/deepseek-v4-pro:high
```

集成测试覆盖的场景：

- 参数和环境变量能选中模型，并且对话请求和压缩请求分别打到不同的 provider
- 什么都不设置时，走 pi 默认压缩
- 模型不存在时，回退到 pi 默认
- 压缩 provider 报错时，回退到 pi 默认，压缩仍然成功
- `/compaction-model` 的保存、读取、重置
- 拒绝不存在的模型，且不改动设置文件
- 连续两次扩展压缩之间，文件列表能够延续（做过反向验证：去掉合并逻辑后这个用例会失败）
- 提前压缩：上下文超过 `上限 - keepRecentTokens` 时在后台生成摘要（对话内容不变），到 pi 自己的 `reserveTokens` 阈值触发压缩时直接使用预计算摘要、不再发摘要请求；`compaction.enabled: false` 时完全不启动
- 旧的 `compaction-model.json` 能被读到，下一次保存时并入 `personalize.json` 并删除
- 一个 pi 开着的会话，另一个 pi 恢复时被拦下，通知里有前者的 pid；前者退出后删掉了登记，可以恢复
- 用 `--session` 启动到别处正开着的会话时发出警告
- `--no-session` 不登记
- 心跳会重写登记
- 加了注释的 edit 被拒、文件不变，系统提示里有那段话（含工具指令和 `/comments allow` 两句）；`/comments allow` 之后同样的修改能写进去，系统提示里没有那句话
- write 新文件：不带注释能写，带注释被拒

`test:resume` 从 pi 的安装目录（`~/.pi/agent/install/releases/<current-version>`）加载 pi-coding-agent 和 pi-tui，可用 `PI_PACKAGES_DIR` 指向别的 `node_modules`。

所有测试都使用临时目录或内存里的设置，不会碰你的 `~/.pi/agent` 会话和设置。`test:real` 会把真实的 `auth.json`、`models.json` 软链接到临时目录（不复制 key），真实调用 DeepSeek，会产生少量费用。它还会检查每条对话回复实际来自哪个 provider/模型，确认对话没有被带到压缩模型上。

没有跑 TypeScript 类型检查：本机没装 `tsc`。pi 用 jiti 加载扩展时只剥离类型、不做检查；实际行为由上面的测试覆盖。

## 加一项新功能

在 `extensions/personalize/` 里写一个模块，导出 `register<功能名>(pi, store)`，在 `index.ts` 里调用。设置放在 `personalize.json` 里自己的键下：在 `settings.ts` 的 `Settings` 和 `checkSettings` 里加上这个键和它的校验。不依赖 pi 的逻辑单独放一个文件，用 `node --test` 测。

## 文件

```
package.json                                 pi 包清单（pi.extensions）和 npm 脚本
extensions/personalize/index.ts              入口：设置文件位置，挂上各项功能
extensions/personalize/settings.ts           personalize.json 读写、校验、旧文件迁移（纯逻辑）
extensions/personalize/compaction-model.ts   功能：压缩模型（钩子、命令、参数、状态栏）
extensions/personalize/model-ref.ts          压缩模型的纯逻辑：模型引用解析、优先级、思考级别、文件列表
extensions/personalize/early-compaction.ts   功能：提前压缩（后台摘要、边界检查、压缩准备、session_before_compact 接管）
extensions/personalize/early-compaction-rules.ts  提前压缩的纯逻辑：阈值判断
extensions/personalize/open-sessions.ts      功能：打开中的会话（登记、心跳、拦截恢复、启动警告）
extensions/personalize/open-registry.ts      打开中的会话的纯逻辑：登记文件读写、存活判断、位置说明
extensions/personalize/resume-marks.ts       /resume 窗口里的圆点、说明行和回车拦截
extensions/personalize/comment-guard.ts      功能：注释拦截（拦 edit / write、系统提示、/comments 命令）
extensions/personalize/comment-scan.ts       注释拦截的纯逻辑：语言表、按行扫描注释、套用 edit、比较前后
scripts/setup-deepseek.mjs                   用 auth.json 里的 deepseek key 注册 deepseek-anthropic
test/model-ref.test.ts                       单元测试：模型引用
test/settings.test.ts                        单元测试：设置文件
test/open-registry.test.ts                   单元测试：会话登记
test/resume-marks.mjs                        /resume 窗口标记接真实 SessionSelectorComponent
test/comment-scan.test.ts                    单元测试：注释识别
test/comment-guard.test.ts                   单元测试：拒绝理由的文字
test/early-compaction.test.ts                单元测试：提前压缩的阈值和切点
test/harness.mjs                             以 RPC 模式驱动 pi 的测试工具
test/integration.mjs                         mock 端到端测试
test/real-deepseek.mjs                       真实 API 冒烟测试
```
