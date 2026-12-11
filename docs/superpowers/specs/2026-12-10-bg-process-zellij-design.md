> 2026-12-11：这里设计的 zellij 部分没有留在 bg-process（那两个提交已 revert），而是拆成了独立扩展 `zellij-shell/`，见 `specs/2026-12-11-zellij-shell-split-design.md`。下文的 `process`、`PI_BG_PROCESS_*` 在新扩展里对应 `shell`、`PI_ZELLIJ_SHELL_*`。

# bg-process：后台进程改在 zellij 里跑、用 zellij 取代面板（设计）

日期：2026-12-10 · 范围：`bg-process`（`extensions/bg-process/*`、`test/*`、`README.md`），仓库根 `README.md` 里 bg-process 那一行

> 第 10 节"审阅后补充的决定"是在实现者审阅之后补的，和前文有出入时以第 10 节为准。

## 为什么做

pi 跑仿真时，用户想在一个真正的终端里直接看实时输出，并且随时能上手操作：按 Ctrl-C、改个参数重跑、查个文件。终端环境（`cd`、`module load`、`source setup` 之后的变量）要一直保留，用户和 agent 共用。

bg-process 现在是在 pi 的 TUI 里自己画面板、监视区和按钮行，进程跑在管道里，没有伪终端。这次改成：后台进程放到 zellij 的 pane 里跑，人这一侧的界面全部交给 zellij；模型那一侧的能力保持不变，包括退出和 watch 通知、关键行摘要、定时检查、`wait`、刹车。

zellij 0.46 新增了跨 session 的提醒收件箱（`Ctrl o` 再按 `i`，可以看 pane 的实时画面，也能点进去打字）、程序状态协议 OSC 7501，并且会把 shell 的 OSC 133 标记显示成命令完成或失败。所以用户不用离开 pi 所在的 session，就能看到并操作仿真。

使用者：在 zellij 里用 pi 跑仿真、回归、长构建的人（本机和服务器都是这样），以及 pi 里的模型（通过 `process` 工具）。

## 目标

1. **专属 zellij session。** 一个 pi 会话对应一个 zellij session，名字形如 `pi-<项目目录名>-<会话 id 前 6 位>`。
   - 第一次需要 pane 时，由扩展在后台创建（`zellij attach -b`），shell 用用户的登录 shell。
   - 不管 pi 本身是否跑在 zellij 里，也不管当时有没有别的 zellij session，都这样做。
   - 创建后用 `ui.notify` 告诉用户 session 名，以及怎么看（收件箱 `Ctrl o i`，或 `zellij attach <名字>`）。
2. **常驻 shell。** session 里的 pane 都是常驻 shell，可以多开。
   - `process start` 把命令敲进一个空闲的 shell 里执行，前面命令留下的环境对后面的命令都有效。没有空闲的 shell 就新开一个。
   - shell 外面套一层 `script`，把原始输出写进日志。扩展读这个日志，按 OSC 133 标记把每条命令的输出和退出码切出来，再交给现有的按行通路。
3. **看：不切 session 也能看。**
   - 用户主要通过 zellij 的收件箱和跨 session 跳转（`Ctrl o n` 跳过去，`Ctrl o Tab` 跳回来）来看、来操作。
   - 扩展维护每个 shell pane 的名字，让状态一眼可见。例如在跑时名字是 `sim_basic ▶`，成功后变成 `sim_basic ✓ 3m12s`，失败后变成 `sim_basic ✗ exit 1`。zellij 自己也会在 pane 标题上标出失败（✗）和完成（✓）。（实现时确认：`set-pane-border-style` 只能改线型、不能改颜色，所以不改边框和颜色。）
4. **提醒：状态进 zellij 的提醒系统。**
   - shell 的 OSC 133 标记会自动让命令进收件箱，显示为完成或失败。这一部分由 zellij 完成，扩展什么都不用做。
   - 扩展往仿真 pane 的 tty 写 OSC 7501：在跑时报 working，能估出进度时带进度；运行中出现错误行时，消息里写摘要（如 `UVM_ERROR ×3`）；命令结束后给出结束状态和摘要。
   - pi 已经在对话里汇报过的结果，扩展用 `mark-pane-seen` 把对应 pane 标记为已读，免得收件箱越积越多。
   - pi 自己的 pane 不用管：pi 1.9 已经原生上报自己的 OSC 7501 状态（working、blocked、done、error、idle）。
