# bg-process：日志放到 .pi/log、面板横向滚动、重定向提醒 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 日志写到 `<pi 启动目录>/.pi/log/pi-bg-process-XXXXXX/` 并在会话结束后保留；`/ps` 面板能左右滚动；检测并提醒模型不要把输出重定向到文件。

**Architecture:** 日志目录由 `ProcessManager` 新增的 `projectDir` 选项决定（懒创建、带 `.gitignore`、失败退回 `$TMPDIR`），会话结束只清理空目录。重定向检测扩展 `manager.ts` 里现有的 shell 扫描器。横向滚动的偏移计算放进新文件 `hscroll.ts`（不依赖 pi，可单测），面板用 pi-tui 的 `sliceByColumn`/`visibleWidth` 渲染。

**Tech Stack:** TypeScript（node 直接运行 .ts），`node --test`，pi-tui（`sliceByColumn`、`visibleWidth`、keybindings），无 npm 依赖。

**Spec:** `docs/superpowers/specs/2026-12-04-bg-process-logs-panel-redirect-design.md`

## Global Constraints

- 不加 npm 依赖；`manager.ts`、`digest.ts`、新文件 `hscroll.ts` 不能 import pi 的包（单测用纯 node 跑）。
- 会话目录名前缀保持 `pi-bg-process-`（`mkdtempSync(join(parent, "pi-bg-process-"))`），目录 0700、日志文件 0600。
- 日志路径：`<projectDir>/.pi/log/pi-bg-process-XXXXXX/<id>.log`；`.pi/log/.gitignore` 内容为 `*\n`。
- 写给模型的指示放在 `details.hint`（结果文本末尾），工具框不显示（`withoutHint`）。
- README（中文）随每个任务同步更新相关段落。
- 在新分支 `bg-process-logs` 上工作；每个任务一次提交。

## Review Focus

1. 在任意目录里只跑过几条快速 bash 命令的会话，结束后不应留下 `.pi/log`（或空的 `.pi`）——Task 1 测试 `a session with only foreground runs leaves nothing behind`。
2. 项目里已有的 `.pi/`（settings.json 等）绝不能被清理掉——同一测试的第二部分。
3. pi 启动目录不可写（或 `.pi` 是个文件）时，进程照常启动，日志退回 `$TMPDIR`——Task 1 测试 `a project dir that cannot hold logs falls back to the temp dir`。
4. 同一目录下两个 pi 会话：各自的目录，一方结束不影响另一方——Task 1 测试 `two sessions in one project get separate log dirs`。
5. 常见的无害写法 `2>&1 | tee x`、`> /dev/null 2>&1`、`2> err.log`、`>&2` 不能触发重定向提醒——Task 2 测试的 `fine` 列表。

---

### Task 1: 日志放到 `.pi/log`，会话结束后保留

**Files:**
- Modify: `bg-process/extensions/bg-process/manager.ts`（`ManagerOptions` 686-695、`logDir` 738-742、`clear` 823-833、`shutdown` 835-850、`installExitHook` 852-866）
- Modify: `bg-process/extensions/bg-process/index.ts`（`getManager` 704-709；文件头注释第 15 行；工具参数说明第 279 行 `clear:`）
- Test: `bg-process/test/manager.test.ts`、`bg-process/test/integration.mjs:634-657`
- Docs: `bg-process/README.md`（action 表 `clear` 行、“输出和日志”、“进程的生命周期”）

**Interfaces:**
- Produces: `ManagerOptions.projectDir?: string` —— 设置且未设 `logParent` 时，会话目录建在 `<projectDir>/.pi/log/` 下。`logParent` 优先（测试用）。

- [ ] **Step 0: 建分支**

```bash
cd /home/main/Projects/pi-extensions && git switch -c bg-process-logs
```

- [ ] **Step 1: 写失败的测试（manager.test.ts）**

新增 import：`mkdirSync`、`writeFileSync`（node:fs），`basename`、`dirname`（node:path）。

