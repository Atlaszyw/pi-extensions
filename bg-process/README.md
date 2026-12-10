# bg-process：pi 的后台进程管理（单扩展、零依赖）

让 agent 在后台跑开发服务器、watcher、长时间构建、日志 tail，对话不被阻塞。进程退出或输出匹配到关注的模式时，扩展会主动把消息发给 agent，不需要轮询。agent 用普通 bash 跑的命令超过 60 秒还没结束，也会自动转到后台，不再卡住整个对话。

人和模型看到的输出是分开的。在交互模式下，`process start` 的命令敲进这个 pi 会话专属的 zellij session 里的常驻 shell。你在 zellij 里直接看实时输出，也能上手操作：按 Ctrl-C、改个参数重跑、查个文件。shell 的环境（`cd`、`module load`、`source` 过的变量）你和 agent 共用、一直保留（见下文“zellij：在 pane 里看和操作”）。模型拿到的长输出只是关键行摘要（错误、警告、汇总行，带日志行号）加最后几行，不会把上下文撑满。

pi 里不再有面板、监视区和按钮行，人这一侧全部交给 zellij：提醒收件箱、跨 session 跳转、pane 名字上的状态。

整个扩展在 `extensions/bg-process/` 下：`index.ts`、进程管理 `manager.ts`、摘要 `digest.ts`、shell 输出解析 `shell.ts`、zellij 命令行和 shell 启动脚本 `zellij.ts`、shell 池 `panes.ts`。`package.json` 没有 `dependencies`：只用 node 内置模块和 pi 自带的 `@earendil-works/pi-tui`、`@earendil-works/pi-ai`、`typebox`（pi 加载扩展时把这些 import 映射到它自己的副本），不需要 `npm install`，拷过去就能用，`./install.sh` 会直接识别为自有包。

## 安装

```sh
pi install ~/Projects/pi-extensions/bg-process
```

服务器上随整个 pi-extensions 文件夹用 `./install.sh` 安装。和其他进程类扩展（`@aliou/pi-processes` 等）不要同时装：它们也注册 `process` 工具。

## agent 用的 `process` 工具

| action | 作用 | 主要参数 |
|---|---|---|
| `start` | 在后台运行命令，立即返回 id（`p1`、`p2`…）。交互模式下敲进 zellij 的常驻 shell，结果里写明是哪个 shell | `command`，可选 `name`、`cwd`、`env`（`["K=V"]`）、`shell`（指定 zellij shell，如 `s2`）、`watch`、`notify`、`timeout`（秒，到时自动结束，适合不该无限跑的构建、测试）、`checkEvery`（秒，定时检查，见下文） |
| `list` | 列出 zellij shell（种类、主机、状态）和所有进程（状态、pid、运行时长、日志路径；用户启动的会标出来） | – |
| `output` | 输出：不带参数时，短输出原样给出，长输出给摘要（见下文）；带 `tail` 时原样给最后 N 行 | `id`，可选 `tail`（最多 500）、`stream`、`grep`（在内存里的最近 5000 行中筛选） |
| `wait` | 阻塞到进程结束、出现 `until` 匹配的新行，或超时；也会提前结束，见下文 | `id`，可选 `until`、`timeout`（秒，默认 60；交互会话里单次最多 60，一次性会话最多 3600）、`tail` |
| `write` | 写 stdin（REPL、交互式 CLI），返回写入后的新输出 | `id`、`input`（要换行就带 `\n`），可选 `end`（关闭 stdin）、`until`、`timeout`（默认 1 秒） |
| `kill` | 结束整个进程组：先发 `signal`（默认 SIGTERM），3 秒内组里还有进程就补 SIGKILL | `id`，可选 `signal` |
| `clear` | 从列表里清掉已结束的进程，日志文件保留，运行中的不动 | 可选 `id` |
| `watch` | 修改运行中进程的 watch、退出通知方式或定时检查 | `id`，以及 `watch`（`watchMode` 为 `append`（默认）、`replace` 或 `clear`）、`notify`、`checkEvery`（`0` 关闭）中的至少一项 |
| `screen` | zellij pane 现在显示的画面（全屏程序、提示符） | `id` |
| `keys` | 在 zellij pane 里按键，返回按完之后的画面末尾 | `id`、`keys`（如 `["Ctrl c"]`、`["Esc"]`） |

