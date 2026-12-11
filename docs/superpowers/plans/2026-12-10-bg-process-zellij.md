> 2026-12-11：这里设计的 zellij 部分没有留在 bg-process（那两个提交已 revert），而是拆成了独立扩展 `zellij-shell/`，见 `specs/2026-12-11-zellij-shell-split-design.md`。下文的 `process`、`PI_BG_PROCESS_*` 在新扩展里对应 `shell`、`PI_ZELLIJ_SHELL_*`。

# bg-process 改用 zellij 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交互模式下，`process` 工具的命令改在专属 zellij session 的常驻 shell 里跑。按 OSC 133 切出每条命令的输出和退出码，交给现有的通知、摘要、定时检查和 `wait`。删掉 pi 里的面板、监视区和按钮行。

**Architecture:** `Proc` 增加"外部驱动"模式（不起子进程，由驱动喂输出、报结束、转发信号）。新模块 `shell.ts` 解析 `script` 录下的原始输出，`zellij.ts` 封装 zellij 命令行和 shell 启动脚本，`panes.ts` 管理一个会话的 zellij session、shell 池、命令绑定、状态上报和跨重启接回。`index.ts` 在交互模式下把 `process start` 交给 `panes.ts`，其余逻辑不变。

**Tech Stack:** TypeScript（pi 扩展，node 内置模块，零 npm 依赖）、node:test、zellij 0.46.1（本机）/0.45.1（THU）、fish 4.9、util-linux `script`。

**Spec:** `docs/superpowers/specs/2026-12-10-bg-process-zellij-design.md`（第 10 节优先于前文）

## Global Constraints

- 单扩展、零 npm 依赖，只用 node 内置模块和 pi 自带的包；zellij 一律通过命令行调用。
- zellij 的每条调用都带 `-s <session>`；新开 pane 时用 `--no-focus`，并且从环境里去掉 `ZELLIJ_PANE_ID`。
- 核心功能要在 zellij 0.45 上可用；`mark-pane-seen` 和 OSC 7501 调用失败时静默跳过。
- pane 后端只在 `ctx.mode === "tui"` 时启用，或者 `PI_BG_PROCESS_ZELLIJ=on` 并处于 RPC 模式；一次性会话一律用管道。
- 给 fish 输入时用 paste，并在末尾补一个空格（防止展开 abbr）；本机 fish 先做 `fish --no-config -n -c` 预检。
- 绝不往用户正在输入（`tracker.typing`）、或有 client 聚焦着的 shell 里输入新命令；绝不对本机的 ssh 发信号。
- 测试用独立的 `ZELLIJ_SOCKET_DIR`，测完 kill 并 delete 测试用的 session。

## Review Focus

1. **用户在 agent 的命令里按 Ctrl-C**（退出码 130）：应当报"被用户停止"，用 `context` 通知，不叫醒模型去重跑。→ 测试归 Task 2（manager）和 Task 4（panes）。
2. **pane 被用户关掉、shell 消失**：在跑的命令按"被用户停止"结束，shell 从池里移除，下一次 `start` 新开 shell。→ Task 4。
3. **pi 退出时有命令在跑**：session 必须保留，命令不能被杀；再次以同一会话启动后，接回并补报离开期间结束的命令。→ Task 4（直接调用 PanePool）和 Task 5（真实的 pi）。
4. **命令里有 bash 语法、送进 fish**：必须在输入前被拒绝，错误返回给模型，shell 里不留半截命令。→ Task 4。
5. **用户正在某个 shell 里输入**：agent 新开 shell，而不是往那个 shell 里写。→ Task 4。

---

### Task 1: shell.ts —— 解析原始输出（已完成）

**Files:** Create `bg-process/extensions/bg-process/shell.ts`；Test `bg-process/test/shell.test.ts`

**Interfaces:**
- Produces:
  - `class OscScanner { feed(chunk: Buffer): ScanEvent[] }`；
  - `class ShellTracker(hooks: TrackerHooks, now?)`，成员有 `feed(chunk)`、`own(ms?)`、`close()`、`idle`、`busy`、`typing`、`atPrompt`、`stack: Frame[]`、`host`、`baseHost`、`alt`；
  - `TrackerHooks`：`onStart`、`onOutput`、`onEnd(frame, status|null, err?)`、`onLogin`、`onPrompt(depth, host)`、`onTyping`；
  - `Frame { cmdline?, host?, login, innerHost?, alt, tag? }`；
  - `sameCommand(typed, reported)`、`unquote(text)`。