```ts
test("logs go to <projectDir>/.pi/log/pi-bg-process-*, with a .gitignore, and outlive the session", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = new ProcessManager({ projectDir: proj, onEvent: () => {} });
	const p = m.start({ command: "echo hi", cwd: proj });
	await p.finished;
	await sleep(50);
	assert.equal(dirname(m.logDir), join(proj, ".pi", "log"));
	assert.match(basename(m.logDir), /^pi-bg-process-/);
	assert.equal(statSync(m.logDir).mode & 0o777, 0o700);
	assert.equal(readFileSync(join(proj, ".pi", "log", ".gitignore"), "utf8"), "*\n");
	await m.shutdown();
	assert.equal(readFileSync(p.logPath, "utf8"), "hi\n");
});

test("a session with only foreground runs leaves nothing behind", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const m = new ProcessManager({ projectDir: proj, onEvent: () => {} });
	const quick = m.start({ command: "echo x", cwd: proj, hidden: true, stdin: "ignore" });
	await quick.finished;
	m.discard(quick);
	m.start({ command: "sleep 30", cwd: proj, hidden: true }); // still running at shutdown
	await sleep(50);
	await m.shutdown();
	assert.ok(!existsSync(join(proj, ".pi")), ".pi made only for logs goes too");

	// A project's own .pi stays.
	mkdirSync(join(proj, ".pi"));
	writeFileSync(join(proj, ".pi", "settings.json"), "{}");
	const m2 = new ProcessManager({ projectDir: proj, onEvent: () => {} });
	const h = m2.start({ command: "true", cwd: proj, hidden: true, stdin: "ignore" });
	await h.finished;
	m2.discard(h);
	await m2.shutdown();
	assert.ok(existsSync(join(proj, ".pi", "settings.json")));
	assert.ok(!existsSync(join(proj, ".pi", "log")));
});

test("a project dir that cannot hold logs falls back to the temp dir", async () => {
	const notDir = join(root, "plain-file");
	writeFileSync(notDir, "");
	const m = new ProcessManager({ projectDir: notDir, onEvent: () => {} });
	const p = m.start({ command: "echo ok", cwd: root });
	await p.finished;
	assert.equal(dirname(m.logDir), tmpdir());
	assert.match(basename(m.logDir), /^pi-bg-process-/);
	await m.shutdown();
	rmSync(m.logDir, { recursive: true, force: true });
});

test("two sessions in one project get separate log dirs", async () => {
	const proj = mkdtempSync(join(root, "proj-"));
	const a = new ProcessManager({ projectDir: proj, onEvent: () => {} });
	const b = new ProcessManager({ projectDir: proj, onEvent: () => {} });
	const pa = a.start({ command: "echo a", cwd: proj });
	const pb = b.start({ command: "sleep 30", cwd: proj });
	await pa.finished;
	assert.notEqual(a.logDir, b.logDir);
	assert.equal(pa.id, pb.id, "both are p1");
	await a.shutdown();
	assert.ok(existsSync(b.logDir));
	await b.shutdown();
	assert.ok(existsSync(pa.logPath) && existsSync(pb.logPath));
});
```

