# intercom：聊天窗口按行滚动、会话自己改名 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 聊天窗口能用滚轮和 PgUp/PgDn 按行滚动、能读完比屏幕高的消息；会话能用 `intercom rename` 自己改名，并知道自己现在叫什么。

**Architecture:** 滚动位置从“按条”改成“按行”，规则放在纯 node 的 `timeline.ts` 里（量行数的函数由 `chat.ts` 传入），`ChatView` 加 `handleMouse` 接住滚轮。改名的校验放在纯 node 的 `peers.ts`（`checkName`），`index.ts` 加工具动作，并在每一轮开始时往系统提示里写一段 `<intercom>`，告诉模型本会话现在的名字。

**Tech Stack:** TypeScript（pi 直接加载 .ts）、node 内置 `node:test`、pi 1.8 的 `@earendil-works/pi-tui`（`TuiMouseEvent`）和 `pi-coding-agent` 扩展 API。没有 npm 依赖，不加依赖。

**Spec:** `docs/superpowers/specs/2026-12-07-intercom-chat-scroll-and-rename-design.md`

## Global Constraints

- 不加 npm 依赖；`timeline.ts`、`peers.ts`、`usermsg.ts` 保持纯 node，不 import pi。
- 名字上限 32 个字符（按码点数，`[...name].length`）。
- 保留名（不区分大小写）：`全体`、`你`、`user`，以及 `usermsg.ts` 里 @ 表示所有人的 `所有人`、`all`、`everyone`；`#`、`@` 开头的名字也不接受。
- PgUp/PgDn 一次翻“正文区高度 − 2”行，至少 1 行。
- 滚到顶后加载更早的消息，结果是 0 条或时间线已满时，之后 2 秒内再碰到顶部不再读盘，只保留提示。
- 工具结果和 `notify` 用英文（和现有的一样）；聊天窗口里的文字用中文（和现有的一样）。
- 测试命令：`cd intercom && node --test test/*.test.ts`；集成测试 `cd intercom && node --test test/integration.mjs`（需要 PATH 里有 pi）。
- 提交信息沿用仓库的风格：`intercom: <一句话说用户看到的变化>`。

## Review Focus

1. **滚动时有新消息进来**：用户正往上翻着看，后台每 2 秒刷新进来新消息，画面不能跳，底部显示 `↓ N 条新消息`。→ Task 1 的测试 `a scrolled view stays put when entries arrive above or below`。
2. **在顶部连续滚滚轮**：一次滚动会发十几个事件，不能每个事件都去读一遍 NFS 上的 `log/`。→ Task 2 的 2 秒静默规则，由 Task 2 的冒烟测试顺带覆盖（滚到顶以后继续滚，窗口仍能正常退出）。
3. **改了窗口宽度**：消息折行变了，记住的行号超出那条消息的行数，不能报错也不能显示空白。→ Task 1 的测试 `the anchor line is clamped when its entry gets shorter`。
4. **改成和别人的 id 尾巴一样的名字**：其他会话按短 id 找人，名字匹配优先于 id 匹配（`resolveTarget`），会被劫走。→ Task 3 的 `checkName` 规则和测试 `checkName refuses a name that addresses another session by id`。
5. **只改大小写**（`Reviewer` → `reviewer`）：自己不算重名，要能改成功。→ Task 3 的测试 `checkName accepts the session's own name in another case`。

---

### Task 1: 时间线按行记位置

**Files:**
- Modify: `intercom/extensions/intercom/timeline.ts`（`Timeline` 类）
- Test: `intercom/test/timeline.test.ts`

**Interfaces:**
- Consumes: 无
- Produces（`chat.ts` 在 Task 2 用）：