- [x] 测试（11 个）：标记解析、任意位置切开、ssh 嵌套、断网、全屏程序、用户输入检测、D 等提示符再认领。
- [x] `node --test test/shell.test.ts` → 11 pass

### Task 2: manager.ts —— 外部驱动的进程

**Files:** Modify `bg-process/extensions/bg-process/manager.ts`；Test `bg-process/test/manager.test.ts`

**Interfaces:**
- Produces:
  - `interface ProcDriver { signal(sig: KillSignal): void; write(input: string | undefined, end: boolean): void }`；
  - `ProcessManager.adopt(opts: StartOptions & { id?: string; logPath: string; startedBy?: "agent" | "user" }, driver: ProcDriver): Proc`，不检查 cwd 是否存在。给了 `id` 时用它，并把 `seq` 提到不小于它的编号；日志以追加方式打开；
  - `Proc.feed(chunk: Buffer): void`：pty 输出，全部算 stdout；
  - `Proc.end(code: number | null, opts?: { note?: string; userStop?: boolean }): void`；
  - `Proc.external: boolean`、`Proc.startedBy: "agent" | "user"`、`Proc.shell?: string`（shell 名）、`Proc.host?: string`；
  - `Snapshot` 新增 `startedBy`、`shell?`、`host?`；
  - `ProcessManager.keepFrom(dir: string)`：这个目录下的日志在进程结束时也移进 `.pi/log`。
- 行为：
  - `kill()` 对外部进程走 `driver.signal`，流程不变：先发 `signal`，宽限期后发 SIGKILL；
  - `shutdown()` 和 exit 钩子**不**对外部进程发信号，只调用 `dispose()` 关掉日志，进程保持 running；
  - `end(130)`，或者 `userStop: true` 且 `killedBy` 未设时，`status = "killed"`，`killedBy = "user"`。

- [ ] **Step 1: 写失败的测试**：
  - `adopt + feed + end` 产生按行的输出（`"a\r\nb\r\n"` → `lines` 为 `["a", "b"]`）、退出事件、`status "failed"` 和 `exitCode 2`；
  - `kill` 依次调用 `driver.signal("SIGTERM")`，宽限期后调用 `"SIGKILL"`；
  - `write` 调用 `driver.write`；
  - `shutdown()` 后外部进程仍是 running，`driver.signal` 没被调用；
  - `end(130)` 得到 `killedBy === "user"`；
  - 给了 `id: "p7"` 时，之后 `start` 得到 `p8`；
  - `keepFrom` 目录里的日志在结束后移进 `.pi/log`。
- [ ] **Step 2:** `node --test test/manager.test.ts` → 新测试 FAIL
- [ ] **Step 3: 实现。** 把 `launch` 里依赖 child 的路径（`onExit` 的排空、`probeGroup`、`sendSignal`、`write`、`pid`）在 `external` 时分流到 driver；`keep()` 的目录判断改为"`this.dir` 或 `keepFrom` 集合"。
- [ ] **Step 4:** `node --test test/manager.test.ts` → 全部 PASS（包括原有的 58 个单元测试）

### Task 3: zellij.ts —— 命令行封装与 shell 启动脚本

**Files:** Create `bg-process/extensions/bg-process/zellij.ts`；Test `bg-process/test/zellij.test.ts`