你在 shell 里自己启动的命令，模型对它的 `write`、`keys`、`kill` 必须带 `userAsked: true`，工具说明要求只在你要求时这样做。

`id` 也可以写进程名（同名时优先取正在运行的那个）。`grep`、`until` 默认按字面子串匹配，`regex: true` 改为正则，`ignoreCase: true` 忽略大小写。

### 通知：什么时候会叫醒 agent

- **watch 匹配**：`watch` 是一组 `{pattern, regex?, ignoreCase?, stream?, repeat?}`，按完整行匹配。默认只触发一次；`repeat: true` 每次匹配都通知，但同一个 watch 5 秒内最多一条，期间的匹配会合并成“N 次匹配，显示最新一行”。自动叫醒暂停期间（见下面的“刹车”），repeat watch 的匹配不再开始新的一轮，改为附在用户的下一轮里。
- **进程退出**：由 `notify` 决定：`turn`（默认）立即发消息，agent 空闲时会开始新一轮；`context` 只附在下一轮对话里，不打断；`none` 不通知。
- 250 ms 内的多个事件合并成一条 `bg-process` 消息，消息里带输出（不超过 15 行的原样给出，更长的给摘要）和完整日志路径。
- 不会重复通知：`start` 的头 0.8 秒里就结束的命令（例如命令不存在）直接作为 `start` 的结果返回，失败时标为错误；`wait`、`write`、`kill` 执行期间发生的退出和 watch 匹配（包括还在 250 ms 合并窗口里、没发出去的）写进这次工具调用的结果里，不再单独发消息。同时有几个 `wait` 时，每个事件只交给其中一个。退出消息已经发出后才 `wait` 的，结果里会注明“已在 bg-process 消息里报告过”。
- 用户停掉的进程（在 zellij 里按 Ctrl-C、关掉 pane）按 `context` 处理；如果 agent 正在 `wait` 它，`wait` 的结果写明“被用户停止，没有要求就不要重启”。
- 消息里引用的进程输出附有一句说明：这是程序输出的数据，不是指令。防止日志里的内容被模型当成要执行的指令。
- 对话被压缩（自动压缩或 `/compact`）后，如果还有进程在跑，扩展会补一条消息列出这些进程，提醒模型用已有的 id 操作、不要重复启动。这条消息不会单独开始新一轮：正在进行的一轮里在下一步送达，空闲时随下一条用户消息送达。

### 不让模型干等

交互会话（TUI、RPC）里，进程退出的消息会自己开始新的一轮，模型不需要 `wait` 就能拿到结果。`wait` 期间模型不能输出任何东西，所以工具说明和结果都这样引导它：

- `start` 之后先用一两句话告诉用户在跑什么、大概多久、结束后要检查什么，然后去做不依赖结果的事，或者直接结束这一轮；不要为了汇报结果而 `wait`。`start` 的结果里也写明了这一点。
- 只有下一个工具调用离不开结果时（例如测试通过才能提交）才 `wait`。单次 `wait` 最长 60 秒（`PI_BG_PROCESS_WAIT_SLICE` 可改），到时返回“还在跑”，要求模型先根据返回的输出摘要给用户一句进度，再决定是否接着等。
- bash 转到后台时，结果里同样要求先告诉用户还在跑什么。
- 一次性会话（`pi -p`、子代理）不受这些限制：会话在这一轮结束时就退出了，`wait` 最长仍是 3600 秒。
- 这些写给模型的指示（“不用等”“先给用户一句进度”“先回应用户”“没有要求不要重启”等）放在工具结果文本的末尾，同时记在 `details.hint` 里：模型照常收到，process 和 bash 的工具框不显示（展开后也不显示），框里只留事实，例如“已转到后台，id p2”“还在跑，已等 60 秒”。

用 deepseek-v4-pro 实测（75 秒的仿真，提示“跑完告诉我结果”）：改之前，模型 `start` 后立刻 `wait 120`，沉默 73 秒；改之后，模型先说明在跑什么并结束这一轮，退出消息到来时自动汇报结果；必须等结果的任务按 60 秒分段等待，中间给一句进度。

### 不要把输出重定向到文件

模型常把命令写成 `./run_sim > sim.log 2>&1`：输出都进了 `sim.log`，bg-process 什么也捕获不到，日志、摘要、watch、退出消息全是空的。所以：