```ts
/** Lines the entry at this index takes at the current width, its delivery notes included; at least 1. */
export type Measure = (index: number) => number;
/** The viewport starts at entries[first], with its first `skip` lines above the top edge. */
export interface ViewWindow { first: number; skip: number }

class Timeline {
	add(entries: Entry[]): number; // 签名不变
	entries(): readonly Entry[]; // 不变
	atBottom(): boolean; // true = 跟随底部
	toBottom(): void;
	unseenBelow(): number;
	/** Moves the view `delta` lines (negative = up) in a viewport `height` rows tall; true when an upward move was cut short at the first line of the oldest entry. */
	scrollBy(delta: number, height: number, measure: Measure): boolean;
	/** Where the viewport starts for a viewport `height` rows tall; normalizes a stale position. */
	window(height: number, measure: Measure): ViewWindow;
}
```

删掉 `offset()`、`scrollUp()`、`scrollDown()`（只有 `chat.ts` 和测试在用）。

规则（设计“目标一”的 1、2、5、7、8、9）：
- 位置是“跟随底部”，或者“停在 `{ key, line }`”（正文区第一行是那条消息的第几行，从 0 起）。
- `window()`：
  - 跟随底部时，最后一条消息的最后一行在最底一行；总行数不满 `height` 时返回 `{ first: 0, skip: 0 }`，由调用方在上面补空行。
  - 停在某处时，返回那条消息的下标，`skip = min(line, measure(first) - 1)`。
  - 记住的 key 已经不在时间线上，就改成 `{ first: 0, skip: 0 }`。
  - 从停的位置到末尾的总行数 ≤ `height` 时，切回跟随底部（`unseenBelow` 清零），返回跟随底部的结果。
- `scrollBy()`：
  - 往上：跟随底部且总行数 ≤ `height` 时，不离开底部，直接返回 true。否则先把当前画面定为停的位置，再往上移；移到最早那条的第 0 行还有剩余时返回 true。
  - 往下：跟随底部时什么都不做；停在某处时往下移，移完如果从停的位置到末尾 ≤ `height`，就切回跟随底部。
- `add()`：停在某处时，排在“加之前最新那条”之后的新消息计入 `unseenBelow`；跟随底部时 `unseenBelow` 保持 0。

- [ ] **Step 1: 写失败的测试**

替换现有的 `Timeline counts new entries below while scrolled up and clears at the bottom`；`Timeline drops the oldest entries past its limit` 里关于 `scrollUp`、`offset` 的两行删掉（只留 key 列表的断言）。测试里用 `const lines = (n: number) => () => n` 之类的固定行数作 `measure`。

```ts
test("Timeline follows the bottom and a long entry can be read from its first line", () => {
	const t = new Timeline();
	t.add([entry(1), entry(2)]);
	const m = (i: number) => (i === 1 ? 20 : 3); // entry 2 is 20 lines tall
	assert.deepEqual(t.window(6, m), { first: 1, skip: 14 });
	assert.equal(t.scrollBy(-14, 6, m), false);
	assert.deepEqual(t.window(6, m), { first: 1, skip: 0 });
	assert.equal(t.scrollBy(-3, 6, m), false);
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
	assert.equal(t.scrollBy(-1, 6, m), true);
	assert.deepEqual(t.window(6, m), { first: 0, skip: 0 });
});

test("a scrolled view stays put when entries arrive above or below", () => {
	const t = new Timeline();
	t.add([entry(10), entry(11), entry(12), entry(13)]);
	const m = () => 3;
	t.scrollBy(-1, 6, m);
	assert.deepEqual(t.window(6, m), { first: 1, skip: 2 });
	t.add([entry(14), entry(15)]);
	t.add([entry(1)]); // older, lands at index 0
	const w = t.window(6, m);
	assert.equal(t.entries()[w.first].key, "l:11");
	assert.equal(w.skip, 2);
	assert.equal(t.unseenBelow(), 2);
	assert.equal(t.atBottom(), false);
});

test("scrolling down to the last line follows the bottom again and clears unseen", () => {
	// 4 entries × 3 lines, height 6: scroll up 4, add one, scroll down 100 → atBottom, unseenBelow 0,
	// window equals the following window of 5 entries ({ first: 3, skip: 0 }).
});

test("a timeline shorter than the viewport reports the top without leaving the bottom", () => {
	// one entry of 2 lines, height 6: scrollBy(-1) === true, atBottom() === true, unseenBelow() === 0.
});

test("the anchor line is clamped when its entry gets shorter", () => {
	// 3 entries; stop at { entry 0, line 5 } with measure 10; window with measure 3 → { first: 0, skip: 2 }.
});

test("a stopped view whose entry fell off the timeline restarts at the oldest entry", () => {
	// new Timeline({ max: 3 }); entries 1..3 of 5 lines, height 4; scroll up to entry 1 (oldest);
	// add entries 4,5 → entry 1 dropped; window → { first: 0, skip: 0 } and atBottom() === false.
});

test("a stopped view switches to following when what is left below fits", () => {
	// stop somewhere with measure 10; window with measure 1 and height 6 → atBottom() === true.
});
```