**Interfaces:**
- Produces:
  - `class Zellij(session: string, opts?: { bin?: string; env?: NodeJS.ProcessEnv })`，方法有：
    - `run(args: string[], timeoutMs?) : Promise<{ code: number; out: string; err: string }>`，自动加 `-s`；
    - `createBackground(initial: string[], shellEnv): Promise<void>`；
    - `alive(): Promise<boolean>`（看 `list-sessions -n`）；
    - `kill(): Promise<void>`，执行 `kill-session` 加 `delete-session`；
    - `newPane(name, cmd: string[]): Promise<string>`，返回 `terminal_N`；
    - `paste(pane, text)`、`writeChars(pane, text)`、`keys(pane, ...keys)`、`rename(pane, name)`、`markSeen(pane)`、`close(pane)`、`dump(pane, full?)`；
    - `clients(): Promise<{ client: string; pane: string }[]>`、`panes(): Promise<PaneInfo[]>`；
    - `setResurrect(pane, cmd: string[])`。
  - `sessionName(cwd: string, sessionId: string): string`：形如 `pi-<目录名>-<id 前 6 位>`，只保留 `[A-Za-z0-9_-]`，长度不超过 48。
  - `writeLauncher(dir: string, shellName: string, kind: "fish" | "bash" | "zsh", shellPath: string, initFile?: string): { outer: string; files: string[] }`。
    - 外层脚本先写 `<dir>/<name>.tty` 和 `<dir>/<name>.spid`，再 `exec script -qf -c <inner> <dir>/<name>.raw`；
    - 内层脚本先写 `<dir>/<name>.pid`，再按 shell 种类 `exec` 进去：
      - fish：`fish -l -C 'source <init>'`；
      - bash：`bash --rcfile <dir>/bashrc -i`，bashrc 里先加载 `~/.bashrc`，再加载 init，再挂上 OSC 133 的 A/B/C(cmdline_url)/D 和 OSC 7 钩子（PS0 方式，要求 bash ≥ 4.4）；
      - zsh：用 `ZDOTDIR=<dir>/zdot` 下的 `.zshrc`，同样先加载用户的 rc、再加载 init，钩子挂在 precmd/preexec 上。
  - `shellKind(path: string): "fish" | "bash" | "zsh"`：其他 shell 当作 bash。
  - `osc7501(state, opts?: { kind?; progress?; msg? }): string`、`OSC7501_CLEAR`。
