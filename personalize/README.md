# personalize：pi 的个性化设置

一个放个人定制的 pi 包。每项功能是一个独立模块，共用一个设置文件 `~/.pi/agent/personalize.json`。目前有一项：

| 功能 | 作用 | 命令 |
|---|---|---|
| 压缩模型 | 上下文压缩（自动压缩和 `/compact`）改用你指定的 provider/模型，对话模型不变 | `/compaction-model` |

这个包原名 `compaction-model`，2026-12-11 改名并扩成现在的样子。压缩模型的命令、参数、环境变量都没变。

另外带有个人常用的 skill（`skills/`），不用设置文件：

| skill | 用途 |
|---|---|
| `slang-lint` | 用 slang 给 RTL 或 UVM 测试平台做 lint 和编译检查。它能直接复用 VCS 的 filelist：附带的 `vcs-compat.f` 会跳过 VCS 专用选项。skill 里有环境报错和代码报错的对照表，说明怎么处理 VCS 加密的 UVM、`$fsdb*` 系统任务、宏跨文件可见和 timescale，什么时候不该用 `--lint-only`，以及怎么开警告、怎么屏蔽第三方代码 |

`slang-lint` 需要 slang 在 PATH 里。目前在 slang 12.2 上验证过，CentOS 7 可以用 musl 静态版。

## 设置文件

```json
{
  "compactionModel": "deepseek-anthropic/deepseek-v4-flash"
}
```

- 由 `/compaction-model` 写入，也可以手改。写入时只改对应的键，其他键原样保留，包括本版本不认识的键。旧版画胶囊标签时留下的 `capsule` 键会被忽略，原样保留。
- 旧版把压缩模型存在 `~/.pi/agent/compaction-model.json`（`{"model": …}`）。`personalize.json` 里没有 `compactionModel` 时会读这个旧文件。下一次通过任一命令保存时，旧值会并入 `personalize.json`，旧文件随之删除，以免之后重置的设置又被它带回来。旧文件读不了（格式坏了）时直接忽略，也不删除，留给你自己处理。
- 文件格式不对（不是 JSON、类型错）时，命令会报出文件路径和原因。压缩照常回退到 pi 默认。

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
- 胶囊标签（方括号标签画成彩色胶囊，`/capsule`）在 2026-12-13 删除。
- 真实 API 测试（`npm run test:real`）在 2026-12-01 通过：对话回复全部来自 `deepseek/deepseek-flash`，压缩摘要由 `deepseek-anthropic/deepseek-v4-flash` 生成，是 pi 标准的结构化格式。一次压缩约消耗 600 个输入 token 和 650 个输出 token。

## 测试

```bash
npm test                  # 单元测试：模型引用解析、设置文件读写与旧文件迁移（26 个）
npm run test:integration  # 端到端：真实 pi 进程（RPC 模式）+ 本地 mock（同时模拟 OpenAI/Anthropic 两种接口），9 个场景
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
scripts/setup-deepseek.mjs                   用 auth.json 里的 deepseek key 注册 deepseek-anthropic
test/model-ref.test.ts                       单元测试：模型引用
test/settings.test.ts                        单元测试：设置文件
test/harness.mjs                             以 RPC 模式驱动 pi 的测试工具
test/integration.mjs                         mock 端到端测试
test/real-deepseek.mjs                       真实 API 冒烟测试
```