5. **交接：共用 shell 时谁做什么。**
   - **用户自己敲的命令**也会被识别：开始、结束、退出码和摘要都能拿到。它按 `context` 方式附在 pi 的下一轮里，不单独开始一轮，例如"你在 sim1 里跑了 `make sim SEED=5`，exit 1，UVM_ERROR ×2"。
   - 这类命令也登记为进程（标明是用户启动的），模型可以用 `process output` 查看。
   - **不抢用户在用的 shell。** 用户聚焦在某个 shell，或者在里面有没提交的输入时，agent 不往那里写，改开一个新 shell。
   - **用户关掉 pane** 就当作用户停止了里面的进程，按现有"被用户停止"的规则处理：`context` 通知，并且没有要求就不要重启。
   - **遇到密码提示**时，把 pane 标成 OSC 7501 的 `blocked:auth`，让用户自己去输。
6. **远程。**
   - 推荐的拓扑是：pi 跑在本机，常驻 shell 里 ssh 到 THU。远端 fish 的 OSC 133 标记能穿过 ssh 写进本机日志（已实测），本机 zellij 的收件箱和提醒全部可用。
   - pi 也可以直接跑在服务器上。这时专属 session 在服务器上，用户 ssh 过去 attach。
7. **持久与恢复。**
   - pi 会话结束时（退出、`/new`、`/resume` 到别的会话、`/fork`），如果还有命令在跑，就保留这个 zellij session，命令继续跑，用户可以继续操作；没有命令在跑就删除这个 session。
   - pi 再回到这个会话时（`/resume`，或者带着这个会话文件启动），自动接回同一个 zellij session：补读离开期间的日志，用一条消息汇报这段时间里结束了的命令。
   - 每个 shell pane 都设置复活命令（`set-resurrect-command`）。机器重启后 zellij 复活这个 session 时，shell 回到原来的目录，并重新执行初始化。
8. **删掉 pi 里的界面。** 删除面板、监视区、输入框下面的按钮行（`[后台进程]`、`[转到后台]`）、`ui.ts`、`hscroll.ts` 及其测试。状态栏里那一行 `⚙ N running` 保留，并附上 zellij session 名。

## 不做（以及做了就算失败的事）

- **"回车即批准"这一版不做**：扩展只敲命令、不按回车，等用户回车执行。
- **`zellij prompt` 弹窗提问不做**：pi 已有自己的对话框，而且对话框会上报 blocked 状态。
- **网页客户端（`zellij web`）不做**：不改它，也不负责它的配置。
- **不保留没有 zellij 时的退路**：用户保证本机和服务器上都有 zellij。
- **不在 pi 里镜像 pane 画面**：不做浮动小窗口，也不用 `subscribe` 镜像，看画面一律交给 zellij。
- **bash 工具的前台命令不进 pane**：`ls`、`grep` 这类短命令照旧在管道里跑，不刷用户的屏。
- **失败的标准**：以下情况即使功能跑通，也算这次设计失败：
  - agent 往用户正在输入的 shell 里写了东西；
  - 用户在 shell 里的操作被扩展打断或清掉（例如发 Ctrl-U、Ctrl-C 去"清理"用户的输入行）；
  - 切换了用户的焦点或视图；
  - 有命令在跑时，关掉 pi 把这些命令也一起杀掉了。

## 约束

- **零依赖。** 还是单扩展、零 npm 依赖，只用 node 内置模块和 pi 自带的包。zellij 通过命令行调用。
- **zellij 版本。** 核心功能（常驻 shell、按 pane id 输入、`list-panes`、OSC 133 切分）在 0.45 上就要能用，THU 目前是 0.45.1。
  - 收件箱和 OSC 7501 只在 0.46 起作用。0.45 会直接忽略这些上报，不需要按版本分支。
  - `mark-pane-seen` 在 0.45 上可能没有，调用失败时静默跳过。