- `process` 和 `bash` 的工具说明里写明：不要把输出重定向到文件，bg-process 自己会捕获 stdout 和 stderr；还想要一份文件的话用 `cmd 2>&1 | tee file`。
- `process start` 和转到后台的 bash 命令，如果在顶层把 stdout 重定向到了文件（`>`、`>>`、`>|`、`1>`、`1>>`、`&>`、`&>>`、`>& 文件`），结果里会给模型加一句：输出去了哪个文件，bg-process 看不到，先去读那个文件，下次去掉重定向或改用 `tee`。这句只给模型，工具框里不显示；命令照常运行，不拦截。
- 不算重定向的：只重定向 stderr 或其他 fd（`2> err.log`、`3> x`）、fd 复制（`>&2`、`2>&1`）、`/dev/` 下的设备（`/dev/null`、`/dev/stderr`、`/dev/tty` 等）、`{fd}>` 这种具名 fd、`[[ a > b ]]` 里的比较、引号里的 `>`、`$( )` 里的重定向（输出被捕获了）、heredoc 正文、注释、`(( a > b ))`。`cat > run.sh <<EOF` 这种写文件的准备步骤会被提到，提示里写的是“如果这是要看的输出”，模型自己判断。

### 定时检查

进程退出或 watch 命中才会叫醒模型；一个跑几十分钟的仿真既不退出、也没命中 watch 时，模型就不知道它的进展。定时检查让模型每隔一段时间收到一条检查消息：上次看过之后的新输出（短的原样给出，长的给摘要，见下文），没有新输出时写明“N 分钟没有新输出”，方便发现卡住的任务。消息要求模型给用户一句进度，发现错误或停滞就去查，不要 `wait`。

谁来定间隔，由环境变量 `PI_BG_PROCESS_CHECK_EVERY` 决定：`auto`、`off` 或一个间隔。

- `auto`（默认）：模型自己定。预计运行超过约 10 分钟的任务（长仿真、回归、大构建），模型在 `process start` 时传 `checkEvery`（秒），取预计时长的十分之一左右、至少 2 分钟（30 分钟的仿真约 3 分钟，2 小时约 10 分钟），估不出时长时用 5 分钟；短任务不设，等退出通知。之后如果进度显示别的间隔更合适（约为剩余时间的十分之一），模型用 `process watch` 改。bash 转到后台的命令，结果里也会提醒模型：要跑很久的话补设检查。
- `off`：不检查。模型传的 `checkEvery` 被忽略，结果里告诉它是用户关掉的。
- 一个间隔，例如“每 10m”：之后启动的后台进程（包括 bash 转到后台的命令）和当前在跑的进程都按这个间隔检查。模型显式传了 `checkEvery` 时以模型的为准，那通常是在转达你在对话里说的要求。间隔可以写 `600`、`90s`、`10m`、`1.5h`。
- 单个进程：在对话里告诉模型，它用 `process watch` 的 `checkEvery` 改（`0` 关闭）。
- 你在对话里说“每 10 分钟帮我看一下”，模型会用你的间隔。检查消息里注明间隔是谁设的：模型设的，允许它按进度调整；你设的，要求它保持不变。

用 deepseek-v4-pro 实测（`auto` 模式）：明确 40 分钟的回归设了 4 分钟，估计约 50 分钟、时长不确定的回归设了 5 分钟，75 秒的仿真没有设（模型读了脚本，看出很快就结束）。

规则：

- 间隔至少 30 秒（`PI_BG_PROCESS_CHECK_MIN` 可改）：每次检查都是模型的一轮对话，会消耗 token。
- 只在 agent 空闲时发送。模型正在工作时推迟到它空闲后再发，错过的不会堆积成多条；模型正在 `wait` 这个进程时不发，`wait` 结束后重新计时。
- 模型通过 `output`、`wait`、`start` 看过输出后，从那时起重新计时，下一次只带之后的新输出。
- 进程结束就停止检查（退出照常通知）。只在交互和 RPC 会话里有效，一次性会话（`pi -p`、子代理）里不检查。
- 检查消息尽量短：新输出不超过 3 行时原样给出；超过 3 行但没有错误、警告行时，只给“N 行新输出，没有错误或警告”、最新的 2 条汇总行（例如 `30 passed`）和最后 3 行；有错误或警告时才给完整摘要。检查消息会留在对话历史里，长时间运行时这样能省下大部分上下文。
- 连续 3 次检查都没有新输出（没换行的进度行变了也算有进展），间隔翻倍，最长 30 分钟（原间隔本来就更长的不再翻倍）；一有新输出就恢复原间隔。检查消息里写明下一次什么时候来，界面上显示 `next in 8m`。
- 界面上折叠显示为一行，例如 `◷ p1 sim check: +32 lines 1 warn · running 31s`；展开后显示新输出，不显示给模型的指示。`process list` 和其他结果的状态行里会标出 `checked every 10m`。

