# personalize：去掉胶囊标签，/resume 标出并拦下正在运行的会话 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除 personalize 的胶囊标签功能；新增"打开中的会话"功能：每个 pi 登记自己开着的会话，`/resume` 窗口给正在别的 pi 里打开的会话加 `●` 并拒绝恢复，启动时打开了别处正开着的会话则警告。

**Architecture:** 纯逻辑放 `open-registry.ts`（登记文件读写、用参照文件 mtime 判断心跳新鲜、存活判断，不依赖 pi）。`open-sessions.ts` 挂 pi 的会话事件：写登记和心跳、`session_before_switch` 拦截、启动警告。`resume-marks.ts` 给 pi 导出的 `SessionSelectorComponent` 原型的 `buildBaseLayout` 包一层，在实例上改行前缀、标题区和 `onSelect`。

**Tech Stack:** TypeScript，由 pi 用 jiti 加载（只剥离类型）；Node 26 的 `node --test`；pi 1.10.0（`~/.pi/agent/install/releases/1.10.0`）。

**Spec:** `docs/superpowers/specs/2026-12-13-personalize-open-sessions-design.md`

## Global Constraints

- 包没有 npm 依赖；只从 `@earendil-works/pi-coding-agent`、`@earendil-works/pi-tui` 和 `node:*` 导入。
- 纯逻辑文件不导入 pi，用 `node --test test/*.test.ts` 测。
- 心跳间隔默认 20 秒，环境变量 `PI_OPEN_SESSIONS_HEARTBEAT_MS` 可改（正整数）；新鲜窗口 = round(心跳 × 4.5)（默认 90 秒）。
- 一天（24 h）没更新的登记文件、同一主机上进程已不在的登记文件，扫描时顺手删除。
- 登记目录 `<agentDir>/open-sessions/`（`getAgentDir()`），文件名 `<host>-<pid>.json`。
- 写登记用异步 IO，先写临时文件再 rename；退出时删除自己的登记，最多等 1 秒（NFS 卡住不能拖住退出）。
- `/reload` 后补丁只挂一次，新代码接替（全局 `Symbol.for(...)` 保存原函数）。
- 面向用户的文字用中文，通知以 `[open-sessions] ` 开头。
- 提交信息沿用仓库风格：`personalize: …`，小写开头的一句话。

## Review Focus

- **NFS 卡住**：读登记目录卡住时，`/resume` 不能跟着卡住。等 2 秒就放行，并提示"没检查"。→ Task 2 的 `withTimeout` 测试。
- **自己不算**：本进程的登记永远不算"在别处打开"。启动检查和恢复检查都不能拦自己。→ Task 2 的 `judge` 测试。
- **PID 被复用**：同一主机上 pid 还在，但心跳不新鲜时，算没在运行，也不删除（可能是卡住的 pi）。→ Task 2 的 `judge` 测试。
- **别的节点时钟偏差**：登记的 mtime 比参照文件还"新"（未来时间）时，仍算运行中。→ Task 2 的 `judge` 测试。
- **`/reload` 两次**：补丁不叠加，行前只有一个 `● `，`buildBaseLayout` 不被包两层。→ Task 4 的测试。

---

### Task 1: 删除胶囊标签

**Files:**
- Delete: `personalize/extensions/personalize/capsule.ts`、`personalize/extensions/personalize/capsule-render.ts`、`personalize/test/capsule-render.test.ts`、`personalize/test/capsule-tui.mjs`
- Modify: `personalize/extensions/personalize/settings.ts`、`personalize/extensions/personalize/index.ts`、`personalize/package.json`
- Modify: `personalize/test/settings.test.ts`、`personalize/test/integration.mjs`
- Modify: `personalize/README.md`、`README.md`（仓库根）、`docs/deploy.md`