改两个现有测试：
- `get by id or name; clear forgets finished processes and their logs` → 改名为 `get by id or name; clear forgets finished processes but keeps their logs`，`m.clear()` 之后改为 `assert.ok(existsSync(a.logPath));`。
- `shutdown kills running processes, stays silent and removes the log dir` → 改名为 `... and keeps the logs`，把 `assert.ok(!existsSync(logDir))` 换成 `assert.ok(existsSync(p.logPath));`（`logDir` 变量删掉）。

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd bg-process && node --test test/manager.test.ts`
Expected: 新测试和改过的两个测试 FAIL（`projectDir` 被忽略、日志被删）。

- [ ] **Step 3: 实现（manager.ts）**

- `ManagerOptions` 加 `projectDir?: string`，注释写明路径规则和 `logParent` 优先。
- `logDir` getter：父目录 = `logParent` ?? `projectLogParent()` ?? `tmpdir()`；`projectLogParent()` 是私有方法：`mkdirSync(<projectDir>/.pi/log, { recursive: true })`，用 `writeFileSync(..., "*\n", { flag: "wx" })` 写 `.gitignore`（EEXIST 忽略），任何其他错误返回 `undefined`；在它下面 `mkdtempSync` 失败也退回 `tmpdir()`。
- `clear()`：不再 `rmSync(p.logPath)`。
- `shutdown()` 和 exit hook：都改为调用同一个同步私有方法 `tidyLogs()`，不再删整个目录。`tidyLogs()`：删除仍是 hidden 的进程的日志（从没转到后台的前台 bash）；`rmdirSync(this.dir)`（非空则忽略错误）；如果用的是 `<projectDir>/.pi/log`，且其中只剩内容为 `*\n` 的 `.gitignore`，删掉它和 `.pi/log`；再尝试 `rmdirSync(<projectDir>/.pi)`（非空忽略）。
- 更新 `logDir` 和 `clear`、`shutdown` 的注释。

- [ ] **Step 4: 接到扩展里（index.ts）**

- `getManager()`：`new ProcessManager({ projectDir: sessionCtx?.cwd ?? process.cwd(), onEvent, ... })`。
- 文件头注释第 15 行：会话结束结束进程，日志保留在 `.pi/log`。
- 第 279 行参数说明：`clear: forget finished processes (their log files stay).`

- [ ] **Step 5: 改集成测试（integration.mjs 634-657）**

测试名改为 `/ps list works without a TUI, and ending the session kills running processes but keeps their logs`；末尾两行换成：

```js
const logs = pi.toolResults()[0].details.processes[0].logPath;
assert.ok(existsSync(logs), "the log outlives the session");
assert.equal(dirname(dirname(logs)), join(realpathSync(workDir), ".pi", "log"));
```

（`realpathSync` 从 node:fs 引入；若 `ctx.cwd` 未解析符号链接，两边都用 `realpathSync`。）

- [ ] **Step 6: 跑全部测试**

Run: `cd bg-process && npm test && npm run test:integration`
Expected: 全部 PASS。

- [ ] **Step 7: README**

- action 表 `clear` 行：“清掉已结束的进程，日志文件保留”。
- “输出和日志”：路径改为 `<pi 启动目录>/.pi/log/pi-bg-process-XXXXXX/<id>.log`，每个会话一个目录（同目录多个 pi 不冲突），目录 0700、文件 0600；首次使用写 `.pi/log/.gitignore`（`*`）；会话结束后保留，不自动清理；目录不可写时退回 `$TMPDIR`；只跑过前台 bash 的会话结束时清掉空目录。
- “进程的生命周期”：会话结束时结束进程，不再删除日志。

- [ ] **Step 8: 提交**

```bash
git add bg-process && git commit -m "bg-process: logs in .pi/log of the session's folder, kept after the session"
```

---

### Task 2: 重定向检测与提醒

**Files:**
- Modify: `bg-process/extensions/bg-process/manager.ts`（`detectShellBackground` 及其扫描器 940-1149）
- Modify: `bg-process/extensions/bg-process/index.ts`（process 工具 `promptGuidelines` ~957-964；`start` 分支 1018-1050；bash 的 `promptGuidelines` 1304-1307；`movedResult` 1368-1400）
- Test: `bg-process/test/manager.test.ts`、`bg-process/test/integration.mjs`
- Docs: `bg-process/README.md`

**Interfaces:**
- Produces: `export function detectOutputRedirect(command: string): string[]`（manager.ts）——命令通过 shell 重定向把 stdout 写进的文件，原样（含引号）、去重、按出现顺序；没有则 `[]`。
- Produces（index.ts 内部）：`redirectNote(command: string, logPath: string): string | undefined`。

- [ ] **Step 1: 写失败的单测（manager.test.ts）**

```ts
test("detectOutputRedirect finds files that take a command's stdout", () => {
	const cases: [string, string[]][] = [
		["./sim > sim.log 2>&1", ["sim.log"]],
		["make >> build.log", ["build.log"]],
		["npm test &> out.txt", ["out.txt"]],
		["npm test &>> out.txt", ["out.txt"]],
		["cmd 1> o.txt 2> e.txt", ["o.txt"]],
		["cd dir && ./run.sh >| run.log", ["run.log"]],
		['python sim.py > "my log.txt"', ['"my log.txt"']],
		["./sim>sim.log", ["sim.log"]],
		["(./a > a.log; ./b)", ["a.log"]],
		["a > x.log; b >> x.log", ["x.log"]],
		["cat > run.sh <<'EOF'\necho hi > inner.txt\nEOF\n./run.sh", ["run.sh"]],
	];
	for (const [cmd, want] of cases) assert.deepEqual(detectOutputRedirect(cmd), want, cmd);

	const fine = [
		"cmd 2>&1 | tee log",
		"cmd 2> err.log",
		"cmd 2>>err.log",
		"cmd >&2",
		"cmd > /dev/null 2>&1",
		"cmd &> /dev/null",
		"exec 3> fd.log",
		"echo 'a > b'",
		'echo "x > y"',
		"echo a \\> b",
		"x=$(cmd > f.txt); echo $x",
		"if (( a > b )); then echo y; fi",
		"echo $(( a > b ))",
		"cat <<EOF\na > b\nEOF",
		"ls # > note",
		"make && make test",
	];
	for (const cmd of fine) assert.deepEqual(detectOutputRedirect(cmd), [], cmd);
});
```

（`detectOutputRedirect` 加进文件顶部的 import。）

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd bg-process && node --test test/manager.test.ts`
Expected: FAIL，`detectOutputRedirect` 未导出。