- **shell 标记。** fish 4 原生就发 OSC 133（A、B、`C;cmdline_url=…`、`D;<status>`，已实测）。bash 和 zsh 不发，需要扩展在启动 shell 时注入一段集成脚本（见设计第 3 节）。
- **`script` 命令。** 来自 util-linux：本机有，THU 上是 2.23.2，支持 `-q -f -c -e`。
- **测试隔离。** 集成测试不能碰用户正在用的 zellij：用独立的 `ZELLIJ_SOCKET_DIR`，每条命令都带 `-s <session>`。实测发现，在这种目录下靠 `ZELLIJ_SESSION_NAME` 定位 session 不生效。
- **pi 接口（1.9）。**
  - 会话标识用 `ctx.sessionManager.getSessionId()` 和 `getSessionFile()`。
  - `session_start` 的 reason 有 `startup`、`reload`、`new`、`resume`、`fork`。
  - `session_shutdown` 的 reason 有 `quit`、`reload`、`new`、`resume`、`fork`。
  - 跨重启的状态用 `pi.appendEntry` 存在会话文件里。

## 做法

考虑过的三种做法（已选甲）：

- **甲：在 bg-process 里原地改造，抽出两种后端（已选）。** 进程对象分成管道后端（bash 工具的前台命令和超时转后台的命令）和 pane 后端（`process` 工具）。两种后端的输出汇入同一条按行通路，通知、摘要、定时检查、`wait`、日志保留、压缩后提醒、刹车全部复用，模型用的工具基本不变。代价是 `manager.ts` 要抽出后端接口，测试要适配。
- **乙：另写一个扩展，bg-process 不动。** 互不影响，但两个扩展都管后台命令、都发通知，职责重叠，模型还要在两个工具之间选；通知逻辑也要重写。不选。
- **丙：扩展直接调用 zt 这类脚本。** 最快，但 zt 靠前后两次抓屏对比来切输出，在 scrollback 写满、程序清屏时会出错；它也没有连续的日志，撑不起按行的摘要、watch 和定时检查。不选。

输出怎么拿（已选读 `script` 的原始日志）：

- **读日志（已选）。** shell 外面套一层 `script -qf`，原始字节写进日志，扩展跟着读。OSC 133 标记就在字节流里，命令的边界和退出码都准确。它不依赖 zellij 的 `command_state`，所以 0.45 也能用。pi 不在的时候，日志照样在写，回来后可以补读。
- **zellij 的 `command_state` 加抓屏。** 只有 0.46 才有，切出来的输出不准，pi 不在期间的输出也拿不回来。不选。

## 设计

### 1. 后端接口

把 `Proc` 里和 node 子进程绑定的部分抽成后端，后端负责启动、发信号、写 stdin、判断是否还活着。两种后端：

- **`PipeBackend`**：就是现在的实现。只给 bash 工具用，包括前台命令、超时转后台的命令，以及 `PI_BG_PROCESS_ALLOW_SHELL_BG` 放行后遗留的子进程。
- **`PaneBackend`**：一条命令对应常驻 shell 里的一次执行。
  - 输入：用 `zellij action paste -p <pane>` 加 `send-keys Enter`。fish 停在提示符时，要在命令末尾补一个空格再回车，否则 fish 会展开 abbr。已实测：用户配置里有 `r` 会展开成 `sudo systemctl reboot`，补空格后不展开。
  - 输出：来自所在 shell 日志里，这条命令 `C` 标记和 `D` 标记之间的字节，经现有的 `cleanLine` 处理后逐行 `appendLine`。
  - 退出码：取 `D;<status>`。
  - `kill`：先往 pane 发 `Ctrl c`；3 秒后命令还没结束，就对 shell 所在 pty 的前台进程组发 SIGTERM，再发 SIGKILL。前台进程组从 `/proc/<shell pid>/stat` 的 tpgid 字段取，shell 的 pid 由启动包装脚本记下。`kill` 不关 pane，也不杀 shell。
  - `write`：往 pane 输入（REPL 等交互程序）；`end: true` 发 `Ctrl d`。

每条命令的日志仍然是 `<id>.log`，只包含这条命令清理过的输出行。这样摘要里的 `L<n>` 行号和日志文件的行号一致，命令结束后照旧移进 `.pi/log`。每个 shell 的原始日志另外保留，见第 7 节。

### 2. zellij session 与 shell 池

新增 `zellij.ts` 模块，负责 session 的创建、接回、删除，shell 的创建和挑选，pane 的命名、颜色和状态上报，以及事件订阅。

- **创建 session**：执行 `SHELL=<登录 shell> zellij attach -b <名字>`。zellij 默认的第一个 pane 不用，等 shell 池里有了第一个 shell 再把它关掉。
- **新开 shell**：用 `zellij -s <名字> run --no-focus -n <shell 名> -- <包装脚本>` 启动。所有 shell 在同一个 tab 里平铺，靠 zellij 的 swap layout 排列。
  - shell 名形如 `s1`、`s2`；有命令在跑时，名字临时换成"命令名加状态"。