**Interfaces:**
- Produces: `Settings` 只剩 `compactionModel?: string`。`CAPSULE_STYLES`、`CapsuleStyle`、`CapsuleSettings`、`isCapsuleStyle` 不再存在。文件里不认识的键（包括旧的 `capsule`）原样保留，不校验。

- [ ] **Step 1: 改 `test/settings.test.ts`**：凡是用 `capsule` 当"另一个键"的用例，改成断言 `capsule` 作为不认识的键被原样保留：文件里写 `{ compactionModel: "a/b", capsule: { style: "block" }, future: 1 }`，`updateSettings(file, { compactionModel: undefined })` 之后，文件内容等于 `{ capsule: { style: "block" }, future: 1 }`。删掉 `capsule` 的类型校验用例（`[{ capsule: "on" }, /capsule/]` 等），并加一条：`loadSettings` 读 `{ capsule: "on" }` 不抛异常，返回 `{}`。旧文件迁移的用例原来用 `{ capsule: … }` 触发保存，改成 `updateSettings(file, {}, legacy)`，再断言 `loadSettings(file, legacy)` 等于 `{ compactionModel: "old/model:high" }`，旧文件已删。

- [ ] **Step 2: 运行，确认失败**

Run: `cd personalize && node --test test/settings.test.ts`
Expected: FAIL（`{ capsule: "on" }` 仍然抛出 "capsule must be an object"）

- [ ] **Step 3: 从 `settings.ts` 删掉胶囊部分**：类型、`isCapsuleStyle`、`checkSettings` 里的 `capsule` 分支、`updateSettings` 里的 `capsule` 分支；顶部注释里的示例 JSON 只留 `compactionModel`。`index.ts` 去掉 `registerCapsule` 的导入和调用，以及头注释里 capsule 那一行。删掉 Files 列出的四个文件。`package.json`：删掉 `test:tui` 脚本；description 改成 `"Pi extension: personal customizations — compaction on a model of your choice."`（Task 4 再补上新功能）。

- [ ] **Step 4: 改 `test/integration.mjs`**：删掉 `/capsule saves the style…` 这条用例。旧文件迁移那条用例原来用 `await pi.prompt("/capsule block")` 触发保存，改成 `await pi.prompt("/compaction-model mock-compact/compact-model")`，期望文件内容改为 `{ compactionModel: "mock-compact/compact-model" }`。

- [ ] **Step 5: 改文档**
  - `personalize/README.md`：删掉"胶囊标签"整节、功能表里那一行、设置文件示例和说明里的 `capsule` / `/capsule` / "胶囊标签按默认值显示"，以及"当前状态"里两条胶囊相关的记录、测试一节的 `test:tui` 行和"文件"清单里的四个文件。加一句：设置文件里旧版留下的 `capsule` 键会被忽略，原样保留。
  - 根 `README.md`：personalize 那一行去掉胶囊的描述和 `/capsule`。
  - `docs/deploy.md`：第 50 行"第一次用 `/compaction-model` 或 `/capsule` 保存时"改成"第一次用 `/compaction-model` 保存时"。

- [ ] **Step 6: 运行全部测试**

Run: `cd personalize && npm test && npm run test:integration && grep -rn -i "capsule\|胶囊" --exclude-dir=node_modules . ../README.md ../docs/deploy.md`
Expected: 两个测试命令都全部通过；grep 只命中 README 里"旧的 `capsule` 键会被忽略"那一句和 settings.test.ts 里保留未知键的用例。把 README"测试"一节里的单元测试数量改成实际跑出来的数字。

- [ ] **Step 7: Commit**

```bash
git add -A personalize README.md docs/deploy.md
git commit -m "personalize: capsule labels removed; an old capsule key in personalize.json is kept and ignored"
```

---

### Task 2: 登记的纯逻辑 `open-registry.ts`

**Files:**
- Create: `personalize/extensions/personalize/open-registry.ts`
- Test: `personalize/test/open-registry.test.ts`

