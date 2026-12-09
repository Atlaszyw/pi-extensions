# intercom 聊天窗口：每个组一个标签页 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 聊天窗口顶栏下面加一行标签 `[大厅] [#alpha] [#beta 3]`，每个组一个群聊，各有自己的时间线、滚动位置、未读数和发送对象。

**Architecture:** 归类和多页时间线放进新的纯 node 模块 `tabs.ts`：`Entry` 带上来源（帖子的组、副本的收发 id），`tabOf` 按当前名单和注册里的接班记录算出它属于哪一页，`TabbedTimeline` 给每页一个 `Timeline`，名单变了就重新归类。`Feed` 从 `chat.ts` 搬到纯 node 的 `feed.ts`，好写单测；它把读到的条目交给 `TabbedTimeline`，往上翻按页读。`chat.ts` 只画标签行、处理点击，其余按当前页取数据。

**Tech Stack:** TypeScript（pi 直接加载，node 的类型剥离）、`node:test`、pi-tui（`visibleWidth`、`TuiMouseEvent`）。

**Spec:** `docs/superpowers/specs/2026-12-09-intercom-group-tabs-design.md`

## Global Constraints

- `tabs.ts`、`feed.ts`、`timeline.ts` 不 import pi 的包；只有 `chat.ts`、`index.ts` import pi。
- 不改会话一端：`index.ts`、`store.ts`、`groupchat.ts`、`usermsg.ts` 的发送逻辑、文件格式、名单规则都不动。
- 标签页的 key：大厅是 `"lobby"`，组是 `` `#${group}` ``（组名只有小写字母、数字、`-`、`_`，不会和 `lobby` 撞）。
- 标签文字：`[大厅]`、`[#alpha]`、有未读时 `[#alpha 3]`，超过 99 写 `[#alpha 99+]`；标签之间空两格，从第 0 列开始；放不下就折行。
- 每页最多 3000 条（`TIMELINE_MAX`），往上翻一次最多读 300 条（`PAGE`）。
- 提示文字：`#alpha 已解散，回到大厅`、`已加载更早的 N 条，继续往上翻可以看到`、`这一批里没有这一页的更早消息，继续往上翻再找`、`没有更早的消息了`、`时间线已有 3000 条，不再往前加载`。
- 不加任何快捷键；点标签是唯一新增的操作。
- 测试命令：`cd intercom && node --test test/*.test.ts`；窗口相关的集成测试 `cd intercom && node --test --test-name-pattern "chat:" test/integration.mjs`。
- 提交信息：`intercom: <一句话说用户看到的变化>`，只提交 intercom 下的文件和本计划。

## Review Focus

1. **用户往上翻着看某个组时名单变了**（别的窗口建组、组员接班后窗口折叠名单）：画面不跳，被移进来的旧消息不算 `↓ N 条新消息`。→ Task 2 的单测 `replace keeps the reader's place and counts nothing new`。
2. **组员 `/new` 接班、窗口把名单里的旧 id 折成新 id 之后**：旧会话以前的往来仍在组页；旧会话 resume 回来后新发的在大厅。→ Task 1 的单测 `a copy from before a takeover follows the seat; one from after stays with the old session`，名单里只有新 id（模拟折叠后）。
3. **正在看的组被解散**（在这里或在别的窗口）：回到大厅并提示；组面板开着时也一样。→ Task 2 的单测 `the tab on screen closing falls back to the lobby`；Task 5 的接线把提示写出来。
4. **窄终端、组多**：标签折成两行，组面板的行和可点区域跟着下移，点击不会错位。→ Task 3 的单测 `tabs wrap and a label wider than the screen gets a row of its own`；Task 5 的面板区域从 `bodyTop` 算起，集成测试的坐标按一行标签更新。
5. **发出消息之后切到别的页**：投递结果那一行只在发出它的那一页显示，不跑到别的页。→ Task 5 的 `Note` 带 `tab`，`blockOf` 只取当前页的 note；集成测试 `chat: each group is its own tab` 里检查。

---

### Task 1: 每条消息归到哪一页（`tabs.ts` 的归类部分）

**Files:**
- Create: `intercom/extensions/intercom/tabs.ts`
- Modify: `intercom/extensions/intercom/timeline.ts`（`Entry` 加 `source`；`entryFromPost`、`entryFromLog` 填它）
- Test: `intercom/test/tabs.test.ts`（新建）；`intercom/test/timeline.test.ts`（`entry()` 辅助函数和第一个用例的 `deepEqual` 补上 `source`）