只给出注释的测试，按注释写成完整的断言。

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/timeline.test.ts`
Expected: 新测试 FAIL（`scrollBy` / `window` is not a function）

- [ ] **Step 3: 在 `timeline.ts` 里实现上面的接口和规则**

位置用一个字段表示：`private pos: { key: string; line: number } | undefined`（undefined = 跟随底部）。按 key 找下标时线性扫描就够了（最多 3000 条）。

- [ ] **Step 4: 跑测试，确认通过**

Run: `cd intercom && node --test test/timeline.test.ts`
Expected: PASS。`chat.ts` 这时还在用旧接口，Task 2 再改；单测不加载 `chat.ts`，不受影响。

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/timeline.ts intercom/test/timeline.test.ts
git commit -m "intercom: the chat timeline remembers its place by line, so a long message can be read from its start"
```

---

### Task 2: 聊天窗口接滚轮、按行翻页

**Files:**
- Modify: `intercom/extensions/intercom/chat.ts`（`ChatView`、`HELP`）
- Modify: `intercom/README.md`（“聊天窗口 · 按键”表，以及“人工验证清单”里关于翻页的条目）
- Test: `intercom/test/integration.mjs`（两个 `chat:` 冒烟测试）

**Interfaces:**
- Consumes: Task 1 的 `Timeline.scrollBy`、`Timeline.window`、`Timeline.atBottom`、`Timeline.toBottom`、`Timeline.unseenBelow`、`Measure`、`ViewWindow`；pi-tui 的 `TuiMouseEvent`、`TuiMouseEventResult` 类型。
- Produces: 无（终端行为）。

- [ ] **Step 1: 写失败的冒烟测试**

在 `integration.mjs` 加两个测试，用 `script(1)` 给 pi 一个真终端：

- 准备：在 `workdir()` 里用 `groups.ts` 的 `ensureGroup` + `writeGroupMessage` 往 `#design` 写 5 条短消息（`SHORT-1`…`SHORT-5`），最后写一条 60 行的长消息：第一行 `TOP-OF-LONG`，最后一行 `END-OF-LONG`。
- 启动：`spawn("script", ["-qfec", "stty rows 24 cols 100; exec pi --no-session --intercom-chat <和 startPi 一样的 --offline --no-mcp --agent-dir … -e EXTENSION 参数>", outFile], { cwd, env: { ...baseEnv(), TERM: "xterm-256color" }, stdio: ["pipe", "ignore", "ignore"] })`。
- 等 `outFile` 里出现 `END-OF-LONG`，并断言此时还没有 `TOP-OF-LONG`。

```js
test("chat: the mouse wheel scrolls to the start of a post taller than the window", async () => {
	// write "\x1b[<64;10;5M" (wheel up) 30 times, 20 ms apart, then 10 more (the top is hit and older() runs);
	// eventually outFile has TOP-OF-LONG (5 s); then "\x03" and the process exits within 5 s.
});

test("chat: PgUp pages to the start of a post taller than the window", async () => {
	// write "\x1b[5~" 4 times, 100 ms apart; eventually TOP-OF-LONG (5 s); "\x03"; exits within 5 s.
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test --test-name-pattern="^chat: (the mouse wheel|PgUp pages)" test/integration.mjs`
Expected: 两个都 FAIL，等 `TOP-OF-LONG` 超时（滚轮滚的是 pi 自己的记录；PgUp 按条翻，长消息的开头翻不到）。

