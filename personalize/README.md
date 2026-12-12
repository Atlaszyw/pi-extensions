# personalize：pi 的个性化设置

一个放个人定制的 pi 包。每项功能是一个独立模块，共用一个设置文件 `~/.pi/agent/personalize.json`。目前有两项：

| 功能 | 作用 | 命令 |
|---|---|---|
| 压缩模型 | 上下文压缩（自动压缩和 `/compact`）改用你指定的 provider/模型，对话模型不变 | `/compaction-model` |
| 胶囊标签 | pi 界面里的方括号标签（`[群聊]`、`[后台进程]`、`[skill]`、`[compaction-model] …`）画成彩色胶囊 | `/capsule` |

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
  "capsule": { "enabled": true, "style": "round" }
}
```

- 由 `/compaction-model` 和 `/capsule` 写入，也可以手改。写入时只改对应的键，其他键原样保留，包括本版本不认识的键。
- 旧版把压缩模型存在 `~/.pi/agent/compaction-model.json`（`{"model": …}`）。`personalize.json` 里没有 `compactionModel` 时会读这个旧文件。下一次通过任一命令保存时，旧值会并入 `personalize.json`，旧文件随之删除，以免之后重置的设置又被它带回来。旧文件读不了（格式坏了）时直接忽略，也不删除，留给你自己处理。
- 文件格式不对（不是 JSON、类型错、`style` 取值不认识）时，命令会报出文件路径和原因。压缩照常回退到 pi 默认，胶囊标签按默认值显示。

## 胶囊标签

方括号标签画成胶囊：`[` 换成左端圆角，`]` 换成右端圆角，标签文字放在胶囊底色上。底色取自标签原来的颜色：强调色按钮变成紫色胶囊，警告变成黄色，错误变成红色，暗色说明变成灰色。文字自动选黑色或白色，取对比度高的那个。

```
/capsule            # 交互选择：round / half / block / 关闭
/capsule round      # 圆角胶囊，用 Nerd Font 的  （默认）
/capsule half       # ▐标签▌，任何字体都有
/capsule block      # 纯色块，两端是带底色的空格
/capsule off        # 关闭，恢复方括号（on 重新打开）
/capsule status     # 当前状态和来源
```

环境变量 `PI_CAPSULE=off|on|round|half|block` 优先于设置文件，只对当前 shell 生效。终端字体不是 Nerd Font 时，`round` 的两端会显示成方块或问号，改用 `half`。

### 工作原理

- 改写发生在 pi-tui 输出每一行之前的最后一步（`TuiAltScreen` 和 `TuiMainScreen` 共同基类上的 `applyLineResets`）。pi 自己和所有扩展画出的内容都会经过这里，全屏和非全屏两种 TUI 模式都生效，它们不需要做任何改动。
- **每个字符的列位置不变**：`[` 和 `]` 各换成一个单宽字符，标签不动。扩展按方括号文本算出的鼠标点击区域（intercom 的 `[群聊]`、bg-process 的 `[后台进程]` 等）照样对得上。
- 全屏模式下在对话区选中复制时，pi 从改写之前的内容取文字，复制出来仍是方括号。界面上其他区域（按钮栏等）复制出来是胶囊的两端字符。
- 补丁挂在全局，`/reload` 之后只会挂一次，新加载的代码接替旧的。会话结束（`session_shutdown`）时停止改写，下次 `session_start` 再打开。只在 TUI 模式下生效，RPC、print、JSON 模式不改写。
- 没有自身颜色的标签（只有粗体或暗色）用主题的 accent / muted 色。每帧都重新读主题，pi 运行中切换主题（包括跟随系统明暗）后，下一帧就换成新颜色。
- 每帧大部分行不会变化，改写结果有缓存。不含方括号的行不进缓存。缓存分两代，每 30 帧轮换一次：每帧都画的行一直留在缓存里，非全屏模式下即使每帧都要处理整篇文档也不会反复重算（12000 行全带标签时约 0.9 ms/帧）；60 帧没画过的行会被丢掉。
- 改写过程中如果抛出异常，就停止改写，这一帧照原样画出，并在 stderr 记一行，不会让 pi 的界面崩掉。

### 哪些方括号会改写

以下条件全部满足才改写，避免误伤代码和正文：

- `[` 本身有颜色、粗体或暗色，且没有下划线、反显或隐藏属性（搜索高亮、选区、链接不改写）。
- `[` 和正文分得开，满足下面两种情况之一：
  - **自带样式**：样式变化紧挨在 `[` 前面（中间没有字符），而且颜色、底色、粗体或暗色和前一个字符不同。按钮（`[群聊]`）和消息标签（`[skill]`）属于这种。
  - **在行首**：`[` 前面只有空格，或者只有"一个词加冒号"（pi 的 `Error: [ext] …`、`Warning: [ext] …`）。通知前缀属于这种。

  正文中间的方括号保持原样，紧跟在行内代码或粗体后面也一样（如 thinking 里的 ``run `npm test` [bar]``）。没上色的代码（`a[i]`、`logic [7:0]`）也不改写。
- 标签内部没有别的样式变化。搜索命中、选区、光标落在标签里，或者覆盖层（复制提示、弹窗）盖住标签的一部分时，保持方括号，各自的颜色不受影响。
- 标签宽 1–32 列，里面没有方括号，首尾不是空格。勾选框（`[x]`、`[ ]`）、纯数字和范围（`[3]`、`[7:0]`）不改写。含有 `" ' \` = ; { } < > $ \` 的不改写。
- `[` 前面是行首、空格、制表线或标点，不能是字母或数字；`]` 后面是行尾、空格或标点，不能是 `(` 或 `[`，这样 markdown 链接不受影响。
已知会被改写、但不算按钮的情况：着色的文字中以标签开头的行，例如代码块里的 TOML `[package]`，或者正文折行后恰好以 `[xx]` 开头的那一行；以及行内代码 `` `[群聊]` ``。模型选择器里型号后面的 ` [provider]` 因为前面隔了空格，保持方括号。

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

- 只接管上下文压缩。`/tree` 切换分支时生成的分支摘要（`session_before_tree`）仍然使用对话模型。

## 当前状态（2026-12-11）

- 以本地包形式安装：在 pi-extensions 仓库根目录执行 `pi install ./personalize`，写入 `~/.pi/agent/settings.json` 的 `packages`（原来的 `./compaction-model` 条目已用 `pi remove` 删掉）。pi 直接从这个目录加载，不复制文件，修改代码后重启 pi（或执行 `/reload`）即可生效。下面的 `npm run …` 都在 `personalize/` 目录里执行。部署到服务器见仓库的 `docs/deploy.md`。
- 压缩模型目前没有设置：`~/.pi/agent/compaction-model.json` 自 12-05 起就是 `{}`，压缩跟随对话模型。
- 胶囊标签用默认值（开，round）。已在真实 pi 会话（全屏模式）里看过：`[群聊]` 按钮和 `Error: [capsule] …` 都画成了胶囊。
- 2026-12-11 独立审查找出 7 个问题，都已修复并补了测试：行内样式之后的正文方括号被改写；标签里的搜索高亮、选区、光标被吞掉；覆盖层盖住半个标签时连同覆盖层的文字一起被画进胶囊；缓存超过 4000 行后每帧全部重算；行首规则能被大段缩进绕过；运行中切换主题后颜色不跟着变；旧设置文件格式坏了会连带让 `personalize.json` 读不出来。
- 真实 API 测试（`npm run test:real`）在 2026-12-01 通过：对话回复全部来自 `deepseek/deepseek-flash`，压缩摘要由 `deepseek-anthropic/deepseek-v4-flash` 生成，是 pi 标准的结构化格式。一次压缩约消耗 600 个输入 token 和 650 个输出 token。

## 测试

```bash
npm test                  # 单元测试：模型引用解析、设置文件读写与旧文件迁移、胶囊改写规则和缓存（53 个）
npm run test:integration  # 端到端：真实 pi 进程（RPC 模式）+ 本地 mock（同时模拟 OpenAI/Anthropic 两种接口），10 个场景
npm run test:tui          # 胶囊改写接到 pi 真实的 pi-tui 上：主屏和全屏两种渲染器、列宽不变、开关、切换主题、只挂一次（6 个）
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
- 旧的 `compaction-model.json` 能被读到，下一次保存时并入 `personalize.json` 并删除
- `/capsule` 的保存、关闭、状态查询、拒绝不认识的参数

`test:tui` 从 pi 的安装目录（`~/.pi/agent/install/releases/<current-version>`）加载 pi-tui，可用 `PI_PACKAGES_DIR` 指向别的 `node_modules`。终端用一个记录输出的假对象代替，检查 pi-tui 真正写出的内容。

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
extensions/personalize/capsule.ts            功能：胶囊标签（挂到 pi-tui、/capsule 命令、主题取色）
extensions/personalize/capsule-render.ts     胶囊改写的纯逻辑：哪些方括号算标签、怎么画
scripts/setup-deepseek.mjs                   用 auth.json 里的 deepseek key 注册 deepseek-anthropic
test/model-ref.test.ts                       单元测试：模型引用
test/settings.test.ts                        单元测试：设置文件
test/capsule-render.test.ts                  单元测试：胶囊改写
test/capsule-tui.mjs                         胶囊改写接真实 pi-tui
test/harness.mjs                             以 RPC 模式驱动 pi 的测试工具
test/integration.mjs                         mock 端到端测试
test/real-deepseek.mjs                       真实 API 冒烟测试
```