**Interfaces:**
- Produces:

```ts
// timeline.ts
export type EntrySource = { kind: "post"; group: string } | { kind: "log"; from?: string; to: string };
export interface Entry { /* 现有字段 */ source: EntrySource }
// entryFromLog: from = msg.from.id，用户（"user"）时不写；to = msg.to（"*" 或会话 id）

// tabs.ts
export type TabKey = "lobby" | `#${string}`;
export const LOBBY: TabKey;
export function groupTab(group: string): TabKey;
/** UUIDv7 开头 48 位的毫秒时间；不是 v7 时 undefined。 */
export function uuidV7Ms(id: string): number | undefined;
export interface Seats {
	groups: readonly string[];                    // 名单里的组，按名字
	groupOf: ReadonlyMap<string, string>;         // 解析后的会话 id → 组
	takeovers: ReadonlyMap<string, { id: string; atMs: number }>; // 旧 id → 接班者
}
export function seatsFrom(resolved: ResolvedRoster, peers: Peer[]): Seats;
export function seatsKey(seats: Seats): string; // 相等 ⇔ 归类结果相同
export function tabOf(entry: Entry, seats: Seats): TabKey | undefined; // undefined：名单里没有的组的帖子
```

- [ ] **Step 1: 写失败的单测**（`tabs.test.ts`，id 用真的 UUIDv7 形状，例如 `0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001`；接班时刻取接班者 id 的时间）

```ts
test("uuidV7Ms reads the time of a v7 id and nothing else", ...)
	// uuidV7Ms("0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001") === 0x0193aaaabbbb；v4 id、"user"、"" → undefined
test("a post goes to its group's tab, and nowhere when the group is not in the roster", ...)
test("a copy between two members of one group is on that group's tab", ...)
	// a→b（同在 alpha）、用户→a、leader 的 control → "#alpha"
test("broadcasts, cross-group copies and sessions in no group are in the lobby", ...)
	// to "*"（用户或会话发的）→ LOBBY；a(alpha)→c(beta) → LOBBY；a→x（不在组里）→ LOBBY；用户→x → LOBBY
test("a copy from before a takeover follows the seat; one from after stays with the old session", ...)
	// 名单 alpha 只有 Y（模拟折叠后）；Y 的注册 predecessor = X。sentAt < uuidV7Ms(Y) 的 X→leader 副本 → "#alpha"；
	// sentAt 晚于它的用户→X 副本 → LOBBY。X 的注册只带 successor = Y（没有 Y 的注册）时结果相同。
test("takeover chains are followed and an id without a time is always followed", ...)
	// X→Y→Z 两跳；接班者 id 不是 v7 时 atMs = Infinity
test("seatsKey changes exactly when routing could change", ...)
	// 成员、组、接班记录任一变化 → 不同；同样的内容不同顺序 → 相同
```

- [ ] **Step 2:** `cd intercom && node --test test/tabs.test.ts test/timeline.test.ts` — Expected: FAIL（`tabs.ts` 不存在；`source` 缺失）。
- [ ] **Step 3: 实现。** `seatsFrom`：`groupOf` 来自 `resolved.groups` 的 members；`takeovers` 来自每个注册的 `predecessor`（`pred.id → reg.id`）和 `successor`（`reg.id → succ.id`），一个旧 id 有几个接班者时取 id 最大的；`atMs = uuidV7Ms(接班者) ?? Infinity`。`tabOf` 对副本：`to === "*"` → 大厅；否则参与者 = [from（有时）, to]，每个按 `sentAt < atMs` 沿接班链走（最多 8 跳，防环），都落在同一组 G 才是 `#G`。
- [ ] **Step 4:** 同 Step 2 的命令 — Expected: PASS；再跑 `node --test test/*.test.ts` 全绿。
- [ ] **Step 5:** `git commit -m "intercom: the chat window knows which group each message belongs to"`

### Task 2: 多页时间线（`Timeline.replace` 和 `TabbedTimeline`）