- [ ] **Step 3: 实现 `detectOutputRedirect`（manager.ts）**

复用 `detectShellBackground` 的扫描器：把它抽成内部函数 `scanShell(command)`，返回 `{ found: Set<string>; redirects: string[] }`，`detectShellBackground` 改为基于它（行为不变，现有测试照过）。扫描器里的重定向规则：
- 只在顶层记录（不在 `$( )` 里，即 `scan` 的 `inParen` 为 false；`( )` 子 shell 算顶层）；引号、heredoc 正文、注释、`$(( ))`、`(( ))`、`\>` 本来就被跳过。
- 运算符：`>`、`>>`、`>|`；前面紧挨的 word 全是数字时那是 fd，只有 `1` 算 stdout，其他 fd 不记，非数字 word 先照常结束（`./sim>x`）；`&>`、`&>>` 也算（要在现有 `&` 分支之前截获）。
- 运算符后紧跟 `&` 是 fd 复制（`>&2`、`2>&1`），连同目标一起吃掉，不记录。
- 跳过空白后读目标：到空白或未加引号的 `;&|<>()` 为止，引号原样保留。目标是 `/dev/null` 不记。

- [ ] **Step 4: 跑单测**

Run: `cd bg-process && node --test test/manager.test.ts`
Expected: 全部 PASS（含 `detectShellBackground flags real background jobs only`）。

- [ ] **Step 5: 写失败的集成测试（integration.mjs）**

`SCRIPT` 加两条：

```js
REDIRECT_START: ["process", { action: "start", name: "quiet", command: "echo to-file > out.txt; sleep 5" }],
BASHREDIRECT: ["bash", { command: "echo begin > bash-out.txt; sleep 3" }],
```

```js
test("a redirect to a file is pointed out to the model, not in the tool box", async () => {
	requests = [];
	const pi = startPi({ PI_BG_PROCESS_AUTO_BG: "1" });
	try {
		await pi.prompt("REDIRECT_START");
		let r = pi.toolResults().at(-1);
		assertHint(r, /out\.txt by shell redirection/);
		await pi.prompt("BASHREDIRECT");
		r = pi.toolResults().at(-1);
		assertHint(r, /bash-out\.txt by shell redirection/);
	} finally {
		await pi.stop();
	}
});
```

Run: `cd bg-process && node --test --test-name-pattern "redirect to a file" test/integration.mjs`
Expected: FAIL（hint 里没有这句）。

- [ ] **Step 6: 实现提醒（index.ts）**