**Interfaces:**
- Produces（全部 export）:
  - `interface OpenEntry { v: 1; host: string; pid: number; sessionFile: string; cwd: string; startedAt: string; beat: number; zellij?: { session: string; pane?: string } }`
  - `interface Self { host: string; pid: number }`
  - `type Verdict = "running" | "idle" | "remove"`
  - `const DEFAULT_HEARTBEAT_MS = 20_000`，`const CLEANUP_MS = 86_400_000`
  - `heartbeatMs(env: NodeJS.ProcessEnv): number`：读 `PI_OPEN_SESSIONS_HEARTBEAT_MS`，不是正的安全整数就返回 20000
  - `freshMs(heartbeat: number): number`：`Math.round(heartbeat * 4.5)`
  - `entryFileName(self: Self): string`：`${host}-${pid}.json`，host 里 `[A-Za-z0-9._-]` 以外的字符换成 `_`
  - `parseEntry(text: string): OpenEntry | undefined`：JSON 不合法、`v !== 1`，或 `host` / `sessionFile` / `cwd` / `startedAt` 不是字符串、`pid` / `beat` 不是整数时，返回 undefined
  - `judge(entry: OpenEntry | undefined, mtimeMs: number, nowMs: number, self: Self, fresh: number, isAlive: (pid: number) => boolean): Verdict`
  - `pidAlive(pid: number): boolean`：`process.kill(pid, 0)`；遇到 EPERM 算活着
  - `sessionKey(path: string): string`：`realpathSync(path)`；文件不存在时用 `join(realpathSync(dirname(path)), basename(path))`；都失败时用 `resolve(path)`
  - `findRunning(running: readonly OpenEntry[], sessionFile: string): OpenEntry | undefined`：按 `sessionKey` 比较
  - `describeWhere(entry: OpenEntry, selfHost: string): string`
  - `writeEntry(dir: string, entry: OpenEntry): Promise<void>`：`mkdir -p` 目录，写 `.<name>.tmp` 再 rename 成 `entryFileName(entry)`
  - `removeEntry(dir: string, self: Self): Promise<void>`：不存在时不报错
  - `scanRunning(dir: string, self: Self, fresh: number, isAlive?: (pid: number) => boolean): Promise<OpenEntry[]>`：`isAlive` 默认 `pidAlive`
  - `withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined>`：超时返回 undefined，定时器 `unref`

`judge` 的规则，按顺序判断（`age = nowMs - mtimeMs`，可以是负数）：

```
entry 无效                                   → age > CLEANUP_MS ? "remove" : "idle"
entry.host === self.host && pid === self.pid → "idle"
entry.host === self.host && !isAlive(pid)    → "remove"
age > CLEANUP_MS                             → "remove"
age <= fresh                                 → "running"
其他                                          → "idle"
```

`scanRunning` 的做法：目录不存在时返回 `[]`。在目录里写 `.probe-<host>-<pid>`，取它 `stat` 出来的 mtime 作为 `nowMs`，然后删掉参照文件。对每个不以 `.` 开头的 `*.json` 文件做 `stat`、读取、`parseEntry`、`judge`，判为 `remove` 的删掉（出错就忽略），返回判为 `running` 的条目。单个文件读不出来时跳过。

`describeWhere` 的输出（逐字）：`${host !== selfHost ? `${host} 上的 ` : ""}pid ${pid}`，有 zellij 时接 `（zellij 会话 ${session}${pane ? ` 的窗格 ${pane}` : ""}）`，最后接 `，目录 ${cwd}`。

