# zellij-shell：agent 的长命令跑在你能看、能操作的 zellij shell 里（单扩展、零依赖）

`shell` 工具把 agent 的仿真、回归、长构建这类命令，敲进这个 pi 会话**专属的 zellij session** 里的常驻 shell。你在 zellij 里直接看实时输出，也能上手操作：按 Ctrl-C、改个参数重跑、查个文件。shell 的环境（`cd`、`module load`、`source` 过的变量）你和 agent 共用，一直保留。

agent 这一侧的能力和 bg-process 的 `process` 工具一样：退出和 watch 匹配会主动叫醒 agent，长输出只给关键行摘要（带日志行号），长任务有定时检查，扩展自己开始的轮次有刹车。

和 bg-process 可以一起装，两者分工如下：

- **zellij-shell**：仿真、回归、长构建，以及你可能要看或要接手的命令。
- **bg-process**：dev server、watcher、日志 tail，以及 bash 工具（超过 60 秒的 bash 命令自动转后台）。

bg-process 的工具说明里也写了：有 `shell` 工具时，长任务改用它。

文件都在 `extensions/zellij-shell/` 下：

| 文件 | 内容 |
|---|---|
| `index.ts` | 工具、通知、定时检查 |
| `panes.ts` | shell 池、session 的保留与接回 |
| `shell.ts` | 解析 shell 的原始输出 |
| `zellij.ts` | zellij 命令行封装、shell 启动脚本 |
| `manager.ts`、`digest.ts` | 从 bg-process 复制来的，各包互不依赖 |

只用 node 内置模块和 pi 自带的包，不需要 `npm install`。

## 安装

```sh
pi install ~/Projects/pi-extensions/zellij-shell
```

需要 PATH 里有 `zellij`，还需要 util-linux 的 `script`。shell 推荐 fish 4，它自带 OSC 133；bash 和 zsh 由扩展注入集成脚本。

## `shell` 工具

| action | 作用 | 主要参数 |
|---|---|---|
| `start` | 把命令敲进一个空闲的 shell，shell 开始执行就返回 id（`p1`…），结果里写明 session、shell、主机和目录 | `command`，可选 `name`、`cwd`、`env`（`["K=V"]`）、`shell`（指定 shell，如 `s2`）、`watch`、`notify`、`timeout`（秒）、`checkEvery`（秒） |
| `list` | 列出各个 shell（种类、主机、状态）和所有进程（用户启动的会标出来） | – |
| `output` | 输出：短的原样给出，长的给摘要；带 `tail` 时原样给最后 N 行 | `id`，可选 `tail`、`grep` |
| `wait` | 阻塞到命令结束、出现 `until` 匹配的新行，或超时 | `id`，可选 `until`、`timeout`、`tail` |
| `write` | 往命令所在的 pane 输入（REPL 等交互程序） | `id`、`input`，可选 `end`（发 Ctrl-d） |
| `kill` | 先发 Ctrl-C，3 秒后还在跑，本机命令就对前台进程组发 SIGKILL；远端命令只发 Ctrl-C | `id` |
| `clear` | 从列表里清掉已结束的进程，日志保留 | 可选 `id` |
| `watch` | 修改运行中进程的 watch、退出通知方式或定时检查 | `id`，以及 `watch`、`notify`、`checkEvery` 中的至少一项 |
| `screen` | pane 现在显示的画面（全屏程序、提示符） | `id` |
| `keys` | 在 pane 里按键，返回按完之后的画面末尾；只能作用于正在那个 shell 里跑的命令 | `id`、`keys`（如 `["Ctrl c"]`） |

你在 shell 里自己启动的命令，模型对它 `write`、`keys`、`kill` 时必须带 `userAsked: true`，工具说明要求只在你要求时这样做。

通知、`wait` 的分段和提前结束、定时检查（含退避）、刹车、关键行摘要、`.pi/log` 里的日志，规则都和 bg-process 相同，见 `bg-process/README.md`。不同之处只有消息前缀，这里是 `[zellij-shell]`。

## session 和 shell

- **session 名**：形如 `pi-<目录名>-<会话 id 的哈希前 8 位>`。第一次 `start` 时，扩展在后台建好这个 session，并弹一条提示，写出 session 名和 attach 命令。pi 本身是否跑在 zellij 里都可以。
- **shell**：默认是你的登录 shell（`$SHELL`，可用 `PI_ZELLIJ_SHELL_PATH` 指定），外面套了一层 `script`。
- **文件位置**：启动脚本、原始输出和运行中的日志放在 `$XDG_STATE_HOME/pi-zellij-shell/<session>/`（默认 `~/.local/state/…`）。
  - 放在持久存储里，是因为重启后 zellij 复活 shell 时还要用启动脚本，也免得日志占满放在内存里的 tmpfs。
  - 目录必须是你自己的、权限 0700，否则拒绝使用。
  - shell 空闲时，原始输出超过 64 MiB 就会截短。