**Files:**
- Modify: `intercom/extensions/intercom/timeline.ts`（加 `replace`）、`intercom/extensions/intercom/tabs.ts`（加 `TabbedTimeline`）
- Test: `intercom/test/timeline.test.ts`、`intercom/test/tabs.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `TabKey`、`LOBBY`、`groupTab`、`Seats`、`seatsKey`、`tabOf`。
- Produces:

```ts
// timeline.ts
class Timeline { /* 现有 */ replace(entries: Entry[]): void }
// tabs.ts
export class TabbedTimeline {
	constructor(opts?: { max?: number });                 // 每页上限，默认 3000
	setSeats(seats: Seats): void;                          // seatsKey 变了才重新归类
	add(entries: Entry[], opts: { unread: boolean }): Map<TabKey, number>; // 每页新加了几条
	tabs(): TabKey[];                                      // LOBBY，然后各组按名字
	has(tab: TabKey): boolean;
	timeline(tab: TabKey): Timeline;                       // 不存在的页给一个空的
	unread(tab: TabKey): number;
	current(): TabKey;
	show(tab: TabKey): void;                               // 切过去，清它的未读
}
```

- [ ] **Step 1: 写失败的单测**

```ts
// timeline.test.ts
test("replace keeps the reader's place and counts nothing new", ...)
	// 停在第 5 条第 1 行；replace 进来一些更早、更晚的条目（第 5 条还在）：window() 仍从第 5 条第 1 行开始，unseenBelow() 不变
test("replace moves a reader whose entry left to the next entry still there", ...)
	// 停着的那条被移走 → 停到它后面第一条还在的那条的第 0 行；后面没有了 → 跟随底部
// tabs.test.ts
test("entries land on their tabs and only news on other tabs counts as unread", ...)
	// add(..., {unread:false}) 不计；之后 add(..., {unread:true})：当前页不计、用户自己发的（fromUser）不计、其他页计
test("show switches the tab and clears its unread", ...)
test("new seats move entries between tabs without unread", ...)
	// 建组：a↔b 的旧副本从大厅移进 #alpha，unread 都是 0；解散：移回大厅，#alpha 的帖子没了
test("the tab on screen closing falls back to the lobby", ...)
	// show("#alpha")；setSeats 去掉 alpha → current() === LOBBY，has("#alpha") === false
test("each tab keeps at most max entries", ...)
```

- [ ] **Step 2:** `cd intercom && node --test test/timeline.test.ts test/tabs.test.ts` — Expected: FAIL（`replace`、`TabbedTimeline` 不存在）。
- [ ] **Step 3: 实现。** `replace` 去重、排序、截到上限，按规则重新定位，不动 `unseen`。`TabbedTimeline` 存最后一次的 `Seats`；`setSeats` 在 key 变了时把所有页的条目收拢、按新 seats 重新分页，每页用 `replace`；消失的页丢掉条目和未读；当前页消失时 `current` 变成 `LOBBY`。没调用过 `setSeats` 时 seats 为空（只有大厅）。
- [ ] **Step 4:** 同 Step 2 — Expected: PASS；全部单测绿。
- [ ] **Step 5:** `git commit -m "intercom: one timeline per group in the chat window, with unread counts"`

### Task 3: 每页的发送对象和标签行排版

**Files:**
- Modify: `intercom/extensions/intercom/timeline.ts`（`targetsFor` 改签名）、`intercom/extensions/intercom/tabs.ts`（`tabLabel`、`layoutTabs`）
- Test: `intercom/test/timeline.test.ts`（改写两个 `targetsFor` 用例）、`intercom/test/tabs.test.ts`

**Interfaces:**
- Produces:

```ts
// timeline.ts
export function targetsFor(tab: TabKey, members: GroupMembers, peers: Peer[], replaced?: ReadonlySet<string>): { label: string; target: Target }[];
// tabs.ts
export function tabLabel(tab: TabKey, unread: number): string;  // "[大厅]" "[#alpha]" "[#alpha 3]" "[#alpha 99+]"
export function layoutTabs(labels: string[], width: number, measure: (s: string) => number): number[][]; // 每行放哪几个标签（下标）
```

- [ ] **Step 1: 写失败的单测**

```ts
test("the lobby offers 全体 and the running sessions in no group", ...)
	// ["全体", 不在任何组、online、没被接替的会话按名字]；组员、silent、exited 都不在
test("a group tab offers the group and its running members", ...)
	// ["#alpha", alpha 里 online 的成员按名字]；别组的、不在组的、被接替的都不在