### 刹车：扩展自己开始的轮次

退出、watch 匹配和定时检查都会在你没说话时开始模型的一轮。为了不在无人值守时一直跑下去，出现下面两种情况时，定时检查和 repeat watch 的叫醒会暂停，直到你下一次发消息：

- 你按 Esc 中断了一个由 bg-process 开始的轮次；
- 从你上一条消息算起，bg-process 已经开始了 30 轮（`PI_BG_PROCESS_MAX_AUTO_TURNS` 可改，`0` 表示不限）。

暂停时会弹出提示，底部状态栏显示 `checks paused`。进程退出和一次性的 watch 照常叫醒模型（它们本身次数有限）。你发消息后自动恢复，每个检查从那时起重新计时，下一次检查带上暂停期间的全部新输出。不想要检查就告诉模型，或者设 `PI_BG_PROCESS_CHECK_EVERY=off`。

### `wait` 什么时候提前结束

`wait` 期间 agent 处于工作状态，以下情况会让它立即返回，进程本身不受影响：

- 你在这期间发了消息（直接回车的插话；alt+enter 排队的消息不算）。结果写明“用户发来了消息，先回应”。
- 其他后台进程有需要叫醒 agent 的消息（退出、watch 匹配）。结果写明“另一个进程需要处理”，紧接着就是那条消息；还需要等的话 agent 会再次 `wait`。
- 按 Esc 中断这一轮，`wait` 同样结束。

### 给模型的输出：关键行摘要

模型看到的进程输出（退出消息、`wait`、`output`、`start` 时就结束的命令、bash 转后台的结果）按这个规则给出：

- 短输出原样给出：退出消息不超过 15 行，`wait` 20 行，`start` 30 行，`output` 和 bash 转后台 40 行（同时总长不超过预算的 1.5 倍）。
- 长输出给摘要，总长有上限（退出消息 2000 字符，`start`、`wait` 2500，bash 转后台 3000，`output` 5000）：
  ```
  [digest of 5590 lines: 58 error lines, 1 warning line; L<n> = line n of the log]
  errors (2 kinds):
  L502 src/main.c:12:5: error: 'x' undeclared
  L3503 UVM_ERROR @ 0ns: [SB] mismatch exp=0 got=1  [×57, last L3559]
  warnings (1 kind):
  L101 src/a.c:3:1: warning: unused variable 'y'
  summary lines:
  L5560 UVM_ERROR :   58
  last 10 lines (L5581-5590):
  …
  ```
- 每一行到达时就分好类，覆盖整个运行过程，不只是内存里的最后 5000 行：
  - 错误：`error`、`fatal`、`panic`、`Traceback`、`XxxError`/`Exception`、段错误、`undefined reference`、`npm ERR!`，以及 EDA 工具的 `UVM_ERROR`/`UVM_FATAL`、VCS `Error-[`、Xcelium `*E,`/`*F,`、Verilator `%Error`。也算错误、但排在警告判断之后的弱词：`failed`、`mismatch`、`cannot`、`could not`、`not found`、`timed out`、`Offending`、`killed` 等。
  - 警告：`warning`、`*W,`、`UVM_WARNING`、`deprecated`。
  - 汇总：计数和结果行，例如 `3 failed, 10 passed`、`Errors: 0`、`UVM_ERROR :    0`、`BUILD SUCCESS`、`--- UVM Report Summary ---`、`$finish`、`Done in 1.2s`、开发服务器的 `Local: http://…`。汇总行先判断，所以 `1 error generated.` 算汇总，不算错误。