- [ ] **Step 3: 改 `ChatView`**

- 删掉 `shownEntries`、`topShown`、`page()`，以及 `body()` 开头那个“滚过头就往下挪”的循环。
- 新字段 `private bodyRows = 1`（上一次画的时候，正文区能放消息的行数，不含 `↓` 那一行），`private olderQuietUntil = 0`。
- `body(width, height)`：`rows = atBottom ? height : height - 1`；`measure = (i) => this.blockOf(entries, i, width).length`；`timeline.window(rows, measure)`。如果这次调用把位置切回了跟随底部，就用整个 `height` 重算。从 `first` 那条的第 `skip` 行开始往下取 `rows` 行，不满时在上面补空行。停在某处时末尾加上现有的 `↓` 行。记下 `bodyRows = rows`。
- `private scroll(delta: number): void`：调用 `timeline.scrollBy(delta, this.bodyRows, measure)`，返回 true 时调用 `topHit()`。这里的 `measure` 用上一次 render 的宽度（`cacheWidth`）。
- `private topHit(): void`：`loadingOlder` 时什么都不做；`Date.now() < olderQuietUntil` 时只保留现有的提示；否则 `void this.older()`。
- `older()`：结果是 0 条或 `"full"` 时，设 `olderQuietUntil = Date.now() + 2000`。加载成功的提示改成 `已加载更早的 ${added} 条，继续往上翻可以看到`。
- 按键：PgUp → `scroll(-Math.max(1, this.bodyRows - 2))`；PgDn → `scroll(Math.max(1, this.bodyRows - 2))`。
- `handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined`：不是 `wheel` 或 `wheelDelta` 为 0 时返回 `undefined`；否则清掉 `notice`（和按键一样）、`scroll(event.wheelDelta)`、返回 `{ handled: true }`。时间线是空的时候也返回 `{ handled: true }`，不让滚轮漏到 pi 的记录上。
- `HELP` 改成：`Enter 发送 · Shift+Enter 换行 · Tab 切换对象（输入 @ 时补全名字）· 滚轮 / PgUp / PgDn 翻看 · Ctrl+C 退出`。

- [ ] **Step 4: 跑测试，确认通过**

Run: `cd intercom && node --test --test-name-pattern="^chat: (the mouse wheel|PgUp pages)" test/integration.mjs`（跑 3 遍）
Expected: 两个测试 3 遍都 PASS

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 全部 PASS

- [ ] **Step 5: 改 README**

按键表里的 `PgUp` / `PgDn` 那一行改成两行：
- `滚轮`：按行滚动；滚到最上面还往上滚，就加载更早的消息；
- `PgUp` / `PgDn`：一次翻一屏少两行；在最上面按 PgUp 也会加载更早的消息。

再加一句：往上翻着看的时候来了新消息，画面不动，底部显示 `↓ N 条新消息`；滚回最底下以后恢复跟随最新消息。人工验证清单里关于翻页的条目改成同样的说法。

- [ ] **Step 6: Commit**

```bash
git add intercom/extensions/intercom/chat.ts intercom/test/integration.mjs intercom/README.md
git commit -m "intercom: the chat window scrolls with the mouse wheel and pages by line"
```

---

### Task 3: 会话用 `intercom rename` 自己改名

**Files:**
- Modify: `intercom/extensions/intercom/peers.ts`（新增 `checkName`、`NAME_MAX`、`ALL_WORDS`）
- Modify: `intercom/extensions/intercom/usermsg.ts`（`ALL_WORDS` 改为从 `peers.ts` import，删掉本地定义）
- Modify: `intercom/extensions/intercom/index.ts`（`ToolParams`、工具 schema 和说明、`runTool`、`before_agent_start`）
- Modify: `intercom/README.md`
- Test: `intercom/test/peers.test.ts`、`intercom/test/integration.mjs`