test("tab labels show unread counts up to 99+", ...)
test("tabs wrap and a label wider than the screen gets a row of its own", ...)
	// 宽 20：["[大厅]","[#alpha]","[#beta 3]"] → [[0,1],[2]]；用中文组名的 measure 按显示宽度算
```

- [ ] **Step 2:** `cd intercom && node --test test/timeline.test.ts test/tabs.test.ts` — Expected: FAIL。
- [ ] **Step 3: 实现。** `layoutTabs` 贪心装行，标签间空两格。
- [ ] **Step 4:** 同 Step 2 — Expected: PASS。`chat.ts` 此时还用旧签名，下一个任务改；全部单测绿。
- [ ] **Step 5:** `git commit -m "intercom: each chat tab offers its own send targets"`

### Task 4: `Feed` 搬到 `feed.ts`，按页读

**Files:**
- Create: `intercom/extensions/intercom/feed.ts`（`Feed` 类和它的常量从 `chat.ts` 搬过来）
- Modify: `intercom/extensions/intercom/chat.ts`（import `Feed`；改用 `feed.tabs`、`feed.loadOlder(tab)`、新的 `targetsFor`，让窗口在下一个任务之前也能跑：暂时一直显示 `feed.tabs.current()` 那页）
- Test: `intercom/test/feed.test.ts`（新建；临时目录的做法照 `test/usermsg.test.ts` 的 `tmp()`，帖子用 `writeGroupMessage`，副本用 `writeLogCopy`，名单用 `saveRoster`）

**Interfaces:**
- Consumes: Task 1–3 的全部。
- Produces（Task 5 使用）：

```ts
export const TIMELINE_MAX = 3000;
export class Feed {
	readonly tabs: TabbedTimeline;
	readonly tracker: PeerTracker;
	readonly roster: RosterCache;
	holdFold: boolean;
	loaded: boolean;
	constructor(root: string, tracker: PeerTracker);
	serial<T>(fn: () => Promise<T>): Promise<T>;
	groups(): string[];
	resolved(): ResolvedRoster;
	members(): GroupMembers;
	refresh(nowMs?: number): Promise<void>;
	/** read：这次读了几个文件；here：其中落在这一页的条数。这一页已满时 "full"。 */
	loadOlder(tab: TabKey): Promise<{ read: number; here: number } | "full">;
}
```

- [ ] **Step 1: 写失败的单测**

```ts
test("refresh puts each group's posts and its members' copies on the group's tab", ...)
test("only entries that arrive after the first refresh count as unread", ...)
test("a group that leaves the roster takes its posts along; its members' copies go back to the lobby", ...)
	// 窗口忘掉这个组读过什么：同名的组再回到名单时，磁盘上还在的帖子重新读进来，出现在新的 #alpha 页
test("loadOlder on a group tab reads that group's older posts and log copies", ...)
	// 300 条以前的帖子：here > 0；大厅的 loadOlder 只读 log/，不碰组的帖子
test("loadOlder reports a batch with nothing for this tab apart from no more files", ...)
	// log/ 里只有大厅的旧副本时，组页 loadOlder → { read > 0, here: 0 }；读完之后 → { read: 0, here: 0 }