- `redirectNote(command, logPath)`：`detectOutputRedirect` 为空返回 `undefined`，否则返回（英文，模型用）：
  `It sends output to ${targets.join(", ")} by shell redirection, so bg-process does not see that output: it is not in its log (${logPath}), digests, watch matches or exit message. If that is the output to follow, read that file for now, and next time run the command without the redirection (bg-process keeps the log itself), or pipe it through tee (cmd 2>&1 | tee <file>) if you also want the file.`
- `start` 分支：进程已退出的路径和仍在运行的路径都把 `redirectNote(...)` 并入 hint（运行路径和现有 hint、`checkNote` 一起 join；退出路径目前没有 hint，加上 `{ hint }`）。
- `movedResult`：把 `redirectNote(s.command, s.logPath)` 接在现有 hint 末尾。
- process 工具 `promptGuidelines` 加一条：
  `Do not redirect a command's output to a file (> file, >> file, &> file, > file 2>&1) in process start or in bash commands that may run long: bg-process captures stdout and stderr itself into a log you can read, grep and get digests of; redirected output never reaches the log, digests, watches or exit messages. If you also want the output in a file, pipe it through tee (cmd 2>&1 | tee file).`
- bash 的 `promptGuidelines` 那条末尾加：` Do not redirect such a command's output to a file: bg-process captures it.`

- [ ] **Step 7: 跑全部测试**

Run: `cd bg-process && npm test && npm run test:integration`
Expected: 全部 PASS。

- [ ] **Step 8: README**

在“不让模型干等”之后加一小节“重定向”：工具说明里的提醒；`process start` 和转后台的 bash 检测到 stdout 重定向到文件（列出运算符和不算的情况）时，结果里给模型一句提示（工具框不显示），不拦截命令。

- [ ] **Step 9: 提交**

```bash
git add bg-process && git commit -m "bg-process: tell the model not to redirect output to files, and point out redirects it finds"
```

---

### Task 3: `/ps` 面板左右滚动

**Files:**
- Create: `bg-process/extensions/bg-process/hscroll.ts`
- Modify: `bg-process/extensions/bg-process/index.ts`（import 第 56 行；`ProcessPanel` 1790-2000）
- Test: `bg-process/test/hscroll.test.ts`
- Docs: `bg-process/README.md`（`/ps` 命令一节的按键说明）

**Interfaces:**
- Produces（hscroll.ts，无任何 import）：
  - `export interface Columns { width(text: string): number; slice(text: string, start: number, length: number): string }`
  - `export function hStep(view: number): number` —— 每次移动的列数：`Math.max(8, Math.floor(view / 3))`。
  - `export function hMarker(offset: number): string` —— `offset > 0` 时 `←+${offset} `，否则 `""`。
  - `export function maxOffset(longest: number, view: number, cols: Columns): number` —— 让最长那行的结尾刚好可见的最小偏移（扣除 marker 占的宽度），`longest <= view` 时为 0。
  - `export function hWindow(text: string, offset: number, view: number, cols: Columns): string` —— `hMarker(offset)` + 从第 `offset` 列起、宽 `view - marker 宽度` 的一段。

- [ ] **Step 1: 写失败的测试（test/hscroll.test.ts）**

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Columns, hMarker, hStep, hWindow, maxOffset } from "../extensions/bg-process/hscroll.ts";

const ascii: Columns = { width: (s) => s.length, slice: (s, a, n) => s.slice(a, a + n) };
const abc = "abcdefghijklmnopqrstuvwxyz";

test("hStep moves a third of the view, at least 8 columns", () => {
	assert.equal(hStep(90), 30);
	assert.equal(hStep(12), 8);
});

test("hWindow: no marker at 0, a ←+N marker after it", () => {
	assert.equal(hMarker(0), "");
	assert.equal(hWindow(abc, 0, 4, ascii), "abcd");
	assert.equal(hWindow(abc, 5, 10, ascii), "←+5 fghijk");
	assert.equal(hWindow("short", 3, 10, ascii), "←+3 rt");
});