- **包装脚本**由扩展写到私有目录，它依次：
  1. 记下 shell 的 pid 和 pane 的 tty；
  2. 执行用户的初始化脚本（如果设置了，见下面"初始化"）；
  3. `exec script -qf -c "<shell> -l" <原始日志>`。
- **初始化**：环境变量 `PI_BG_PROCESS_SHELL_INIT` 指定一个文件，每个新 shell 先 source 它（fish 用 `source`，bash 用 `.`）。这让并发时新开的 shell 也带着仿真环境。不设就不执行。
- **bash 和 zsh 的标记**：启动这两种 shell 时，扩展注入一小段集成脚本发出 OSC 133，bash 用 `--rcfile`，zsh 用 `ZDOTDIR`。注入的脚本先加载用户自己的 rc，再追加提示符钩子。
- **挑选空闲 shell**。同时满足下面三条才算空闲：
  - 最后一个标记是提示符（`A`/`B`），之后没有 `C`；
  - 提示符之后没有用户输入。判断依据是提示符之后日志里又出现了按键回显；扩展自己输入时产生的回显不算；
  - 没有 client 聚焦在这个 pane 上（来自 `zellij events` 的 `pane_focused`，或 `list-clients`）。

  有空闲的就用编号最小的；都不空闲就新开一个。`process start` 可以用参数 `shell` 指定某个 shell（名字或 id），被指定的 shell 不空闲时报错，不排队。
- **新参数 `cwd` 和 `env`**：
  - 给了 `cwd`，就先在 shell 里 `cd` 过去再执行，而且不切回来。shell 的当前目录本身就是共享环境的一部分。shell 在远端（前台是 ssh）时，不检查本机上有没有这个目录。
  - `env` 用 `K=V 命令` 的形式写在命令前面，fish 3.1 以上和 bash 都支持。
- **关 shell**：会话可以关掉自己不需要的 shell，但至少留一个；用户输入过命令的、正在跑命令的、用户正聚焦的都不关。
- **用户手动关掉 shell**（收到 `pane_closed` 事件）：上面在跑的命令按"被用户停止"处理，这个 shell 从池里移除。

### 3. 命令边界的识别