- [ ] **Step 1: 写失败的测试**：
  - `sessionName("/a/My Proj", "0123456789")` 等于 `"pi-My_Proj-012345"`；
  - `parseClients(list-clients 的样例输出)` 解析正确；
  - `osc7501("blocked", { kind: "auth", msg: "密码" })` 是 `ESC]7501;state=blocked:app=pi:kind=auth:msg=<base64>ESC\`；
  - **真实 bash 测试**：用 `script -qfc "<launcher 的 inner>" out` 启动注入过的 bash，输入 `echo hi; false`，再输入 `exit`，然后用 `OscScanner` 扫描 out：要能看到 `start`（cmdline 为 `"echo hi; false"`）和 `end`（status 为 1）。
- [ ] **Step 2:** `node --test test/zellij.test.ts` → FAIL
- [ ] **Step 3: 实现。** 用 `execFile` 加超时（默认 10 秒）；`env` 里去掉 `ZELLIJ_PANE_ID`。
- [ ] **Step 4:** → PASS

### Task 4: panes.ts —— 会话的 shell 池

**Files:** Create `bg-process/extensions/bg-process/panes.ts`；Test `bg-process/test/panes.test.ts`（真实 zellij，独立 socket 目录）

**Interfaces:**
- Consumes：Task 1、2、3。
- Produces:
  - `class PanePool(opts: { manager: ProcessManager; session: string; cwd: string; stateRoot?: string; shell?: string; init?: string; onUserCommand?(proc: Proc): void; onNotice?(text: string): void })`；
  - `start(o: { command; name?; cwd?; env?: Record<string,string>; shell?: string; watches?; notify? }): Promise<Proc>`：
    - 敲进去之前要么完成校验，要么抛出可读的错误；
    - 命令确认已被 shell 接受（看到 C）才返回；
    - 进入嵌套 shell 时，Proc 以 exited 结束，note 是 `opened a shell on <host> in <shell>`。
  - `screen(proc: Proc): Promise<string>`、`keys(proc: Proc, keys: string[]): Promise<void>`；
  - `shells(): { name; pane; kind; host?; state: "idle" | "running" | "typing" | "remote" | "focused" }[]`；
  - `ensureSession(): Promise<boolean>`：返回值表示这次是否新建了 session；
  - `readonlyPane(proc: Proc): Promise<void>`：bash 转后台用，`tail -n +1 -F <log>`，进程结束 10 秒后关；
  - `markSeen(proc: Proc): void`；
  - `state(): PoolState`；
  - `static restore(state: PoolState, opts): Promise<PanePool | undefined>`：session 已不在时返回 undefined；
  - `detach(): Promise<"kept" | "deleted">`：按第 10 节第 5 条判断保留还是删除；
  - `dispose()`：reload 时只停止读日志；
  - `static cleanOrphans(stateRoot: string): Promise<string[]>`。
- `PoolState` 记录：session 名，每个 shell 的 `{ name, pane, kind, dir, raw, offset, tracker 的快照（栈里各帧带 procId）, baseHost }`，每个在跑的 proc 的 `{ id, name, command, startedBy, logPath, lineCount, startedAt, notify, watches, checkEveryMs, checkBy }`，以及 `seq`。
- **状态目录**：`$XDG_RUNTIME_DIR/pi-bg-process/<session>/`（没有时用 tmpdir），权限 0700。`owner.json` 写 `{ pid }`；状态记录同时写成 `state.json`，供孤儿清理使用。
- **读日志**：每 100 ms 轮询一次文件大小；每 1 秒检查一次 `spid` 是否还活着，进程没了就是 shell 消失了，调用 `tracker.close()`。
- **用户命令**：
  - 2 秒内结束的丢弃；超过 2 秒仍在跑的，用 `adopt` 登记（`startedBy "user"`，`notify` 取 `PI_BG_PROCESS_USER_COMMANDS`，默认 `context`），把缓冲的输出补喂进去；
  - 从日志积压里一次性补读出来的、已经结束的用户命令一律不登记（离开期间的时长无从得知）。
- **状态上报**：
  - 开始时：pane 名改成 `<name> ▶`，并写 OSC 7501 `working`；
  - 运行中：错误或警告计数变化时，节流 2 秒更新 msg；
  - 结束时：pane 名改成 `<name> ✓ <时长>` 或 `<name> ✗ exit N`，写 `done` 或 `error`；
  - 等密码时写 `blocked:auth`；
  - `markSeen` 之后执行 `mark-pane-seen`，shell 空闲时把名字恢复成 `sN`，并写 `OSC7501_CLEAR`。
- **kill**：本机命令按 Task 2 的方式升级到 SIGTERM、SIGKILL，对象是 `/proc/<pid>/stat` 第 8 个字段 tpgid，并且只在 tpgid 不等于 shell 进程组时才发；远端命令只发 Ctrl-C（最多两次）。

- [ ] **Step 1: 写失败的测试**（每个测试新建一个 session，结束时 kill 掉）：
  1. `start("echo hi; false")` → exit 事件，`exitCode 1`，`lines` 含 `hi`。
  2. 两个 `sleep 3` 同时 start → 两个 shell（`shells().length === 2`）。
  3. 本机 fish 收到 bash 语法 `for i in 1 2; do echo $i; done` → `start` 抛错，消息含 `fish`，shell 仍然 idle，没有任何输入。
  4. 用户命令：用 `zellij write-chars` 往 s1 敲 `sleep 2.5; echo u-done` 加回车 → `onUserCommand` 收到 `startedBy "user"` 的 proc，结束后它的输出含 `u-done`；只敲 `true` 时没有登记。
  5. 用户在输入：往 s1 敲 `ech`（不回车）→ 下一次 `start` 用的是 s2。
  6. Ctrl-C：start `sleep 30`，用 `zellij send-keys 'Ctrl c'` 模拟用户 → `killedBy "user"`。
  7. 关 pane：start `sleep 30`，执行 `zellij close-pane` → 进程以"被用户停止"结束，`shells()` 里没有这个 shell。
  8. `kill`：start `sleep 30`，执行 `manager.kill` → 3 秒内结束。
  9. 嵌套 shell：start `fish` → proc 以 exited 结束，note 含 `opened a shell`；`start({ command: "echo in", shell: "s1" })` 可用；自动挑选时跳过 s1。
  10. `detach()`：有 `sleep 30` 在跑时得到 `"kept"`，session 还活着；`restore(state)` 之后命令结束会发出 exit 事件，事件里的 id 和原来相同。没有命令在跑时 `detach()` 得到 `"deleted"`，session 不在了。
  11. `cleanOrphans`：owner pid 已不在、所有 shell 都空闲的 session 被删除；有命令在跑的保留。
- [ ] **Step 2:** `node --test test/panes.test.ts` → FAIL
- [ ] **Step 3: 实现 `panes.ts`**
- [ ] **Step 4:** → 11 PASS；`zellij list-sessions` 里没有残留的测试 session

### Task 5: index.ts —— 接线，删掉面板

**Files:**
- Modify：`bg-process/extensions/bg-process/index.ts`、`bg-process/test/integration.mjs`、`bg-process/package.json`（description）。
- Delete：`bg-process/extensions/bg-process/ui.ts`、`hscroll.ts`、`bg-process/test/hscroll.test.ts`。
- Create：`bg-process/test/zellij.integration.mjs`。

**Interfaces:**
- Consumes：Task 2、4。
- 新的工具参数：`shell?: string`、`userAsked?: boolean`；`action` 新增 `"screen"` 和 `"keys"`；`keys` 参数为 `string[]`。
- `keyCounts`、`oneLine` 移进 `index.ts`（或 `digest.ts`），`CheckPolicy` 类型移进 `index.ts`。
- **模式**：`usePanes(ctx)` 在 `PI_BG_PROCESS_ZELLIJ` 为 `off` 时返回 false；为 `on` 时，只要 `keepsRunning(ctx)` 成立就返回 true；默认（auto）只在 `ctx.mode === "tui"` 时返回 true。
- **`start`**：pane 模式下改走 `pool.start`；结果文字里加上 `in zellij session <s>, shell <sN> (<kind> on <host>)`；hint 告诉模型用户可能正看着或在操作这个 shell。
- **`write`、`keys`、`kill`**：作用于 `startedBy "user"` 的进程时，没有 `userAsked: true` 就报错，错误文字写"这是用户自己启动的命令，只有用户要求时才带 userAsked: true"。
- **`list`**：先列 shell 池，再列进程，进程标出由谁启动、在哪个 shell。
- **用户命令**：交给现有的 `onEvent` 通路（notify 取 `PI_BG_PROCESS_USER_COMMANDS`）。
- **生命周期**：
  - `session_start`：reason 不是 `fork` 时，从 `ctx.sessionManager.getEntries()` 里取最新的 `customType === "bg-process-zellij"` 条目，调用 `PanePool.restore`；之后调用 `cleanOrphans`。
  - `session_shutdown`：reason 是 `reload` 时调用 `pool.dispose()`；否则调用 `detach()`，结果为 `"kept"` 时用 `pi.appendEntry("bg-process-zellij", state)` 存下状态。
  - 第一次建 session 时 `ui.notify`；状态栏显示 `⚙ N running · zellij <session>`。
- **bash 转后台**：pane 模式下调用 `pool.readonlyPane(proc)`。
- **删除**：监视区、按钮行、面板及其环境变量；刹车提示里"在面板里关掉"的说法改成"在对话里告诉模型"。
- [ ] **Step 1:** 改 `integration.mjs`：删掉面板、监视区、按钮行相关的用例，把引用面板的检查改成用环境变量 `PI_BG_PROCESS_CHECK_EVERY`。确认其余用例都在 RPC 管道模式下跑。
- [ ] **Step 2:** 写 `zellij.integration.mjs`。它启动真实的 pi（RPC 模式，`PI_BG_PROCESS_ZELLIJ=on`，独立的 `ZELLIJ_SOCKET_DIR`）和模拟模型，覆盖以下用例：
  - start 之后的退出通知，以及结果里的 session 名；
  - 用户在 pane 里敲的长命令以 `context` 方式送达（附在下一轮里，不单独开一轮）；
  - 对用户命令执行 `kill` 时，不带 `userAsked` 被拒绝；
  - pi 退出时命令还在跑，session 被保留；以 `--continue` 重启 pi 后，命令结束会触发通知；
  - 没有命令在跑时退出 pi，session 被删除；
  - bash 转后台后出现只读 pane；
  - 交互模式（auto）下也会建 session：用 `script` 给 pi 开一个伪终端，查 `list-sessions`。
- [ ] **Step 3:** 实现接线并删除旧文件。
- [ ] **Step 4:** `node --test test/*.test.ts` 和 `node --test test/integration.mjs test/zellij.integration.mjs` → 全部 PASS

### Task 6: 文档与收尾

**Files:** Modify `bg-process/README.md`、仓库根 `README.md`

- [ ] **README.md**：重写"界面"一节，说明 zellij session、shell 池、收件箱（`Ctrl o i`、`Ctrl o n`、`Ctrl o Tab`）、pane 名字的含义、0.45 与 0.46 的差别、新增的环境变量（`PI_BG_PROCESS_ZELLIJ`、`PI_BG_PROCESS_SHELL_INIT`、`PI_BG_PROCESS_USER_COMMANDS`），以及 bash 转后台的命令不会比 pi 活得更久；删掉面板相关内容；更新测试一节。
- [ ] **仓库根 README** 里 bg-process 那一行同步修改。
- [ ] **全量测试**；独立审阅（critic）；在真实的 zellij 里跑交互模式的冒烟测试，并 ssh 到 THU 跑一次。