- [ ] **Step 1: 写失败的测试** `test/open-registry.test.ts`，用 `node:test` 和临时目录：
  - `judge`：self = `{host:"a", pid:1}`，fresh = 90000，now = 1e9。
    - 本进程自己的条目，即使新鲜也是 `"idle"`。
    - 同主机 pid 2，`isAlive` 返回 false：`"remove"`。
    - 同主机 pid 2 活着，age 10_000：`"running"`。
    - 同主机 pid 2 活着，age 200_000：`"idle"`（PID 被复用的情况）。
    - 别的主机，age −300_000（时钟偏差）：`"running"`；age 100_000：`"idle"`；age `CLEANUP_MS + 1`：`"remove"`。
    - 无效条目，age 1000：`"idle"`；age `CLEANUP_MS + 1`：`"remove"`。
  - `heartbeatMs({})` 等于 20000；`heartbeatMs({PI_OPEN_SESSIONS_HEARTBEAT_MS:"500"})` 等于 500；`"-1"`、`"abc"` 返回 20000。`freshMs(20000)` 等于 90000。
  - `entryFileName({host:"n 7/x", pid:3})` 等于 `"n_7_x-3.json"`。
  - `parseEntry`：合法条目原样返回；`"{"`、`{v:2,…}`、`pid:"1"` 都返回 undefined。
  - `sessionKey`：临时目录里建真实目录 `real/` 和指向它的符号链接 `link`。`sessionKey(link/x.jsonl)` 在文件不存在时等于 `real/x.jsonl` 的真实路径，文件存在时也一样。
  - `describeWhere`：同主机无 zellij 时等于 `"pid 42，目录 /w"`；别的主机带 zellij（session main，pane 3）时等于 `"node07 上的 pid 42（zellij 会话 main 的窗格 3），目录 /w"`。
  - `writeEntry` → `scanRunning`：在 host "b" 上写一个条目，`scanRunning(dir, {host:"a",pid:1}, 90000)` 返回它。目录里不留 `.probe-*` 和 `*.tmp` 文件。
  - `scanRunning` 清理：写一个 host "a"、pid 2 的条目，传入 `isAlive = () => false` 扫描后，文件被删掉，返回 `[]`。用 `utimes` 把一个 host "b" 条目的 mtime 改到两天前，扫描后被删掉。
  - `scanRunning` 在目录不存在时返回 `[]`。`removeEntry` 对不存在的文件不抛异常。
  - `findRunning`：条目的 `sessionFile` 写成符号链接路径，用真实路径查能查到。
  - `withTimeout(new Promise(() => {}), 20)` 返回 undefined；`withTimeout(Promise.resolve(5), 1000)` 返回 5。

- [ ] **Step 2: 运行，确认失败**

Run: `cd personalize && node --test test/open-registry.test.ts`
Expected: FAIL，找不到模块 `open-registry.ts`

- [ ] **Step 3: 实现 `open-registry.ts`**（签名见 Interfaces）。只用 `node:fs/promises`、`node:fs`（`realpathSync`）和 `node:path`。

- [ ] **Step 4: 运行，确认通过**