日志由一个读日志的模块逐字节解析，识别 `ESC ] 133 ; …`，结束符可以是 BEL，也可以是 `ESC \`（fish 用的是后者）。

- **`C` 标记表示命令开始。** 如果它带的 `cmdline_url`（解码后）和扩展刚输入的命令一致，这条命令就归 agent，对应那次 `start` 得到的进程；否则归用户，新建一个"用户启动"的进程。
- **`D;<status>` 表示命令结束**，取出退出码。
- **ssh 进远端以后**，远端 shell 发出的标记同样出现在这个日志里，按同样的规则处理（已实测）。前台是 ssh 时，ssh 本身不算一条命令：它是 `C` 之后的长时间运行，里面又嵌套了远端命令的 `C`/`D`。实现时要识别这种嵌套，下面三种情况都要有测试：
  - 先 `ssh THU`，再在远端执行几条命令；
  - 用户手动登出远端；
  - 网络断开。
- **全屏程序**（vim、less、htop）的输出写进日志也没有意义，摘要会是乱码。识别 alternate screen（`?1049h`/`?1049l`）：进入期间不按行喂给摘要，模型要看的话用新增的 `screen` 动作。

### 4. 状态上报与 pane 外观

- **OSC 7501**：写到包装脚本记下的 pane tty（已实测写 tty 能生效），格式是 `ESC ] 7501 ; state=…:app=pi:progress=…:msg=<base64> ESC \`。
  - 命令开始：`working`，msg 是命令名。
  - 运行中出现错误或警告行：仍是 `working`，msg 改成摘要计数，例如 `UVM_ERROR ×3`。
  - 命令结束：退出码非 0 报 `error`，msg 是摘要的第一类错误；退出码为 0 报 `done`。
  - 等密码：报 `blocked`，kind 是 `auth`。判断依据是最后一行没有换行，并且匹配 `[Pp]assword|密码|passphrase`。
  - shell 回到空闲，并且 pi 已经汇报过：发 `state=clear`。
- **进度**：只在能可靠估出来时才带。比如回归脚本输出 `N/M` 形式的计数行。估不出来就不带，不要编造。
- **名字**：通过 `rename-pane` 设置，具体规则见目标第 3 条。shell 回到空闲、并且结果已被模型看过之后，恢复成 `s1` 这样的名字。
- **已读**：模型通过退出消息、`wait`、`output` 看过一条命令的结果后，对那个 pane 执行 `mark-pane-seen`。

### 5. 通知规则

现有规则不变，下面只列新增和变化的部分：

- **用户启动的命令**：默认按 `context` 通知，即附在下一轮里，不单独开一轮；`none` 时不通知。新增环境变量 `PI_BG_PROCESS_USER_COMMANDS` 设默认值，可选 `context`、`turn`、`none`。
  - 短于 2 秒的用户命令（`ls`、`cd` 之类）只记录、不通知，避免每敲一条命令都打扰模型。
- **工具结果**：`start` 的结果里写明命令在哪个 zellij session、哪个 shell。给模型的说明也要讲清楚：用户可能正看着、也可能在操作这个 shell。
- **接回 session 时的汇报**：pi 不在期间结束的命令（不管是 agent 的还是用户的）汇成一条消息，按 `turn` 方式发出。pi 离开前 agent 启动的命令，在接回后照常有退出通知和定时检查。

### 6. 生命周期

- **`session_shutdown`**：
  - reason 是 `reload`：只停止读日志和事件订阅，不动 zellij session，重新加载后马上接回。
  - 其他 reason：有命令在跑时，保留 zellij session，把状态（session 名、各 shell 的日志路径和读到的字节偏移、进行中的命令和它们的进程 id）用 `appendEntry` 存进会话文件；没有命令在跑时，删除 zellij session（`kill-session` 加 `delete-session`），按现有做法收尾日志。
- **`session_start`**：
  - reason 是 `resume` 或 `startup`：从会话文件里最新的状态记录读出 session 名。session 还活着就接回：从保存的偏移继续读日志，补发离开期间的事件。
  - session 已经死掉、能复活（机器重启过）：用 `zellij attach -b` 复活，各个 shell 按复活命令重新初始化。之前在跑的命令按"随机器重启结束，结果未知"汇报。
  - reason 是 `fork`：fork 出来的会话用新的 zellij session，旧 session 仍归原会话。
- **pi 异常退出**：现有的 `exit` 钩子不再杀 pane 后端的进程，只停止读日志。session 留着，交给下次接回或孤儿清理处理。
- **孤儿清理**：扩展每次启动时，检查自己建过的 `pi-*` session（以私有状态目录里的记录为准）。没有任何 pi 进程持有它，并且所有 shell 都空闲的，就删掉。用户自己建的 session 一概不碰。

### 7. 日志

- **运行中的单条命令日志**：和现在一样，放在会话私有目录（mkdtemp，权限 0700）里的 `<id>.log`，结束后移到 `.pi/log/<目录名>/`。
- **shell 的原始日志**：会话结束后也必须能继续写，所以放在跟 zellij session 绑定的稳定目录里：`$XDG_RUNTIME_DIR/pi-bg-process/<session 名>/`，没有 `XDG_RUNTIME_DIR` 时用系统临时目录，权限 0700。
  - 原始日志带 ANSI 和按键回显，只给扩展解析用，不给模型看。
  - zellij session 删除后，这个目录一起删掉。
  - 单个原始日志上限 200 MB，超过后 `script` 换新文件：包装脚本在 shell 空闲时轮换，扩展跟着切换。轮换的具体办法交给实现者。

### 8. `process` 工具的变化

- `start`：
  - 新增参数 `shell`（指定 shell）。
  - `cwd` 和 `env` 的语义改成第 2 节说的那样。
  - `stdin` 参数去掉：pane 里的程序本来就有终端。
  - 结果里加上 session 名和 shell 名。
- `list`：增加一列"由谁启动"（agent 或 user）和所在 shell；另外列出各个 shell 的状态（空闲、在跑、用户在用）。
- 新增 `screen`：读这个进程所在 pane 当前的画面（`dump-screen`），用于全屏程序，或者需要看提示符的场合。
- 新增 `keys`：往进程所在 pane 发按键（`send-keys`），例如 `Ctrl c`、`Esc`、`q`。
- `write`、`kill`：语义按第 1 节。
- `output`、`wait`、`clear`、`watch`：不变。
- **bash 工具超时转后台的命令**：仍然在管道里跑。转后台时，在 zellij session 里开一个名为 `bash-p3（只读）` 的 pane，执行 `tail -f <日志>`，让用户也能看到；命令结束后，这个 pane 留 10 秒再关。

### 9. 删除的部分

- **删掉的文件和环境变量**：
  - `ui.ts`、`hscroll.ts`、`test/hscroll.test.ts`；
  - `index.ts` 里监视区和按钮行的代码；
  - `PI_BG_PROCESS_MONITOR`、`PI_BG_PROCESS_MONITOR_LINES`、`PI_BG_PROCESS_CHECK_CHOICES` 这几个环境变量（`CHECK_CHOICES` 只是给面板用的）。
- **面板里的"定时检查"选择**：
  - 默认值改由 `PI_BG_PROCESS_CHECK_EVERY` 决定，这个变量保留；
  - 用户想改的话，在对话里告诉模型，模型用 `process watch` 设置；
  - 刹车提示里不再说"在面板里关掉"。
- **`[转到后台]`**：去掉。bash 命令超过 60 秒自动转后台的功能保留。
- **集成测试**：删掉面板和监视区的鼠标点击用例。

### 测试

- **单元测试**（不需要 zellij）：
  - OSC 133 解析：两种结束符、`cmdline_url` 解码、命令被拆在两次读取之间、alternate screen；
  - `C`/`D` 与 agent 输入的配对，以及用户命令的识别；
  - ssh 嵌套；
  - 空闲判定（按键回显、聚焦）；
  - abbr 防护（补空格）；
  - 包装脚本的生成（fish、bash、zsh）；
  - 状态记录的存取。
- **集成测试**（需要 zellij 和 fish，使用独立的 `ZELLIJ_SOCKET_DIR`，每条命令带 `-s`）：
  - `start` 后的退出通知和退出码；
  - 两个并发命令自动开第二个 shell；
  - 用户在 pane 里自己敲的命令以 `context` 方式送达；
  - 用户关掉 pane；
  - `kill`；
  - pi 退出后命令继续跑，`/resume` 接回并补发结束事件；
  - 没有命令在跑时退出 pi，session 被删除；
  - bash 超时转后台后出现只读 pane；
  - OSC 7501 状态和 pane 名字（读 `list-panes -j` 里的 `attention` 和 `title`）。
- **手动验收**：用户在主 session 里用收件箱看仿真，点进去打字，再用 `Ctrl o n` 和 `Ctrl o Tab` 跳转。这一项没法自动化。
- **实机冒烟**：本机 ssh 到 THU 跑一次真实仿真；在 THU 上直接跑 pi（zellij 0.45.1），确认核心功能可用、0.46 的功能被安静地忽略。

### 文档

- **`bg-process/README.md`**：重写"界面"一节，改为说明 zellij session、shell 池、收件箱用法和快捷键、状态和颜色的含义；写清 0.45 与 0.46 的差别；删掉面板和监视区相关的环境变量。
- **仓库根 `README.md`**：bg-process 那一行同步修改。
- **`process` 工具的说明**：写进新参数和新动作，并说明 shell 是和用户共用的。

### 10. 审阅后补充的决定

下面这些问题由实现者审阅时提出。用户要求一路做到底、不再停下来问，所以全部由我按"最不容易伤到用户"的原则决定，都标为**我的决定**。

1. **远程 shell 怎么选、怎么开（我的决定）**
   - 自动挑 shell 时，只挑停在**本机提示符**的 shell（栈为空、提示符主机等于 shell 自己的主机），从不自动挑停在远端提示符的 shell。
   - 要在远端跑命令，模型必须用 `shell` 参数指名。没有现成的远端 shell 时，模型自己用 `process start` 跑 `ssh THU`：一旦出现嵌套提示符，这个"进程"就以"已进入 pillar 上的 shell s2"结束，结果里告诉模型以后用 `shell: "s2"`。
   - `ssh` 本身之后再结束（登出或断线）时，不作为进程事件通知；`list` 里那个 shell 的状态会变回本机。
   - 新开的 shell 一律在本机，扩展不会替模型自动 ssh。
   - **远端命令的 `kill`** 只发 Ctrl-C，3 秒后还在跑就再发一次；仍然不停就报告"远端没有响应 Ctrl-C"，**绝不**对本机的 ssh 发信号，免得断掉用户的远程连接和环境。本机命令照第 1 节升级到 SIGTERM、SIGKILL。
2. **模型写哪种 shell 的语法（我的决定）**
   - 命令原样敲进那个 shell。`start` 和 `list` 的结果写明每个 shell 是什么（例如"s1：本机 fish""s2：pillar 上的 fish"）。
   - 工具说明告诉模型：按那个 shell 的语法写，fish 里需要 bash 语法时包成 `bash -c '…'`。本机 fish 先做 `fish -n` 预检，不通过就不输入，并把错误返回给模型。远端 shell 在 3 秒内没开始执行时，用 Ctrl-C 清掉这条命令：此前已确认那一行只有模型自己输入的内容。
   - **`cwd`**：fish 里拼成 `cd <目录>; and <命令>`，posix 里拼成 `cd <目录> && <命令>`。目录切换会留在 shell 里。
   - **`env`**：只作用于这条命令。fish 里拼成 `begin; set -lx K V; <命令>; end`，posix 里拼成 `(export K=V; <命令>)`。
   - **`PI_BG_PROCESS_SHELL`** 改为指定 shell 池用的 shell，默认是用户的登录 shell（`$SHELL`）。
   - 后台写法（`&`）的拦截和重定向提醒，只在 shell 是 bash 或 zsh 时才作用于 `process start`。
3. **bash 工具转到后台的命令（我的决定）**：维持现状，仍在管道里跑，pi 结束时一起结束（README 写明这一点）。它的只读 pane 不算"有命令在跑"，会话结束时一起关掉。
4. **哪些模式用 pane（我的决定）**
   - 只有交互模式（`ctx.mode === "tui"`）用 pane 后端。RPC 模式和一次性会话（`pi -p`、`--mode json` 子代理）仍然全走管道，行为和现在完全一样，不建 zellij session。
   - 新增环境变量 `PI_BG_PROCESS_ZELLIJ`：`auto`（默认，按上面的规则）、`on`（RPC 模式也用 pane，给集成测试和外部前端用）、`off`（一律用管道）。一次性会话不管怎么设都用管道。
5. **pi 结束时怎样算"有命令在跑"（我的决定）**
   - 只要满足任一条，就保留 session：
     - 任一 shell 的栈不空（有命令在跑，**包括停在远端提示符的 ssh 登录**）；
     - 有 client attach 在这个 session 上（用户正在看）。
   - 只是"准备过环境、停在本机提示符"的 shell 不算。
   - 孤儿清理用同样的标准：只删所有 shell 都停在本机提示符、没有 client、也没有 pi 进程持有的 session。代价是远程用法下 session 基本不会被自动删除，但这样绝不会断掉用户的远程连接。
6. **谁能操作谁的命令（我的决定）**
   - 模型对**自己启动的**命令可以 `write`、`keys`、`kill`，不受用户聚焦的限制。这些都是针对它自己进程的显式操作，而用户只是在看。
   - 对**用户启动的**命令，模型只能看（`output`、`screen`、`list`）。要 `write`、`keys`、`kill`，必须带 `userAsked: true`，工具说明里写明只在用户要求时才这样做。
   - 模型启动的命令，如果在模型没有发 `kill` 的情况下以 130（SIGINT）或 SIGINT 信号结束，就当作**用户按了 Ctrl-C**：按"被用户停止"处理（`context` 通知，结果里写"没有要求就不要重启"）。
7. **用户的短命令（我的决定）**
   - 用户在 shell 里敲的、2 秒内结束的命令**完全不登记**：没有 id，不进 `list`，没有日志文件，不进接回时的汇报。
   - 2 秒及以上的才登记为进程，带"由用户启动"标记，日志照常保留。这样 `ls`、`cd`、`git status` 这类命令不会刷屏。

## 留给实现者决定

- `PaneBackend` 和 `PipeBackend` 的具体接口形状，以及是否把 `Proc` 拆成基类加子类。
- 原始日志读取用 `fs.watch` 还是轮询，轮询的频率多少。
- 包装脚本记录 pid 和 tty 的具体方式，以及 bash/zsh 集成脚本的具体写法（只要求发出 OSC 133 A、B、C 带 `cmdline_url`、D 带退出码）。
- pane 名字的截断长度。
- 原始日志超过上限时怎么轮换。
- 孤儿清理里"没有 pi 进程持有"的判断方式（例如锁文件加 pid 检查）。
- shell 数量要不要设上限，设多少（建议默认 8 个，超过时 `start` 报错并说明原因）。