**Interfaces:**
- Consumes: `peers.ts` 现有的 `Peer`、`idMatches`、`shortId`、`displayName`；`index.ts` 现有的 `refreshPeers`、`writeReg`、`notify`、`currentName`、`refreshStatus`、`result`。
- Produces:

```ts
// peers.ts
export const NAME_MAX = 32;
export const ALL_WORDS = ["所有人", "all", "everyone"];
/** A name this session may take: trimmed, or why not. `selfId` is excluded from every comparison. */
export function checkName(input: string, peers: Peer[], selfId: string): { ok: true; name: string } | { ok: false; error: string };
```

`checkName` 依次检查，第一条不过就返回对应的英文错误：
1. 去掉首尾空白后为空 → 说名字不能为空。
2. 含空白（`/\s/`）或控制字符（`/\p{Cc}/u`）→ 说不能有空格或控制字符。
3. 超过 `NAME_MAX` 个码点 → 错误里写出 32。
4. 以 `#` 或 `@` 开头 → 说明原因。
5. 是保留名（不区分大小写：`全体`、`你`、`user`、`ALL_WORDS`）→ 说是保留名。
6. 另一个 `state !== "exited"` 的会话已经叫这个名字（不区分大小写）→ `"<name>" is already the name of session <它的短 id>`。
7. `idMatches(另一个会话的 id, name)` 对任何状态的会话成立 → 说会和那个会话的 id 混淆。

- [ ] **Step 1: 写失败的单测（`peers.test.ts`）**

```ts
test("checkName trims and accepts a short role name", () => {
	assert.deepEqual(checkName("  reviewer ", [], "me"), { ok: true, name: "reviewer" });
	assert.deepEqual(checkName("小明".repeat(16), [], "me"), { ok: true, name: "小明".repeat(16) });
});

test("checkName refuses empty, spaced, control, overlong, #/@ and reserved names", () => {
	for (const bad of ["", "   ", "two words", "a\tb", "x\u0007", "a".repeat(33), "#design", "@bob", "全体", "ALL", "Everyone", "所有人", "user", "你"]) {
		assert.equal(checkName(bad, [], "me").ok, false, bad);
	}
	const long = checkName("a".repeat(33), [], "me");
	assert.ok(!long.ok && /32/.test(long.error));
});

test("checkName refuses another running session's name, but not an exited one's", () => {
	// peer("id-b", "bob", "online") and "silent": checkName("Bob", …) fails, and the error names shortId("id-b");
	// peer("id-b", "bob", "exited"): ok.
});

test("checkName accepts the session's own name in another case", () => {
	// peers [peer("me", "Reviewer")], selfId "me": checkName("reviewer", …) → { ok: true, name: "reviewer" }.
});

test("checkName refuses a name that addresses another session by id", () => {
	// other id "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001" (state exited): "ffff0001" and "0193" fail; "abc" is ok.
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/peers.test.ts`
Expected: FAIL（`checkName` 没有导出）

- [ ] **Step 3: 在 `peers.ts` 里实现 `checkName`，`usermsg.ts` 改为 import `ALL_WORDS`**

- [ ] **Step 4: 跑单测，确认通过**

Run: `cd intercom && node --test test/*.test.ts`
Expected: 全部 PASS（`usermsg.test.ts` 的 @all 测试也要通过）

- [ ] **Step 5: 写失败的集成测试**

`SCRIPT` 里加两条：`RENAME_REVIEWER: ["intercom", { action: "rename", name: "reviewer" }]`，`RENAME_TO_B: ["intercom", { action: "rename", name: "B" }]`。