Run: `cd personalize && npm test`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add personalize/extensions/personalize/open-registry.ts personalize/test/open-registry.test.ts
git commit -m "personalize: open-registry, each pi records the session it has open; running is judged by a heartbeat against a probe file's mtime, never by another node's clock"
```

---

### Task 3: 登记、拦截恢复、启动警告 `open-sessions.ts`

**Files:**
- Create: `personalize/extensions/personalize/open-sessions.ts`
- Modify: `personalize/extensions/personalize/index.ts`
- Modify: `personalize/test/harness.mjs`、`personalize/test/integration.mjs`

**Interfaces:**
- Consumes: Task 2 的全部导出。
- Produces: `registerOpenSessions(pi: ExtensionAPI, dir: () => string): void`。`index.ts` 里调用 `registerOpenSessions(pi, () => join(getAgentDir(), "open-sessions"))`。Task 4 会在这个函数里加窗口标记的挂接，也会用到 `scanOthers(): Promise<OpenEntry[] | undefined>` 这个闭包（带 2 秒超时的 `withTimeout(scanRunning(...), 2000)`）。
- 测试工具 `startPi` 的返回值多两个字段：`pid: child.pid` 和 `waitFor`。

行为：
- `session_start`：`sessionFile = ctx.sessionManager.getSessionFile()`。没有会话文件时调用 `removeEntry` 后返回。有的话先写登记 `{v:1, host: hostname(), pid: process.pid, sessionFile, cwd: ctx.cwd, startedAt: 进程启动时间（`Date.now() - process.uptime() * 1000` 的 ISO 字符串）, beat: 0, zellij?}`，zellij 字段取自 `ZELLIJ_SESSION_NAME` / `ZELLIJ_PANE_ID`。然后起心跳：`setInterval(…, heartbeatMs(process.env)).unref()`，每次 `beat + 1` 后重新 `writeEntry`，出错忽略。之前有心跳就先清掉。`event.reason` 是 `startup` 或 `resume` 时，再 `scanOthers()`；`findRunning` 命中就发 warning：`[open-sessions] 这个会话同时在 ${describeWhere(hit, host)} 里打开。两个 pi 同时写一个会话文件会把它写乱，先退出其中一个。`
- `session_shutdown`：清掉心跳；`await withTimeout(removeEntry(dir(), self), 1000)`。
- `session_before_switch`：`reason !== "resume"` 或没有 `targetSessionFile` 时不处理。`scanOthers()` 返回 undefined（超时或出错）时，发 warning `[open-sessions] 2 秒内没读完登记目录，没检查这个会话是否在别的 pi 里打开`，然后放行。命中时发 error `[open-sessions] 没有恢复：这个会话正在 ${where} 里打开。两个 pi 同时写一个会话文件会把它写乱，先退出那边再恢复。`，并返回 `{ cancel: true }`。

- [ ] **Step 1: 改 `harness.mjs`**：返回对象里加 `pid: child.pid` 和 `waitFor`。

- [ ] **Step 2: 在 `integration.mjs` 里写失败的测试**（`beforeEach` 里加上 `rmSync(join(agentDir, "open-sessions"), { recursive: true, force: true })`）：
  - `"a session open in another pi is not resumed; after that pi exits it is"`：
    1. A = `startPi()`，`await A.prompt("hello")`，从 `get_state` 取 `sessionFile`。
    2. `open-sessions/` 里有 `${hostname()}-${A.pid}.json`，它的 `sessionFile` 等于这个文件。
    3. B = `startPi()`，`B.send({type:"switch_session", sessionPath})` 的 `data.cancelled === true`，B 的通知里有包含 `没有恢复` 和 `pid ${A.pid}` 的一条。
    4. `await A.stop()` 之后，A 的登记文件不在了（轮询最多 2 秒）；B 再次 `switch_session`，`data.cancelled === false`。
  - `"opening a session that runs elsewhere warns at startup"`：A 开着会话（同上）时，C = `startPi({ args: ["--session", sessionFile] })`，`C.waitFor` 等到一条 notify，内容包含 `同时在 pid ${A.pid}`。
  - `"--no-session registers nothing"`：D = `startPi({ args: ["--no-session"] })`，`await D.prompt("hi")` 之后，`open-sessions/` 里没有 `-${D.pid}.json` 结尾的文件。
  - `"the heartbeat rewrites the entry"`：`startPi({ env: { PI_OPEN_SESSIONS_HEARTBEAT_MS: "200" } })`，先 prompt，再读条目的 `beat`，等 700 ms 后再读，`beat` 变大了。

- [ ] **Step 3: 运行，确认失败**

Run: `cd personalize && npm run test:integration`
Expected: 新的四条用例 FAIL（找不到登记文件，`cancelled` 是 false），原有用例 PASS。

- [ ] **Step 4: 实现 `open-sessions.ts`，在 `index.ts` 里接上**（同时更新 index.ts 头注释的功能列表）。

- [ ] **Step 5: 运行，确认通过**

Run: `cd personalize && npm test && npm run test:integration`
Expected: 全部 PASS

- [ ] **Step 6: Commit**

```bash
git add personalize/extensions/personalize/open-sessions.ts personalize/extensions/personalize/index.ts personalize/test/harness.mjs personalize/test/integration.mjs
git commit -m "personalize: open-sessions, a resume of a session open in another pi is refused and a startup on one warns"
```

---

### Task 4: `/resume` 窗口里的标记 `resume-marks.ts`，以及文档

**Files:**
- Create: `personalize/extensions/personalize/resume-marks.ts`
- Modify: `personalize/extensions/personalize/open-sessions.ts`
- Create: `personalize/test/resume-marks.mjs`
- Modify: `personalize/package.json`（`"test:resume": "node test/resume-marks.mjs"`，description）、`personalize/README.md`、`README.md`（仓库根）

**Interfaces:**
- Consumes: Task 2 的 `OpenEntry`、`sessionKey`、`describeWhere`；Task 3 的 `scanOthers`。
- Produces:
  - `interface MarkSource { scan(): Promise<OpenEntry[] | undefined>; selfHost: string; mark(text: string): string; muted(text: string): string }`
  - `installResumeMarks(Selector: { prototype: object }, source: MarkSource | undefined): boolean`：原型上没有 `buildBaseLayout` 函数时返回 false。补丁存在 `Symbol.for("pi-personalize.resume-marks")` 下：`{ original, source }`。再次调用只替换 `source`，不重复包装。`source` 为 undefined 时，补丁什么也不加。

补丁后的 `buildBaseLayout(content, options)` 先调用原函数。之后，如果有 source，`this.sessionList` 和 `this.header` 都在，而且实例还没挂过，就挂到实例上（pi 内部字段缺失时什么也不做）：
- 实例状态：`running: OpenEntry[]`、`at`（上次扫描完成的时间）、`pending`。`refresh()` 在没有扫描进行中时调用 `source.scan()`，完成后更新状态，并调用 `this.requestRender()`。挂上时立即 refresh 一次；之后每次渲染行前缀时，如果 `at` 已经超过 3 秒，再 refresh。`sessionKey` 按路径缓存。
- `sessionList.buildTreePrefix(node)`：调用原函数；如果 `node.session.path` 在 `running` 里，就在结果后面加上 `source.mark("● ")`。
- `header.render(width)`：调用原函数。运行中的会话数 n 按 `sessionList.allSessions` 里命中的个数算（这个字段不是数组时，取 `running.length`）。n > 0 时，在第 0 行之后插入一行：`truncateToWidth(mark("●") + muted(` 正在别的 pi 里打开（${n} 个），恢复会被拦下`), width)`。
- `sessionList.onSelect`：用 `Object.defineProperty` 在实例上定义访问器。setter 保存 pi 给的回调；getter 返回包装函数，所以 pi 在构造函数后面才赋值也能接上。包装函数遇到 `running` 里的会话时，调用 `header.setStatusMessage({ type: "error", message: `没有恢复：这个会话正在 ${describeWhere(e, selfHost)} 里打开` }, 4000)` 和 `requestRender()`，不调用原回调，窗口保持打开；遇到其他会话时调用原回调。

`open-sessions.ts` 的改动：`session_start` 且 `ctx.mode === "tui"` 时，调用 `installResumeMarks(SessionSelectorComponent, { scan: scanOthers, selfHost: host, mark: s => ctx.ui.theme.fg("success", s), muted: s => ctx.ui.theme.fg("muted", s) })`；`session_shutdown` 时调用 `installResumeMarks(SessionSelectorComponent, undefined)`。`SessionSelectorComponent` 从 `@earendil-works/pi-coding-agent` 导入。

- [ ] **Step 1: 写失败的测试** `test/resume-marks.mjs`。按 `git show 12ada65:personalize/test/capsule-tui.mjs` 的写法，用 `registerHooks` 把 `@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-tui` 指向 pi 安装目录（`PI_PACKAGES_DIR`，或者 `<agentDir>/install/releases/<current-version>/node_modules`）。导入后先 `initTheme("dark")`，再 `setKeybindings(KeybindingsManager.create())`（和 pi 的 `cli/session-picker.js` 一样）。在临时目录里建 `a.jsonl` 和 `b.jsonl`。loader 返回两条 `SessionInfo`，a 的 `modified` 更新（排在第一行），`firstMessage` 分别是 `"alpha"` 和 `"beta"`。`source.scan` 返回 a 的条目（host `"node07"`，pid 42）。`mark` 和 `muted` 原样返回文字。`requestRender` 回调用来 resolve 一个 promise，等到 loader 和 scan 都完成为止。用例：
  - `"a running session gets a dot, the header counts it"`：`render(100)` 去掉 ANSI 后，含 `alpha` 的行里有 `● alpha`，含 `beta` 的行里没有 `●`，有一行含 `正在别的 pi 里打开（1 个），恢复会被拦下`。
  - `"enter on a running session keeps the window and says where"`：`handleInput("\r")`，`onSelect` 没被调用；再次 render 后，有一行含 `没有恢复：这个会话正在 node07 上的 pid 42 里打开`。`handleInput("\x1b[B")` 后再 `handleInput("\r")`，`onSelect` 收到 b 的路径。
  - `"installing twice wraps once"`：第二次调用 `installResumeMarks` 后，`SessionSelectorComponent.prototype.buildBaseLayout` 还是同一个函数，新建的窗口里 `alpha` 那行只有一个 `●`。
  - `"no source, no marks"`：`installResumeMarks(Selector, undefined)` 后新建的窗口里没有 `●`，也没有说明行；Enter 选 a 时会调用 `onSelect`。

- [ ] **Step 2: 运行，确认失败**

Run: `cd personalize && node test/resume-marks.mjs`
Expected: FAIL，找不到模块 `resume-marks.ts`

- [ ] **Step 3: 实现 `resume-marks.ts`，接到 `open-sessions.ts` 上**

- [ ] **Step 4: 运行，确认通过**

Run: `cd personalize && npm test && npm run test:integration && npm run test:resume`
Expected: 全部 PASS

- [ ] **Step 5: 在真实 pi 里看一遍**：在 zellij 里开两个窗格，都在同一目录启动 pi。在窗格 1 发一句话，让会话文件写下来。在窗格 2 输入 `/resume`：窗格 1 的会话前面有绿色 `●`，标题下有说明行；回车后窗口不关，显示 `没有恢复：…pid …（zellij 会话 … 的窗格 …）`。退出窗格 1 的 pi 后，在窗格 2 重新打开 `/resume`，`●` 不见了，可以恢复。用 zellij-terminal skill 操作，结果写进 README 的"当前状态"。

- [ ] **Step 6: 文档**
  - `personalize/README.md`：功能表加一行"打开中的会话"。新增一节，写清楚：登记目录和文件名；心跳间隔和 `PI_OPEN_SESSIONS_HEARTBEAT_MS`；怎么判断在运行（同主机看进程，加上和参照文件比较的心跳，不比较别的节点的时钟）；窗口里能看到什么（`●`、说明行、回车被拦下并说明位置）；`/resume` 的拦截；启动时的警告。已知限制：`pi -r` 启动时的选择器在扩展加载之前运行，标不了也拦不了，只能在打开后警告；别的节点上的作业被 bkill 后，约 90 秒内仍算在运行；不拦 Ctrl+D 删除。另外更新"测试"一节（`test:resume`、单元测试数量）、"文件"清单和"当前状态"。
  - 根 `README.md`：personalize 那一行加上这项功能。
  - `package.json` 的 description：`"Pi extension: personal customizations — compaction on a model of your choice; /resume marks and refuses sessions open in another pi."`

- [ ] **Step 7: Commit**

```bash
git add personalize README.md
git commit -m "personalize: /resume marks sessions open in another pi with a dot and keeps the window open when one is chosen"
```