```

- [ ] **Step 2:** `cd intercom && node --test test/feed.test.ts` — Expected: FAIL（`feed.ts` 不存在）。
- [ ] **Step 3: 实现。** `refresh`：扫注册、折叠名单之后 `tabs.setSeats(seatsFrom(this.resolved(), peers))`；名单里消失的组，删掉它的 `seen` 键、floor 和 `groupKeys`；读到的条目 `tabs.add(entries, { unread: this.loaded })`。`loadOlder(tab)`：这一页已满 → `"full"`；来源是 `log/`，组页再加这个组的帖子目录；其余照现有算法（各来源最新的 `min(PAGE, 剩余空间)` 条，floor 下移）；`here` 是 `add` 返回值里这一页的数。
- [ ] **Step 4:** `cd intercom && node --test test/*.test.ts` — Expected: PASS。再跑 `node --test --test-name-pattern "chat:" test/integration.mjs`：两个长帖子用例此时会失败（窗口停在大厅，帖子在 #design），其余通过；下一个任务修好它们。
- [ ] **Step 5:** `git commit -m "intercom: the chat window reads each tab's older messages on its own"`

### Task 5: 窗口里的标签行和每页的状态（`chat.ts`）

**Files:**
- Modify: `intercom/extensions/intercom/chat.ts`
- Test: `intercom/test/integration.mjs`（新用例；现有点面板的用例的行坐标 +1；两个长帖子用例先点 `[#design]`）

**Interfaces:**
- Consumes: Task 4 的 `Feed`；Task 3 的 `tabLabel`、`layoutTabs`、`targetsFor`；`hits.ts` 的 `lineHits`、`hitAt`。
- Produces: `WindowClick` 加 `{ kind: "tab"; tab: TabKey }`；`Note` 加 `tab: TabKey`。

- [ ] **Step 1: 写失败的集成测试**（照 `chatInTerminal` 和现有 `click(col,row)` 的写法）

```js
test("chat: each group is its own tab", ...)
	// 名单 alpha、beta（假 id），各写一条帖子 ALPHA-POST、BETA-POST；打开窗口，等到 "[#alpha]" 出现：
	// 屏幕上没有 ALPHA-POST、BETA-POST（停在大厅）。点 [#alpha]（第 2 行，第 10 列）→ 出现 ALPHA-POST 和 "发给: [#alpha]"；
	// 这时再写一条 BETA-NEW 到 beta → 出现 "[#beta 1]"；整个过程屏幕上从没出现 BETA-POST。
```

另外把 `chat: clicking [组] creates a group…`、`chat: [下一步] leaves a pasted draft…`、`chat: two quick clicks…` 里面板行的点击坐标各 +1 行；`openOnLongPost` 在等 `END-OF-LONG` 之前先点 `[#design]`（第 2 行，第 10 列）。

- [ ] **Step 2:** `cd intercom && node --test --test-name-pattern "chat:" test/integration.mjs` — Expected: 新用例和改过坐标的用例 FAIL（还没有标签行）。
- [ ] **Step 3: 实现。**
  - `render`：顶栏、标签行（`layoutTabs` 排，当前页加粗高亮，未读数醒目）、正文、提示、发送对象、输入框、帮助。标签行每段用 `lineHits` 记下 `{ kind: "tab" }` 区域；正文从 `bodyTop = 1 + 标签行数` 开始，`panelBody` 的行号也从它算。
  - 顶栏右边：组页列这个组 online 的成员，leader 前加 `★`；大厅照旧。
  - 点标签：面板开着先关；`feed.tabs.show(tab)`；清提示。
  - 正文、滚动、`measure`、`↓` 行、往上翻都用 `feed.tabs.timeline(当前页)`；`older()` 按页用 `loadOlder(tab)` 和第 5 节的提示；“碰到顶部 2 秒内不读盘”按页记。
  - 每页记住选中的对象（`Map<TabKey, …>`），默认是 `targetsFor` 的第一个；记住的不在列表里了就回到默认。`cycle`、`complete`、`pickerLine`、`submit` 都用当前页的列表。
  - `Note` 记下发出时的页；`blockOf` 只取当前页的 note。
  - 渲染时发现当前页被换成了大厅（原来的组没了），提示 `#alpha 已解散，回到大厅`。
  - `HELP` 加一句 `点标签切换群聊`。
- [ ] **Step 4:** 同 Step 2 — Expected: 全部 `chat:` 用例 PASS；`node --test test/*.test.ts` 全绿。
- [ ] **Step 5:** `git commit -m "intercom: the chat window shows one tab per group; click a tab to switch"`

### Task 6: README

**Files:**
- Modify: `intercom/README.md`（“聊天窗口”一节）

- [ ] **Step 1:** 改写：开头一句（不再是“同一条时间线”）；新增“标签页”小节（布局示意、归类规则含接班、未读、解散后回大厅）；“时间线里有什么”和“加载”按页说；按键表加“点标签”；“三种对象”说明大厅和组页各能发给谁；组面板的示意图加上标签行；人工验证清单加一条：建两个组，各自的消息只在自己的页里，另一个组来消息时标签出现未读数。
- [ ] **Step 2:** `cd intercom && node --test test/*.test.ts` — Expected: PASS（文档改动不影响测试，确认没误改代码）。
- [ ] **Step 3:** `git commit -m "intercom: README describes the chat window's group tabs"`