- **初始化**：每个新 shell 先 source 一遍 `PI_ZELLIJ_SHELL_INIT` 指定的文件，适合放仿真环境的 setup。
- **怎么切出每条命令**：扩展按 shell 自己报的 OSC 133 标记切出输出和退出码。命令开始的标记带命令文本，命令结束的标记带退出码。bash 要 4.4 以上才有 `PS0`，更旧的用 DEBUG trap。

## 挑哪个 shell

- **自动挑**：挑停在本机提示符、没人在里面打字、也没有 client 聚焦着的 shell。都不空闲时新开一个，最多 8 个。用 `shell` 参数可以指定某个 shell，但你正聚焦着的 shell 不会被写入。
- **语法**：命令按那个 shell 的语法写。fish 没有 `do/done`、`then/fi`、`$?`；要用 bash 语法就包成 `bash -c '…'`。本机 fish 会先用 `fish -n` 预检，不合法就不输入，错误返回给模型。远端 shell 3 秒内没开始执行时，只在确认输入行里全是模型敲的内容时，才用 Ctrl-C 清掉。
- **abbr 防护**：输入时用 paste，并在末尾补一个空格，所以 fish 的 abbr（例如 `r` 展开成 `sudo systemctl reboot`）不会被展开。
- **远程**：命令里 ssh 到别的机器（例如 `ssh THU`）后，远端 fish 的标记会穿过 ssh 传回来，那个 shell 就成了远端 shell。之后要用 `shell` 参数指名才会用它，自动挑选时不会挑。
- **目录**：没给 `cwd` 时，命令在 shell 当前所在的目录跑（前面的 `cd` 会留下来），结果里会写明是哪个目录。
- **不要 `exit`**：命令里不要在顶层写 `exit`，那会关掉共用的 shell。要表示失败用 `false`，或者 `bash -c '…; exit N'`。

## 你在 zellij 里做什么

- **看和打字**：zellij 0.46 的提醒收件箱（`Ctrl o` 再按 `i`）列出各个 session 里需要注意的 pane，选中能看实时画面，点进去就能打字。`Ctrl o` 再按 `n` 跳到下一个需要注意的 pane，`Ctrl o` 再按 `Tab` 跳回原处。也可以点标签栏上的 `[ ✗ 1 failed · 2 running ▾ ]`，或者 `zellij attach <session 名>`。
- **快捷键要自己加**：配置里写了 `keybinds clear-defaults=true` 时，0.46 新增的这三个键不会自动出现，要在 `session { … }` 里加上：
  ```kdl
  bind "i" { ToggleSessionCard; SwitchToMode "normal"; }
  bind "n" { GoToNextAttention; SwitchToMode "normal"; }
  bind "Tab" { ToggleSession; SwitchToMode "normal"; }
  ```
- **只在收件箱里看，不算 attach**：`list-clients` 看不到在收件箱里看实时画面的人，回车切进 pane 之后才算。所以：
  - 你在收件箱里往 shell 里打字时，扩展是从 shell 的回显里看出有人在打字，从而避开这个 shell；
  - 只是看着、没有打字时，"有人 attach 就保留 session"这条规则看不到你。
- **pane 名字**：pane 名字显示状态：
  - 在跑：`<名字> ▶`；
  - 成功：`<名字> ✓ 3m12s`；
  - 失败：`<名字> ✗ exit 1`。

  扩展同时写 OSC 7501 状态：在跑、完成、出错（消息里带第一类错误行）、等密码（`blocked:auth`），所以收件箱里能看出来。模型看过结果后，pane 被标为已读，名字恢复成 `s1` 这样的 shell 名。
- **你自己敲的命令**：超过 2 秒的命令登记为进程，标为用户启动。它结束时按 `PI_ZELLIJ_SHELL_USER_COMMANDS`（默认 `context`）附在下一轮对话里，不单独叫醒模型。2 秒内结束的不登记。
- **停止和关 pane**：你按 Ctrl-C 停掉模型的命令，或者关掉它的 pane，都算"被用户停止"，模型没有要求就不会重跑。