```js
test("rename: a session renames itself and the others see the new name", async () => {
	// a = session(cwd, "a"), b = session(cwd, "b"); waitUntilListed(a, "b").
	// a.prompt("RENAME_TO_B now") → last intercom tool result isError, text matches /already/;
	//   registrationOf(cwd, a.pid).name is still "a".
	// a.prompt("RENAME_REVIEWER now") → not isError, text matches /reviewer/;
	//   eventually registrationOf(cwd, a.pid).name === "reviewer"; waitUntilListed(b, "reviewer").
});

test("rename: the system prompt tells a session its intercom name", async () => {
	// a = startPi unnamed; a.prompt("hello") → a request whose `all` includes "has no intercom name yet".
	// a.prompt("RENAME_REVIEWER now"); a.prompt("hello again") → a later request whose `all` includes 'named "reviewer"'.
});
```

Run: `cd intercom && node --test --test-name-pattern="^rename:" test/integration.mjs`
Expected: FAIL（`rename` 不是合法的 action；系统提示里没有这段文字）

- [ ] **Step 6: 改 `index.ts`**

- `ToolParams.action` 加 `"rename"`，加 `name?: string`。
- schema：`StringEnum` 加 `"rename"`；action 说明加 `rename: give this session a new name (others still reach it by id).`；新参数：
  `name: Type.Optional(Type.String({ description: "New name for rename: a short role name such as planner or reviewer, no spaces, at most 32 characters." }))`。
- 工具 `description` 加一句：`rename: give this session a short name for its role.`
- `promptGuidelines` 加两条：
  - `When you learn this session's role or task, or it changes, rename the session with intercom rename to a short role name (e.g. planner, reviewer, sim-runner), before working with other sessions.`
  - `Rename only when the role changes, not every turn and not to reword the same role.`
- `runTool`：在“需要 message”的检查**之前**处理 `rename`：
  1. `await refreshPeers(s)`，然后 `checkName(params.name ?? "", s.tracker.peers(), s.selfId)`，不过就返回错误结果。
  2. 和 `currentName(s.pi)` 完全相同时，返回 `This session is already named <name>.`，不算错误。
  3. 否则依次调用 `s.pi.setSessionName(name)`、`await writeReg(s.session, { name })`、`notify(s.ctx, \`session renamed: ${old ?? shortId(s.selfId)} → ${name}\`)`、`refreshStatus(s)`。
  4. 返回 `Renamed this session to <name>. Other sessions see the new name at their next scan; they still reach it by id.`，details 是 `{ action, name, previous: old ?? null }`。
- `before_agent_start`：在 `messageType` 判断**之前**（所以被消息叫醒的轮次也有），`session.current` 在运行时，设置 `event.systemPromptOptions.sections = { ...(event.systemPromptOptions.sections ?? {}), intercom: text }`：
  - 有名字：`This session is named "<name>" in intercom (id <shortId>). Rename it with intercom rename when your role changes.`
  - 没名字：`This session has no intercom name yet; other sessions see it as <shortId>. Once you know your role or task, give it a short name with intercom rename.`

- [ ] **Step 7: 跑测试，确认通过**

Run: `cd intercom && node --test --test-name-pattern="^rename:" test/integration.mjs`（跑 3 遍）
Expected: 3 遍都 PASS

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 全部 PASS

- [ ] **Step 8: 改 README**

- 工具表加一行：`rename` ｜ 给本会话改名（简短的角色名，不能有空格，最多 32 个字符；不能和别的在运行的会话重名，不能用保留名，也不能和别的会话的 id 开头或结尾混淆）｜ `name`。
- “会话身份与 resume”的**名字**一条后面补充：会话会在知道自己的角色、或角色变了的时候，用 `intercom rename` 自己改名，用户起的名字也可能被改掉；会话之间靠 id 找人，名字只是给人看的标签；已经发出的旧消息还显示发送时的名字。
- 最后一段（“开头就各自 `/intercom name`”）改成：会话会自己起名；想固定名字时，仍然可以 `/intercom name`。

- [ ] **Step 9: Commit**

```bash
git add intercom/extensions/intercom/peers.ts intercom/extensions/intercom/usermsg.ts intercom/extensions/intercom/index.ts intercom/test/peers.test.ts intercom/test/integration.mjs intercom/README.md
git commit -m "intercom: a session names itself with intercom rename and is told its name each turn"
```
