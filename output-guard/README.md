# output-guard：输出里的 SSH 密钥拦截（单扩展、零依赖）

工具输出、模型回复和 `!` 命令输出里出现 SSH 密钥时，扩展在它进入对话或会话文件之前拦下，把输出替换成一段不含密钥的错误说明。模型不会收到密钥，会话文件里也不会留下密钥。

`package.json` 没有 `dependencies`，只用 node 内置模块和 pi 自带的 `@earendil-works/pi-coding-agent`。`./install.sh` 会直接识别。

## 安装

```sh
pi install ~/Projects/pi-extensions/output-guard
```

服务器上随整个 pi-extensions 文件夹用 `./install.sh` 安装，或 `./install.sh --only output-guard`。

## 守什么

按优先级匹配下面这些模式，命中任意一个就整段替换输出，不在错误信息里回显密钥内容，只在通知里写明命中的类别：

| 类别 | 匹配内容 |
|---|---|
| OpenSSH private key | `-----BEGIN OPENSSH PRIVATE KEY-----` |
| SSH2 private key | `---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----`（也认 `PRIVATE KEY`） |
| PuTTY private key | `PuTTY-User-Key-File-2:`、`PuTTY-User-Key-File-3:` |
| PEM private key | `-----BEGIN RSA PRIVATE KEY-----`、`EC PRIVATE KEY`、`DSA PRIVATE KEY`、`PRIVATE KEY`、`ENCRYPTED PRIVATE KEY` 等 |
| SSH2 public key | `---- BEGIN SSH2 PUBLIC KEY ----` |
| SSH public key | `ssh-rsa`、`ssh-ed25519`、`ssh-dss`、`ssh-ed448`、`ecdsa-sha2-*`、`sk-*@openssh.com`、`*-cert-v01@openssh.com` 加 `AAAA...` 开头的 base64 公钥 |

普通文本里只提到 `ssh-rsa`、或者 base64 片段太短，不会命中。JSON 字符串里被转义的换行不影响私钥头部的匹配。

## 拦哪些输出

- **工具输出**（`tool_result`）：`read`、`bash`、`grep`、`edit`、自定义工具等所有工具的结果都检查，包括 `content` 的文本块、`structuredContent` 和 `details`。命中后 `content` 换成错误说明，`isError` 设为 `true`，`details` 清空，结构化内容随之丢弃。工具最终结果、模型下一轮请求和会话文件里都只剩说明文字。
- **模型回复**（`message_end`）：assistant 消息的文本、thinking 和工具调用参数（`toolCall.arguments`）都检查。命中就整条消息换成提示文字；原消息带工具调用时调用一并去掉，`stopReason` 改成 `stop`，不会执行带密钥的调用。`toolResult` 消息再兜底检查一次，`custom` 消息也检查。
- **用户 `!` / `!!` 命令**（`user_bash`）：包一层本地 bash 执行，命令输出先缓冲，结束时检查；命中就把整段输出替换成错误说明，不发给模型也不写进会话。缓冲意味着 `!` 命令运行时不再边跑边显示，结束后一次性给出（没命中时原样分块交回）。

命中时除了替换输出，还会通过通知栏发一条 `[output-guard] blocked ...` 警告。被占用的工具输出在模型看来是一次普通工具错误，模型能读到说明，但读不到任何密钥片段。

## 命令和设置

设置存在 `output-guard.json`（在 pi 的 agent 目录下，即 `~/.pi/agent/output-guard.json`）：

```json
{
  "mode": "block"
}
```

| 命令 | 作用 |
|---|---|
| `/output-guard` | 交互选择 `block` / `allow`；非交互环境直接显示状态 |
| `/output-guard block` | 拦截（默认） |
| `/output-guard allow` | 放开，不检查 |
| `/output-guard status` | 显示当前模式和来源 |

- 默认 `block`；设置文件不存在也是 `block`。
- 设置文件格式不对（不是 JSON、`mode` 不是 `block`/`allow`）时按 `block` 处理（失败关闭），`/output-guard status` 会报出文件路径和原因。
- 保存时只改 `mode`，不认识的键原样保留；写入用临时文件加改名，避免写坏。
- 拦截打开时，系统提示里会多一段 `output-guard` 说明，告诉模型不要读 SSH 私钥和公钥文件，并说明可以用 `/output-guard allow` 放开。

## 已知限制

- `tool_execution_update` 和 `message_update` 只是通知事件，扩展改不了：工具运行中的实时预览、模型流式生成中的逐字内容，在本地界面上可能短暂看到原文。最终的工具结果、消息和会话记录都会被替换，不会进入下一次模型请求。
- 只检查输出，不检查用户输入。用户自己粘贴进对话的密钥不会在这里被拦，但模型回复里因此出现的密钥会在 `message_end` 被替换。
- 大段 bash 输出被 pi 截断时，pi 可能在 `tool_result` 之前已把完整输出写到临时文件；扩展会替换展示内容和 `details`，但不会删除那个本地临时文件。
- `!` 命令的拦截通过包装本地 bash 执行实现。如果有别的扩展也处理 `user_bash` 并提供远程或自定义执行器，先注册的那个生效，本扩展的包装可能不生效；它不会接管别的扩展已经接管的命令。
- 密钥识别按字符串模式匹配，不是解析密钥格式：只含 base64 正文、被截掉 `-----BEGIN ...-----` 头的私钥，或者被拆成多段分别输出的密钥，认不出来。
- `!` 命令输出在拦截打开时整段缓冲到命令结束才显示，长输出会晚一些出现；内存占用随输出大小增长。

## 测试

```bash
cd output-guard
npm test                  # 单元测试：模式匹配、错误说明、消息替换、设置读写
npm run test:integration  # 真实 pi RPC 进程 + 本地 mock provider，7 个场景
```

集成测试覆盖：`read` 读到私钥/公钥被拦、`bash` `cat` 私钥被拦、模型回复含私钥/公钥被替换、`!` 命令输出被拦，以及 `/output-guard allow` 放开后密钥能进入下一次请求、`/output-guard block` 恢复。每个场景都检查 mock 收到的请求体和会话文件，确认密钥没有出现在里面。

## 文件

```
package.json                                 pi 包清单和 npm 脚本
extensions/output-guard/index.ts             入口：设置文件位置，挂上功能
extensions/output-guard/guard.ts             功能：tool_result / message_end / user_bash 钩子、系统提示、/output-guard 命令
extensions/output-guard/rules.ts             纯逻辑：扫描工具结果和消息、生成错误说明、替换消息
extensions/output-guard/scan.ts              纯逻辑：SSH 密钥模式匹配、嵌套值扫描
extensions/output-guard/settings.ts          output-guard.json 读写和校验
test/scan.test.ts                            单元测试：模式匹配
test/rules.test.ts                           单元测试：错误说明和消息替换
test/settings.test.ts                        单元测试：设置文件
test/harness.mjs                             以 RPC 模式驱动 pi 的测试工具
test/integration.mjs                         mock 端到端测试
```