- 只差数字、十六进制值的行算同一类，合并成一条，标出次数和最后一次的行号。错误保留最早的 8 类和最后 4 类（最早的通常是原因），警告保留最早的 4 类，汇总保留最新的 5 条；预算不够时依次去掉警告、其余汇总、中间的错误，省略的数量会写明。最后几行的内容已经在 tail 里的，不再重复列出。
- `L<n>` 就是日志文件的第 n 行，模型可以用 `read` 加 offset 去看上下文，或者用 `output` 的 `grep` 筛选。
- 显式要求的原始视图（`output` 带 `tail`/`grep`/`stream`、`wait` 带 `tail`、`write` 之后的新输出）也有上限：约 16000 字符，超出时去掉较早的行并注明。

### 输出和日志

- 每个进程在内存里保留最近 5000 行；去掉 ANSI 颜色，`\r` 进度条只保留最后的状态；单行超过 4000 字符会截断。给模型看的原始行每行最多 500 字符，摘要里每行最多 300 字符。
- 进程运行期间，完整输出写在 `$TMPDIR/pi-bg-process-XXXXXX/<id>.log`：每个会话一个目录，用 mkdtemp 建，权限 0700，日志文件 0600，同机其他用户读不到。stdout 和 stderr 按到达顺序混在一起，单个文件上限 50 MB。agent 可以直接用 `read` 看。`output` 和 `wait` 的结果里，stderr 行以 `[err] ` 开头。
- 进程结束时（包括会话结束时被结束的进程），它的日志移到 `<启动 pi 的目录>/.pi/log/pi-bg-process-XXXXXX/<id>.log`（目录名和临时目录相同），会话结束后保留，`clear` 也不删，扩展不自动清理，不要的时候自己删。原来的临时路径留一个指向新位置的链接，会话里之前拿到的路径照样能读；退出消息、`wait` 的结果和 `process list` 里给的已经是新路径。
- 为什么运行时不直接写在 `.pi/log`：`grep -rn foo .`、回归脚本里的 `grep UVM_ERROR $(find . -name '*.log')` 这类在项目里递归读文件的命令，会读到自己正在写的日志，读到的匹配又写回日志，一直循环到 50 MB 上限。已结束进程的日志不再增长，留在项目里只是会被搜到；工具说明里提醒了模型递归搜索时排除 `.pi`（`grep -r --exclude-dir=.pi`，`rg` 和 `git grep` 本来就跳过）。
- 第一次往 `.pi/log` 里放日志时，扩展会在里面写一个内容为 `*` 的 `.gitignore`，日志不会被 git 提交。只跑过前台 bash 命令的会话不会建 `.pi/log`。60 秒内结束的前台 bash 命令也先写日志（转后台时日志从命令开始记起），结束后删掉，它的输出已经在 bash 结果里。
- 以下情况日志留在临时目录，不移进项目：启动目录已经不存在（不会重新建出来）、`.pi` 不是目录、`.pi/log` 不属于你或者别人也能写（共享的组可写目录里，别人可能把会话目录换成链接）。会话中途 `.pi/log` 被删（例如 `git clean -fdX`）时，下一个结束的进程会把它重新建好。

### 进程的生命周期

- 命令用 `bash -c` 执行（没有 bash 时用 `/bin/sh`，`PI_BG_PROCESS_SHELL` 可以指定），继承 pi 的环境变量，每个进程自成一个进程组，`kill` 能结束它派生出的所有子进程。
- 命令本身结束了、但它启动的子进程（例如 `server & echo ok`）还留在进程组里时，状态会写成“exited 0, but processes it started still run in its group”。这些子进程仍归扩展管：`kill` 结束它们，`clear` 不会清掉这条记录，会话结束时一起清理。
- 进程属于当前会话：退出 pi、`/new`、`/resume`、`/fork`、`/reload` 时，扩展对每个还有成员的进程组发 SIGTERM，1.5 秒后对剩下的发 SIGKILL，再把这些进程的日志移进 `.pi/log`。pi 异常退出时，`exit` 钩子也会 SIGKILL 剩下的进程组并移走日志。
- 状态：`running`、`exited`（退出码 0）、`failed`（非 0、启动失败，或因 SIGSEGV、SIGABRT、SIGKILL（例如 OOM）等信号崩溃）、`killed`（被 `kill` 结束，被外部的 SIGTERM、SIGINT、SIGHUP 结束，或在 zellij 里被你按了 Ctrl-C、关掉了 pane）。
- 以上是管道里的进程（bash 工具、RPC 和一次性会话里的 `process start`）。zellij shell 里的进程不在此列：pi 结束时不杀它们，见下文。