## pi 结束之后

- **保留还是删除**：退出 pi、`/new`、`/resume` 到别处、`/fork` 时，只要还有命令在跑（停在远端提示符的 ssh 也算），或者有人 attach 着，session 就保留，命令继续跑；否则删除 session。保留时会让 zellij 存一次盘，供重启后复活用。
- **接回**：同一个会话再打开 pi（`/resume`、`pi --continue`）时，扩展接回这个 session，补读离开期间的输出，并汇报这期间结束的、由模型启动的命令。
  - 离开期间你敲的命令不汇报，因为扩展不知道它们跑了多久。
  - 进程编号接着上次的往下排，不会覆盖旧日志。
- **崩溃之后**：每次有命令开始或结束都会保存一次状态，所以 pi 异常退出后，同一个会话的下一个 pi 也能接回。
- **重启之后**：接回时 zellij 复活这个 session，shell 重新启动并初始化，旧的输出不再重读。之前在跑的命令按"结果未知"结束。
- **孤儿清理**：每次启动时，扩展会删掉同时满足以下条件的旧 session：
  - 没有 pi 持有；
  - 所有 shell 都停在本机提示符；
  - 没人 attach；
  - 没有还没汇报给它那个 pi 的命令。这一条有 7 天期限：7 天内等那个 pi 回来汇报，过期后照常清理。

## 模式和版本

- **哪些模式能用**：只在交互模式下可用。RPC 模式和一次性会话（`pi -p`、子代理）里，`shell` 工具不提供给模型。`PI_ZELLIJ_SHELL=on` 让 RPC 模式也能用，集成测试就是这样跑的；`off` 关掉这个工具。
- **zellij 版本**：核心功能（常驻 shell、切分输出、退出码、复活）在 0.45 上就能用。收件箱、OSC 7501 状态和"标记为已读"要 0.46，在 0.45 上会被安静地忽略。本机和 THU 现在都是 0.46.1。

## 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `PI_ZELLIJ_SHELL` | `auto` | `auto`：交互模式下启用；`on`：RPC 模式也启用；`off`：关闭 |
| `PI_ZELLIJ_SHELL_PATH` | `$SHELL` | shell 程序 |
| `PI_ZELLIJ_SHELL_INIT` | – | 每个新 shell 先 source 的文件 |
| `PI_ZELLIJ_SHELL_USER_COMMANDS` | `context` | 你敲的长命令怎么告诉模型：`context`、`turn`、`none` |
| `PI_ZELLIJ_SHELL_WAIT_SLICE` | `60` | 交互和 RPC 会话里，单次 `wait` 最长多少秒 |
| `PI_ZELLIJ_SHELL_CHECK_EVERY` | `auto` | 定时检查：`auto`、`off` 或一个间隔（如 `10m`） |
| `PI_ZELLIJ_SHELL_CHECK_MIN` | `30` | 定时检查的最短间隔（秒） |
| `PI_ZELLIJ_SHELL_MAX_AUTO_TURNS` | `30` | 两条用户消息之间，扩展最多自己开始几轮 |

## 测试

```sh
node --test test/shell.test.ts     # 输出解析：OSC 133/7 标记、任意切分、ssh 嵌套与断线、全屏程序、用户输入检测、右侧提示符、快照恢复
node --test test/zellij.test.ts    # session 命名、client 解析、OSC 7501、bash 集成脚本（含 4.4 以下的 DEBUG trap 加 PROMPT_COMMAND）
node --test test/panes.test.ts     # 真实 zellij 和 fish：命令与退出码、并发开新 shell、fish 语法预检、初始化文件与 abbr、用户命令、打字与聚焦、Ctrl-C、关 pane、kill、嵌套 shell、exit、保留与接回、崩溃后接回、重启后复活、孤儿清理、原始输出截短、attention（0.46）
node --test test/manager.test.ts test/digest.test.ts   # 从 bg-process 复制来的进程管理和摘要
node --test test/integration.mjs   # 真实 pi 和 zellij：shell 里跑并通知、用户命令附在下一轮、kill 用户命令要 userAsked、pi 退出后保留并接回、非交互模式下不提供工具、交互模式
```

- **依赖**：`panes` 和 `integration` 两组需要 `zellij`、`fish`，`integration` 还要 `pi`。`ZELLIJ_SHELL_TEST_FISH` 可以指定 fish 的路径。
- **隔离**：测试都用独立的 `ZELLIJ_SOCKET_DIR` 和状态目录，碰不到你正在用的 session。