test("maxOffset brings the end of the longest line into view, marker included", () => {
	assert.equal(maxOffset(8, 10, ascii), 0);
	assert.equal(maxOffset(26, 10, ascii), 21);
	assert.ok(hWindow(abc, 21, 10, ascii).endsWith("z"));
	assert.ok(!hWindow(abc, 20, 10, ascii).endsWith("z"));
});
```

`package.json` 的 `test` 脚本是 `node --test test/*.test.ts`，会自动包含新文件。

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd bg-process && node --test test/hscroll.test.ts`
Expected: FAIL，找不到 `hscroll.ts`。

- [ ] **Step 3: 实现 hscroll.ts**

`maxOffset` 的算法（marker 宽度随偏移的位数变化，迭代到稳定）：

```ts
let o = longest - view;
if (o <= 0) return 0;
for (let i = 0; i < 3; i++) o = longest - view + cols.width(hMarker(o));
return o;
```

- [ ] **Step 4: 跑测试**

Run: `cd bg-process && node --test test/hscroll.test.ts`
Expected: PASS。

- [ ] **Step 5: 接到面板（index.ts `ProcessPanel`）**

- import 加 `sliceByColumn`；`const COLS: Columns = { width: visibleWidth, slice: (s, a, n) => sliceByColumn(s, a, n, true) }`。
- 状态：`private hOffset = 0`（用户要的偏移）、`private hMax = 0`（上次渲染算出的上限）。
- `handleInput`：两个视图里 `is("tui.editor.cursorLeft")` → `hOffset = Math.max(0, hOffset - step)`；`is("tui.editor.cursorRight")` → `hOffset = Math.min(hMax, hOffset + step)`；`step = hStep(上次渲染的可见宽度)`（渲染时存下）。列表 ↔ 日志视图切换时 `hOffset = 0`；列表里上下移动选择**不**归零（偏移是所有行共用的，方便对照几条命令）。
- 列表视图：每行先拼好固定列前缀（标记、图标、id、名称、状态、时长、两个空格），命令列可见宽度 = `inner - visibleWidth(前缀)`；命令用 `s.command.replace(/\s+/g, " ").trim()`，不再截 200 字符；用 `hWindow(cmd, Math.min(hOffset, hMax), view, COLS)` 再着色。`hMax` = 本屏各行 `maxOffset(命令宽度, 该行 view, COLS)` 的最大值。
- 日志视图：`styleLine`/`styleKeyLine` 增加偏移参数，对纯文本（tab 展开后）用 `sliceByColumn(text, offset, view, true)` 切片后再着色，`L<n>` 行号列不动；每行不加 marker，偏移大于 0 时在标题栏的范围文字后加 ` · col +${offset}`。`hMax` = 本屏各行 `max(0, 宽度 - view)` 的最大值。
- 实际使用的偏移 = `Math.min(hOffset, hMax)`（垂直滚动到短行时不改写 `hOffset`）。
- 底部按键说明：列表视图 ` ↑↓ select · ←→ scroll · enter logs · x kill · c clear finished · esc close`；日志视图在 `pgup/pgdn` 后加 `· ←→ scroll`。

- [ ] **Step 6: 类型检查与测试**

Run: `cd bg-process && npm test && npm run test:integration`
Expected: 全部 PASS（集成测试确认扩展照常加载）。

- [ ] **Step 7: 在真实 TUI 里看一眼**

用 Python `pty` 在 120×30 的伪终端里启动 `pi`（`-e extensions/bg-process/index.ts`，mock 模型同集成测试），通过 `/ps` 打开面板；先用 `process start` 起一个命令很长（>200 字符）的进程，发送 →（`\x1b[C`）三次、←（`\x1b[D`）一次，截屏输出（用 `pyte` 或去掉 ANSI 后按行看）：命令列出现 `←+N` 且能看到命令结尾，固定列不动；进入日志视图，长行能左右移动。脚本放在 scratchpad，不提交。若环境里起不来 TUI，就把这一步交给用户手动验证并写明。

- [ ] **Step 8: README**

`/ps` 一节的按键说明：列表视图 `←→` 左右移动命令列（所有行一起，固定列不动，命令前显示 `←+N`）；日志视图 `←→` 左右移动输出（标题栏显示 `col +N`）；每次约三分之一宽度。

- [ ] **Step 9: 提交**

```bash
git add bg-process && git commit -m "bg-process: scroll the /ps panel left and right"
```