## bash 超时自动转后台

扩展替换了 pi 的 `bash` 工具：参数、输出截断、界面显示、`shellPath` 和 `shellCommandPrefix` 设置、`PI_SESSION_*` 环境变量都和原来的一样，只是命令改由扩展的进程管理器来跑。

- 60 秒内结束的命令和原来完全一样：返回输出和退出码，不留任何记录。
- 超过 60 秒还在跑的命令不会被杀掉：这次 bash 调用立即返回，结果里是到目前为止的输出（最后 40 行）、进程 id（`p1`…）和日志路径，命令继续在后台跑。之后和 `process start` 启动的进程一样：结束时 agent 收到 `bg-process` 消息（空闲时会开始新一轮），可以用 `process` 工具查看输出、`wait`、`kill`、加 watch；交互模式下还会在 zellij 里开一个只读 pane 显示它的日志。日志从命令开始时记起，包括转后台之前的输出。
- 调用带了 `timeout`：不超过 60 秒的照原样处理（到时杀掉，报超时错误）；超过 60 秒的先转后台，到了 `timeout` 仍然杀掉，退出消息里注明“bash timeout 到了”。
- 中断（Esc）会杀掉还在前台跑的命令；已经转到后台的不受影响。
- 命令本身结束了、但留下了还在跑的子进程（`PI_BG_PROCESS_ALLOW_SHELL_BG=1` 放行了 `&`，或者用 `$!` 自己管理的情况）：结果里注明这些子进程已作为 `pN` 记录，会话结束时一起清理，不会变成孤儿进程。
- 和原 bash 工具一样，命令的 stdin 是 `/dev/null`，不能用 `process write` 往里写；需要交互的程序请直接用 `process start`。
- 只在“之后的通知还能送到模型”的情况下才会转后台，以下情况命令照原样跑到结束：
  - 一次性会话：`pi -p`、`--mode json`（subagents、pi-subagents 等启动子代理就是这种方式）。这种会话在这一轮结束时就退出了，转到后台的命令会被一起杀掉，结果也就丢了。
  - `process` 工具没有启用，例如 `--tools read,bash`，或者子代理定义里的 `tools:` 没有列出它。模型没法等待或结束转到后台的进程。
  - 其他工具通过程序调用 bash，例如 codemode 脚本里的 `tools.bash(...)`。调用方要的是跑完之后的结果。

  一次性会话里用 `process start` 启动进程时，结果里也会提醒模型：这一轮结束时进程会被停掉，收不到之后的通知，结束前要先 `wait`。

阈值用环境变量 `PI_BG_PROCESS_AUTO_BG` 设置（秒，可以是小数）：

```sh
PI_BG_PROCESS_AUTO_BG=120 pi   # 两分钟后才转后台
PI_BG_PROCESS_AUTO_BG=0 pi     # 关闭：保留 pi 原来的 bash 工具
```

如果还装了别的同样替换 `bash` 工具的扩展（例如沙箱、远程执行类），两者会冲突：pi 只用先注册的那个，而且不给任何提示。如果这个扩展先加载，bash 会在本机、沙箱外执行，而 read/edit/write 仍然走那个扩展。这种情况下请把这个功能关掉（设为 0）。

## 拦截 bash 里的后台写法

agent 用 bash 工具执行 `npm run dev &`、`nohup …`、`setsid …`、`… & disown` 时，扩展会拦下这次调用，并告诉 agent 改用 `process start`：bash 工具要等所有输出管道关闭才返回，后台进程会把它卡住，或者变成没人管的孤儿进程。

判断只看 shell 语法上的后台 `&`，不会误拦 `&&`、`2>&1`、`&>`、`>&2`、`|&`、引号里的 `&`（包括 `"$(curl "…?a=1&b=2")"` 这种嵌套引号）、`${t//&/and}`、`$(( a & b ))`、`(( n & 1 ))`、注释，以及任意分隔符的 heredoc 正文（`<<EOF`、`<<'END-OF-FILE'`、`<<\EOF`、`<<-EOF`）。命令里同时有 `wait`（例如 `a & b & wait`），或者用 `$!` 记下了后台进程的 pid 自己管理（例如 `srv & PID=$!; …; kill $PID`），也放行。设置 `PI_BG_PROCESS_ALLOW_SHELL_BG=1` 可以关闭拦截。

## zellij：在 pane 里看和操作

交互模式下（`PI_BG_PROCESS_ZELLIJ` 默认 `auto`），`process start` 不再用管道跑命令。命令敲进这个 pi 会话**专属的 zellij session** 里的常驻 shell。

### session 和 shell

- **session 名**：形如 `pi-<目录名>-<会话 id 的哈希前 8 位>`。第一次需要 shell 时，扩展在后台建好这个 session，并弹一条提示，写出 session 名和 attach 命令。pi 本身是否跑在 zellij 里都可以。
- **shell**：默认是你的登录 shell（`$SHELL`，可用 `PI_BG_PROCESS_SHELL` 指定）。外面套了一层 `script`。启动脚本、原始输出和运行中的日志放在 `$XDG_STATE_HOME/pi-bg-process/<session>/`（默认 `~/.local/state/…`）：放在持久存储里，是因为重启后 zellij 复活 shell 时还要用启动脚本，也免得日志占满放在内存里的 tmpfs。目录必须是你自己的、权限 0700，否则拒绝使用。shell 空闲时，原始输出超过 64 MiB 就会截短。
- **初始化**：每个新 shell 先 source 一遍 `PI_BG_PROCESS_SHELL_INIT` 指定的文件，适合放仿真环境的 setup。
- **怎么切出每条命令**：扩展按 shell 自己报的 OSC 133 标记（命令开始，带命令文本；命令结束，带退出码）切出输出和退出码，交给上面那套通知、摘要、定时检查和 `wait`。fish 4 自己就发这些标记；bash 和 zsh 由扩展注入一段集成脚本（bash 要 4.4 以上才有 `PS0`，更旧的用 DEBUG trap）。

### 挑哪个 shell

- **自动挑**：挑停在本机提示符、没人在里面打字、也没有 client 聚焦着的 shell。都不空闲时新开一个，最多 8 个。用 `shell` 参数可以指定某个 shell。
- **语法**：命令按那个 shell 的语法写。fish 没有 `do/done`、`then/fi`、`$?`；要用 bash 语法就包成 `bash -c '…'`。本机 fish 会先用 `fish -n` 预检，不合法就不输入，错误返回给模型。
- **abbr 防护**：输入时用 paste，并在末尾补一个空格，所以 fish 的 abbr（例如 `r` 展开成 `sudo systemctl reboot`）不会被展开。
- **远程**：命令里 ssh 到别的机器（例如 `ssh THU`）后，远端 fish 的标记会穿过 ssh 传回来，那个 shell 就成了远端 shell。之后要用 `shell` 参数指名才会用它，自动挑选时不会挑。`kill` 远端命令时只发 Ctrl-C，不会对本机的 ssh 发信号。
- **目录**：没给 `cwd` 时，命令在 shell 当前所在的目录跑（前面的 `cd` 会留下来），结果里会写明是哪个目录。
- **不要 `exit`**：命令里不要在顶层写 `exit`，那会关掉共用的 shell。要表示失败用 `false`，或者 `bash -c '…; exit N'`。

### 你在 zellij 里做什么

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
- **pane 名字**：pane 名字显示状态：在跑时是 `<名字> ▶`，成功后是 `<名字> ✓ 3m12s`，失败是 `<名字> ✗ exit 1`。扩展同时写 OSC 7501 状态：在跑、完成、出错（消息里带第一类错误行）、等密码（`blocked:auth`），所以收件箱里能看出来。模型看过结果后，pane 被标为已读，名字恢复成 `s1` 这样的 shell 名。
- **你自己敲的命令**：超过 2 秒的命令登记为进程，标为用户启动。它结束时按 `PI_BG_PROCESS_USER_COMMANDS`（默认 `context`）附在下一轮对话里，不单独叫醒模型。2 秒内结束的不登记。
- **停止和关 pane**：你按 Ctrl-C 停掉模型的命令，或者关掉它的 pane，都算"被用户停止"，模型没有要求就不会重跑。
- **bash 转后台的命令**：超过 60 秒、转到后台的 bash 命令仍在管道里跑，同时在 session 里开一个只读 pane，跟着显示它的日志。

### pi 结束之后

- **保留还是删除**：退出 pi、`/new`、`/resume` 到别处、`/fork` 时，只要还有命令在跑（停在远端提示符的 ssh 也算），或者有人 attach 着，session 就保留，命令继续跑；否则删除 session。
- **接回**：同一个会话再打开 pi（`/resume`、`pi --continue`）时，扩展接回这个 session，补读离开期间的输出，并汇报这期间结束的、由模型启动的命令。离开期间你敲的命令不汇报，因为扩展不知道它们跑了多久。进程编号接着上次的往下排，不会覆盖旧日志。
- **崩溃之后**：每次有命令开始或结束都会保存一次状态，所以 pi 异常退出后，同一个会话的下一个 pi 也能接回。
- **reboot 之后**：zellij 复活这个 session 时，shell 回到原来的目录并重新初始化。之前在跑的命令按"结果未知"结束。
- **孤儿清理**：每次启动时，扩展会删掉同时满足以下条件的旧 session：没有 pi 持有，所有 shell 都停在本机提示符，没人 attach，也没有还没汇报给它的 pi 的命令。最后一条有 7 天期限：7 天内等那个 pi 回来汇报，过期后照常清理。

### 版本和模式

- **zellij 版本**：核心功能（常驻 shell、切分输出、退出码）在 zellij 0.45 上就能用。收件箱、OSC 7501 状态和"标记为已读"要 0.46，在 0.45 上会被安静地忽略。
- **哪些模式用 zellij**：RPC 模式和一次性会话（`pi -p`、子代理）不用 zellij，行为和以前一样。`PI_BG_PROCESS_ZELLIJ=on` 让 RPC 模式也用 zellij，`off` 一律用管道。

## 限制

- 管道模式（bash 工具、RPC 和一次性会话）没有伪终端：依赖 TTY 的全屏程序（vim、top 等）不适合在那里跑，用 zellij shell（交互模式下的 `process start`），再配合 `screen` 和 `keys`。
- zellij shell 里，全屏程序运行期间的输出不进日志和摘要，要用 `screen` 看。
- watch 和 `until` 只匹配完整的行；没有换行的提示符（例如 `>>> `）在 `output` 和 `write` 的结果里能看到，但触发不了 watch。
- 不支持 Windows（bash 自动转后台在 Windows 上会退回 pi 原来的 bash 执行方式）。

## 测试

```sh
node --test test/manager.test.ts   # 进程管理核心：输出解析、watch、wait、kill 进程组、遗留子进程、信号分类、shell 后台检测、重定向检测、日志（运行时在临时目录、结束后移进 .pi/log、递归 grep 不读到自己的日志、异常退出、退回临时目录、不安全的 .pi/log）等（不需要 pi）
node --test test/shell.test.ts     # shell 输出解析：OSC 133/7 标记、任意切分、ssh 嵌套与断线、全屏程序、用户输入检测、快照恢复（不需要 pi）
node --test test/zellij.test.ts    # session 命名、client 解析、OSC 7501、bash 集成脚本（真实 bash）
node --test test/panes.test.ts     # shell 池对真实 zellij 和 fish：命令与退出码、并发开新 shell、fish 语法预检、初始化文件与 abbr、用户命令、用户在打字、Ctrl-C、关 pane、kill、嵌套 shell、exit 关掉 shell、保留与接回、孤儿清理
node --test test/digest.test.ts    # 摘要：关键行分类、同类合并、预算、行号与日志一致（不需要 pi）
node --test test/integration.mjs   # 真实 pi（RPC 模式）+ 本地模拟模型：通知唤醒 agent、kill 不重复通知、用户停止、bash 拦截、bash 自动转后台（超时、中断、遗留子进程、设置和会话环境变量）、wait 提前结束和分段、压缩后的提醒、start 的 timeout、重定向提示、长输出摘要、定时检查（checkEvery、环境变量设的间隔、精简消息、退避、Esc 和轮次上限的暂停）、会话结束时结束进程并保留日志
node --test test/zellij.integration.mjs   # 真实 pi + zellij：命令在 shell 里跑并通知、用户命令附在下一轮、用户命令的 kill 要 userAsked、pi 退出后保留 session 并在下一次接回、bash 转后台的只读 pane、交互模式（script(1) 开的伪终端）
```

集成测试需要 PATH 里有 `pi`，zellij 那组还要 `zellij` 和 `fish`，不联网。zellij 测试用独立的 `ZELLIJ_SOCKET_DIR` 和 `XDG_STATE_HOME`，碰不到你正在用的 session。
