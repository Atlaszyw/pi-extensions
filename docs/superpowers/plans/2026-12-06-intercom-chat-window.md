# intercom 聊天窗口 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `pi --no-session --intercom-chat` 打开一个全屏聊天窗口：一条时间线显示所有群消息和点对点消息，用户可以以“用户”身份发给全体、某个群或某个会话，消息马上送达并被当作用户指令。

**Architecture:** 纯 node 模块负责数据：`log.ts`（点对点副本）、`usermsg.ts`（用户消息的发送和 @ 解析）、`timeline.ts`（时间线的合并、滚动、选择器状态）。接收方改动集中在 `index.ts` 的 `deliver` 和 `format.ts` 的文字。`chat.ts` 是 pi-tui 组件，只做界面；`index.ts` 注册 `--intercom-chat` 参数，在聊天模式下不启动会话运行时，只打开窗口。

**Tech Stack:** TypeScript（node 直接运行 .ts，只用可擦除语法），`node --test`；`chat.ts` 和 `index.ts` 用 pi 自带的 `@earendil-works/pi-tui`（`Editor`/`Input`、`truncateToWidth`、`visibleWidth`、`wrapTextWithAnsi`、`matchesKey`）。

**Spec:** `docs/superpowers/specs/2026-12-06-intercom-chat-window-design.md`（下文写作“设计 §N”）。群聊的设计：`docs/superpowers/specs/2026-12-06-intercom-groups-design.md`。

## Global Constraints

- 不加 npm 依赖。`log.ts`、`usermsg.ts`、`timeline.ts`、`groups.ts`、`digest.ts`、`format.ts`、`store.ts` 不能 import pi 的包（单测用纯 node 跑，测试环境里解析不到 pi 的包）；`groupchat.ts` 只能 `import type`；只有 `index.ts` 和 `chat.ts` 可以 import pi 的包。
- 只用 node type stripping 支持的语法：不用 `enum`、`namespace`、构造函数参数属性；类型用 `import type`。
- 轮询、心跳、刷新路径上只用异步 fs。
- 根目录 `R = PI_INTERCOM_DIR ?? <cwd>/.pi/intercom`；新目录 `R/log/<YYYY-MM-DD>/` 权限 0700，文件 0600；写法：临时文件 `.tmp-*` → fsync → rename。
- key 的取法：`sentAt` 去掉 `-` `:` `.` + `-` + `safeId(id)`（与群帖子相同）；日期目录名取 `sentAt.slice(0, 10)`。
- 用户消息：`from = { id: "user", name: "user", host, job? }`，`kind: "send"`，`origin: "user"`，`audience` 为 `"all" | "group" | "direct"`；`group`、`groupKey` 只在 `audience: "group"` 时有；`mentions` 为规范化后的小写会话名，或 `["*"]`。
- 数值：`log/` 保留 7 天、`.tmp-*` 10 分钟；`log/` 副本写入上限 1000 ms；用户消息过时阈值 1 小时（3_600_000 ms）；正文上限：发给群 16384 字节，其余 65536 字节；窗口打开时加载 300 条，往前每次再加载 300 条；刷新沿用 `PI_INTERCOM_POLL_MS`（默认 2000）。
- 注册新增 `caps: ["user-msg", "log"]`；窗口把没有这两项的会话标为旧版（◌）。
- 新字段格式不对时丢掉字段，不拒绝整条消息或整份注册（与 `groups` 字段的处理一致）。
- agent 看到的文字用英文，按设计 §6 照抄；聊天窗口的界面文字用中文；README 用中文。
- 点对点和群聊现有的行为不变；已有测试必须全部照常通过。集成测试里已知会偶发失败的只有 "a peer that wakes an idle session too often is caught up, not stalled"。
- 在 git worktree `/home/main/Projects/pi-extensions-chat`（分支 `intercom-chat`）里工作，不碰主工作区里未提交的 dv-memory 改动。每个任务提交一次，只 `git add` 本任务的文件。

## Review Focus

1. **`log/` 副本写在卡住的 NFS 上**：发送最多多等 1 秒，副本失败不会让 `send` 报错。对应 Task 2 测试 `writeLogCopyBounded never throws and gives up after the limit`。
2. **旧版会话（注册里没有 `caps`）**：仍然算作接收对象，消息照发，只是标为旧版。对应 Task 3 测试 `recipientsFor keeps sessions without caps and marks them legacy`。
3. **会话名带正则特殊字符或中文**（`@a.b`、`@测试员`）：@ 按字面匹配，不出错、不误配。对应 Task 3 测试 `parseMentions matches names literally, including CJK and regex characters`。
4. **没有任何接收对象**（文件夹里没有会话，或群里没有成员）：什么都不写，返回“没有对象”。对应 Task 3 测试 `sendAsUser with no recipients writes nothing`。
5. **窗口所在机器的时钟比 agent 快**，用户消息的 `sentAt` 在接收方看来是“未来”：不算过时，照常叫醒。对应 Task 3 测试 `isStale treats future timestamps as fresh`。

---

### 开工前 [主会话，分派任务之前完成]

- [ ] 提交本计划，建 worktree，跑基线：

```bash
cd /home/main/Projects/pi-extensions
git add docs/superpowers/plans/2026-12-06-intercom-chat-window.md
git commit -m "docs: plan for the intercom chat window"
git worktree add ../pi-extensions-chat -b intercom-chat
cd ../pi-extensions-chat/intercom && node --test test/*.test.ts
```

Expected: 现有单测全部通过（基线）。

---

### Task 1：消息、注册、群帖子的新字段

**Files:**
- Modify: `intercom/extensions/intercom/store.ts`（`Message`、`validateMessage`、`Registration`、`validateRegistration`）
- Modify: `intercom/extensions/intercom/groups.ts`（`GroupMessage`、`validateGroupMessage`；抽出 `postKey`）
- Modify: `intercom/extensions/intercom/digest.ts`（`GroupBook.addMessage`）
- Test: `intercom/test/store.test.ts`、`intercom/test/groups.test.ts`、`intercom/test/digest.test.ts`（追加）

**Interfaces:**
- Produces:

```ts
// store.ts
export interface Message { /* 原有字段 */ origin?: "user"; audience?: "all" | "group" | "direct"; group?: string; groupKey?: string; mentions?: string[] }
export interface Registration { /* 原有字段 */ caps?: string[] }
// groups.ts
export interface GroupMessage { /* 原有字段 */ origin?: "user"; mentions?: string[] }
export function postKey(sentAt: string, id: string): string;   // groupKey(msg) 改为调用它
```

- [ ] **Step 1: 写失败的测试**

```ts
// store.test.ts
test("validateMessage keeps valid user-message fields and drops malformed ones", ...);
  // origin "user"、audience "group"、group "design"、groupKey "k"、mentions ["bob"] → 原样保留；
  // origin "admin" → 丢掉 origin；audience 3 → 丢掉；mentions ["ok", 1] → 丢掉；消息本身仍然有效
test("validateRegistration keeps a string-array caps field and drops a malformed one", ...);
// groups.test.ts
test("validateGroupMessage keeps origin user and mentions, drops malformed ones", ...);
test("postKey matches groupKey for the same sentAt and id", ...);
// digest.test.ts
test("a post with origin user never becomes unread", ...);   // addMessage 后 unread() 为空，toRead 不再列出它
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/store.test.ts test/groups.test.ts test/digest.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**（`validateMessage` 与 `validateRegistration` 按“丢字段不拒绝”的同一种写法；`audience` 只接受三个值，`origin` 只接受 `"user"`）

- [ ] **Step 4: 跑全部单测**

Run: `cd intercom && node --test test/*.test.ts`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/store.ts intercom/extensions/intercom/groups.ts intercom/extensions/intercom/digest.ts intercom/test/store.test.ts intercom/test/groups.test.ts intercom/test/digest.test.ts
git commit -m "intercom: messages, registrations and group posts can say they come from the user"
```

---

### Task 2：点对点副本 `log.ts`，以及发送路径和清理的接线

**Files:**
- Create: `intercom/extensions/intercom/log.ts`
- Modify: `intercom/extensions/intercom/index.ts`（`sendMessage` 写副本；注册写 `caps`）
- Modify: `intercom/extensions/intercom/groupchat.ts`（`cleanup` 里顺带清理 `log/`）
- Test: `intercom/test/log.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `postKey`、`Message`
- Produces:

```ts
export const LOG_LIMITS: { keepDays: 7; tmpMaxAgeMs: 600000; writeMs: 1000 };
export function logDay(sentAt: string): string;                                   // "2026-12-06"
export async function writeLogCopy(root: string, msg: Message): Promise<string>;  // 返回 key
export async function writeLogCopyBounded(root: string, msg: Message, ms?: number): Promise<{ ok: true; key: string } | { ok: false; error: string }>;
export async function listLogDays(root: string): Promise<string[]>;               // 只要匹配 /^\d{4}-\d{2}-\d{2}$/ 的目录，升序
export async function listLogKeys(root: string, day: string): Promise<string[]>;  // 升序；目录不存在为 []
export async function readLogMessage(root: string, day: string, key: string): Promise<Message | "missing" | "bad">; // 临时错误抛出
export async function cleanupLog(root: string, nowMs: number): Promise<void>;
```

- [ ] **Step 1: 写失败的测试**（`log.test.ts`，临时目录写法照抄 `groups.test.ts`）

```ts
test("writeLogCopy writes the message once under its UTC day, 0700/0600", ...);
  // sentAt "2026-12-06T23:59:59.999Z" → R/log/2026-12-06/<postKey>.json；读回 deepEqual
test("listLogDays and listLogKeys ignore dot files and foreign names, sorted", ...);
test("readLogMessage: missing, garbage is bad, a read error throws", ...);       // 目录名为 k.json → reject
test("writeLogCopyBounded never throws and gives up after the limit", ...);
  // root 指向一个普通文件（写入必然失败）→ { ok: false }；不抛出
test("cleanupLog removes day directories older than 7 days and stale tmp files", ...);
  // now = 2026-12-14T00:00Z：2026-12-06 删除，2026-12-07 保留；10 分钟前的 .tmp- 删除
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/log.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `log.ts`**（`writeLogCopyBounded` 用 `store.ts` 的 `withTimeout`，超时返回 `{ ok: false, error: "timeout" }`；`cleanupLog` 按目录名的日期比较：`day < logDay(new Date(nowMs - 7 天).toISOString())` 的整个目录删除，目录里的文件逐个 unlink 后 rmdir，失败忽略）

- [ ] **Step 4: 接线**

- `index.ts` 的 `sendMessage`：在门铃之后调用 `writeLogCopyBounded(s.root, msg)`；返回 `ok: false` 时 `reportError(s, new Error(\`could not keep a copy of the message for the chat window: ${error}\`))`，不影响返回值。
- `startRuntime` 里注册对象加上 `caps: ["user-msg", "log"]`。
- `GroupChat.cleanup` 在清理群之后调用 `cleanupLog(root, nowMs)`（同样受 10 分钟节流）。

- [ ] **Step 5: 验证**

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 单测全部 PASS；集成测试除已知的那一个外全部 PASS

- [ ] **Step 6: Commit**

```bash
git add intercom/extensions/intercom/log.ts intercom/extensions/intercom/index.ts intercom/extensions/intercom/groupchat.ts intercom/test/log.test.ts
git commit -m "intercom: every direct message leaves a read-only copy for the chat window"
```

---

### Task 3：用户消息的发送 `usermsg.ts`

**Files:**
- Create: `intercom/extensions/intercom/usermsg.ts`
- Test: `intercom/test/usermsg.test.ts`

**Interfaces:**
- Consumes: Task 1 的字段、`postKey`；Task 2 的 `writeLogCopyBounded`；`groups.ts` 的 `writeGroupMessage`、`normalizeGroupName`；`store.ts` 的 `writeMessage`；`peers.ts` 的 `Peer`、`displayName`
- Produces:

```ts
export const USER_ID = "user";
export const STALE_MS = 3_600_000;
export type Target = { kind: "all" } | { kind: "group"; group: string } | { kind: "direct"; id: string };
export interface Recipient { id: string; label: string; state: PeerState; tcp: Registration["tcp"]; legacy: boolean }
export function recipientsFor(target: Target, peers: Peer[]): Recipient[];       // all：所有会话；group：reg.groups 含该群；direct：该 id
export function parseMentions(text: string, names: string[]): string[];          // 小写会话名，或 ["*"]；没有 @ 为 []
export function isStale(sentAt: string, nowMs: number): boolean;                  // nowMs - sentAt > STALE_MS；未来时间为 false
export interface SendOutcome { none: boolean; delivered: string[]; mailbox: string[]; offline: string[]; groupKey?: string }
export async function sendAsUser(opts: {
  root: string; peers: Peer[]; target: Target; text: string; host: string; job?: string;
  ring?: (id: string, tcp: NonNullable<Registration["tcp"]>, msg: Message) => Promise<boolean>;
  now?: () => Date;
}): Promise<SendOutcome>;
export function outcomeText(outcome: SendOutcome, target: Target): string;
```

规则（设计 §3、§5）：

- 先检查正文的字节数：`group` 不超过 16384，其余不超过 65536。超过时抛出 `Error`，文字说明上限。
- `recipients` 为空时返回 `{ none: true, … }`，并且不写任何文件。
- 发给群时：先写群帖子（`origin: "user"`，带 `mentions`），再给每个对象写收件箱消息（带 `audience: "group"`、`group`、`groupKey`、`mentions`）。不写 `log/` 副本。
- 发给全体时：给每个对象写收件箱消息（`audience: "all"`、`mentions`），再写**一份** `log/` 副本，`to` 为 `"*"`、`id` 为新 UUID。
- 单独发时：写收件箱消息（`audience: "direct"`），再写它的 `log/` 副本。不解析 `mentions`。
- 每个对象的状态决定它进哪一组结果：
  - `state === "online"`：有 `ring`、有 `tcp`，并且 `ring` 返回 true 时，进 `delivered`；否则进 `mailbox`。
  - 其余状态进 `offline`。
- `outcomeText` 的例子：
  - `已送达 alice、bob；carol 不在线，恢复后收到`
  - `已放进 dave 的收件箱，几秒到几十秒内收到`
  - `目前没有会话` 或 `#design 目前没有成员`

- [ ] **Step 1: 写失败的测试**

```ts
test("recipientsFor keeps sessions without caps and marks them legacy", ...);
test("recipientsFor: all is every session, group is its members, direct is one id", ...);
test("parseMentions matches names literally, including CJK and regex characters", ...);
  // names ["bob", "a.b", "测试员"]：
  //   "@Bob 看下" → ["bob"]；"@a.b" → ["a.b"]；"@axb" → []；"@测试员 跑一下" → ["测试员"]；
  //   "mail@bob" → []（@ 前面不是空白）；"@所有人" / "@all" / "@everyone" → ["*"]；"@nobody" → []
test("isStale treats future timestamps as fresh", ...);   // sentAt 比 now 晚 10 分钟 → false；早 61 分钟 → true
test("sendAsUser with no recipients writes nothing", ...);  // 没有 inbox、groups、log 文件
test("sendAsUser to a group writes one post and one inbox message per member, no log copy", ...);
test("sendAsUser to all writes one inbox message per session and a single log copy", ...);
test("sendAsUser direct writes the inbox message and its log copy, without mentions", ...);
test("sendAsUser rejects a group text over 16384 bytes and writes nothing", ...);
test("outcomeText names delivered, mailbox and offline sessions", ...);
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/usermsg.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 `usermsg.ts`**

- [ ] **Step 4: 跑全部单测**

Run: `cd intercom && node --test test/*.test.ts`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/usermsg.ts intercom/test/usermsg.test.ts
git commit -m "intercom: send as the user to everyone, a group, or one session"
```

---

### Task 4：接收方处理用户消息

**Files:**
- Modify: `intercom/extensions/intercom/format.ts`（新增 `userInboundContent`）
- Modify: `intercom/extensions/intercom/groupchat.ts`（新增 `markSeen`、`takeUnread`）
- Modify: `intercom/extensions/intercom/index.ts`（`deliver`、`intercom` 消息的渲染器）
- Test: `intercom/test/format.test.ts`、`intercom/test/groupchat.test.ts`（追加）；行为由 Task 7 的集成测试覆盖

**Interfaces:**
- Consumes: Task 1 的字段；Task 3 的 `isStale`；`format.ts` 的 `digestText`
- Produces:

```ts
// format.ts
export function userInboundContent(msg: Message, opts: { selfName?: string; staleFor?: number; unread?: string }): string;
// groupchat.ts（GroupChat 的方法）
markSeen(group: string, key: string): void;                 // 已加入的群才记，并追加 "seen" 记录
takeUnread(): string | undefined;                            // 有未读时返回 digestText 的正文并全部记为已见（含记录）；不算一次群唤醒
```

`userInboundContent` 的结构（设计 §6，英文照抄）：

1. 按 `audience` 选头一行。
2. 只对 `all` 和 `group` 判断 @：`mentions` 包含 `"*"` 或 `selfName` 的小写时，写 `It is addressed to you.`；否则写 `It is addressed to @bob; act on it only if it concerns your work.`（列出全部被 @ 的名字）。没有 @ 时不加这一行。
3. 有 `staleFor`（毫秒）时，在规则前面加 `This was sent N hours ago and may be out of date; check with your user before acting on it.`，N 向下取整，至少为 1。
4. 三条规则。
5. 正文。
6. 有 `unread` 时，在最后附上 `Unread group posts you had not seen yet:` 和它的内容。

`deliver` 里对 `msg.origin === "user"` 的处理（设计 §4）：

- 不调用 `s.limiter.check`，不进入扣住和补唤醒的逻辑。
- 调用 `s.limiter.resetForUser()`、`s.pausedPeers.clear()`、`s.groups?.userTyped()`。
- 带 `group` 和 `groupKey` 时，调用 `s.groups?.markSeen(group, groupKey)`。
- `isStale(msg.sentAt, Date.now())` 为 true 时不叫醒（但仍要遵守忙碌时的投递路径），并把 `staleFor` 传给文字。
- `unread = s.groups?.takeUnread()`。
- 其余路径（`busy`、`deferred`、`wakeAt`、`quiet`、`customType`、`details`）与现在完全相同；`content` 改为调用 `userInboundContent`。

渲染器：`details.origin === "user"` 时，折叠显示为 `✉ user → all`、`✉ user → #design` 或 `✉ user → you`，后接第一行预览。

- [ ] **Step 1: 写失败的测试**

```ts
// format.test.ts
test("userInboundContent heads by audience and says it is from the user", ...);   // 三种头一行
test("userInboundContent says who is addressed", ...);       // 无 @、@自己、@all、@别人
test("userInboundContent warns about a stale instruction", ...);   // staleFor 2.5 h → "sent 2 hours ago"
test("userInboundContent appends unread group posts at the end", ...);
// groupchat.test.ts（沿用文件里的假 GroupHost）
test("markSeen records a seen entry only for a joined group", ...);
test("takeUnread returns the digest text, marks everything seen, and is not a wake", ...);
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/format.test.ts test/groupchat.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 format、GroupChat、deliver、渲染器**

- [ ] **Step 4: 验证**

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 单测全部 PASS；集成测试除已知的那一个外全部 PASS

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/format.ts intercom/extensions/intercom/groupchat.ts intercom/extensions/intercom/index.ts intercom/test/format.test.ts intercom/test/groupchat.test.ts
git commit -m "intercom: a message from the user is an instruction, arrives at once, and brings unread group posts along"
```

---

### Task 5：时间线和输入状态 `timeline.ts`（纯 node）

**Files:**
- Create: `intercom/extensions/intercom/timeline.ts`
- Test: `intercom/test/timeline.test.ts`

**Interfaces:**
- Consumes: `GroupMessage`、`Message`、`postKey`、`Peer`、`displayName`；Task 3 的 `Target`
- Produces:

```ts
export interface Entry {
  key: string;             // 群帖子：`g:<group>:<key>`；log 副本：`l:<key>`
  sentAt: string;
  from: string;            // 显示名；用户为 "你"
  to: string;              // "#design" | "全体" | 会话显示名
  kind?: "ask" | "reply";
  text: string;
  fromUser: boolean;
}
export function entryFromPost(group: string, key: string, msg: GroupMessage, names: Map<string, string>): Entry;
export function entryFromLog(key: string, msg: Message, names: Map<string, string>): Entry;  // names: 会话 id → 显示名
export class Timeline {
  constructor(opts?: { max?: number });                 // 内存上限，默认 3000 条，超出时丢最旧的
  add(entries: Entry[]): number;                          // 去重、按 sentAt 再按 key 排序插入；返回真正新增的条数
  entries(): readonly Entry[];
  // 视图：以“行”为单位由界面层折行，这里只管条目级的滚动
  atBottom(): boolean;
  scrollUp(n: number): void; scrollDown(n: number): void; toBottom(): void;
  unseenBelow(): number;                                  // 不在底部时新到的条数
}
export function targetsFor(groups: string[], peers: Peer[]): { label: string; target: Target }[];   // 全体、各群（按名）、各会话（按名）
export function completeMention(input: string, cursor: number, names: string[]): { input: string; cursor: number } | undefined;
```

- [ ] **Step 1: 写失败的测试**

```ts
test("entries from posts and log copies show who to whom, the user as 你", ...);
  // 用户发给全体的 log 副本（to "*"）→ to "全体"；ask/reply 带 kind；未知 id 用 8 位前缀
test("Timeline merges, dedupes and orders by sentAt then key", ...);
test("Timeline counts new entries below while scrolled up and clears at the bottom", ...);
test("Timeline drops the oldest entries past its limit", ...);
test("targetsFor lists 全体, groups, then sessions, each sorted", ...);
test("completeMention completes the @word at the cursor from the candidates", ...);
  // names ["bob", "bobby", "carol"]，光标在词尾：
  //   "跑一下 @c" → "跑一下 @carol "（唯一匹配，补全并加空格，光标移到空格后）；
  //   "@bo" → "@bob"（多个匹配，补到最长公共前缀）；"@bob" → undefined（公共前缀没有更长）；
  //   "@x" → undefined；光标不在 @词上 → undefined；中文名同样适用
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd intercom && node --test test/timeline.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 `timeline.ts`**

- [ ] **Step 4: 跑全部单测**

Run: `cd intercom && node --test test/*.test.ts`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/timeline.ts intercom/test/timeline.test.ts
git commit -m "intercom: one timeline of group posts and direct messages, with targets and @ completion"
```

---

### Task 6：聊天窗口 `chat.ts` 和 `--intercom-chat`

**Files:**
- Create: `intercom/extensions/intercom/chat.ts`
- Modify: `intercom/extensions/intercom/index.ts`（`registerFlag`；`session_start` 的聊天模式分支）

**Interfaces:**
- Consumes: Task 2 的 `listLogDays`、`listLogKeys`、`readLogMessage`；Task 3 的 `sendAsUser`、`recipientsFor`、`parseMentions`、`outcomeText`；Task 5 的全部导出；`groups.ts` 的 `listGroups`、`listGroupKeys`、`readGroupMessage`；`peers.ts` 的 `PeerTracker`、`scanPeers`、`timing`、`displayName`；`store.ts` 的 `openRoot`、`loadSecret`；`doorbell.ts` 的 `DoorbellClient`
- Produces:

```ts
// chat.ts
export async function runChat(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void>;
// index.ts（工厂函数里）
pi.registerFlag("intercom-chat", { description: "Open the intercom chat window instead of a coding session", type: "boolean", default: false });
```

- [ ] **Step 1: `index.ts` 接线**

- 工厂函数里注册参数。
- `session_start` 里，在 `isEnabled()` 判断之后：如果 `pi.getFlag("intercom-chat") === true`，就不调用 `install`，也不调用 `startRuntime`。
  - 不是交互模式（`ctx.mode !== "tui"` 或 `!ctx.hasUI`）时，`console.error("intercom chat needs an interactive terminal")` 后调用 `ctx.shutdown()`。
  - 是交互模式时，启动 `void runChat(pi, ctx)`，**不 await**，免得卡住 pi 的启动流程。

- [ ] **Step 2: 写 `runChat`**

- 依次调用 `openRoot`、`loadSecret`。失败时 `ctx.ui.notify(原因, "error")` 后 `ctx.shutdown()`。
- 除非 `PI_INTERCOM_TCP === "0"`，否则创建 `DoorbellClient`。
- 创建 `PeerTracker` 和 `Timeline`。
- 首次加载：
  - 今天和昨天的 `log/` 全部读入；
  - 每个群取最近 300 个 key 读入；
  - 合起来交给 `Timeline`（它只保留最近的条目）。
- 打开 `ctx.ui.custom()` 全屏组件（非浮层）：
  - **顶栏**：文件夹名，以及所有会话的状态（● 在线、○ 无心跳或已退出、◌ 旧版），按名字排序，放不下时截断。
  - **时间线区**：每条 `HH:MM 发送者 → 对象 [ask|reply] 正文`。用 `wrapTextWithAnsi` 和 `visibleWidth` 按宽度折行，用户的消息高亮。
    - 发送后的投递结果作为一条只在本窗口显示的系统行，插在那条消息下面。
    - 不在底部时，最后一行显示 `↓ N 条新消息`。
  - **选择器行**：`发给: [全体]`，后面列出可选对象。
  - **输入框**：pi-tui 的 `Editor` 或 `Input`。组件要实现 `Focusable`，并把焦点传给它。
  - **按键**：
    - Enter：发送。
    - Tab：输入框里光标处是 `@词` 时调用 `completeMention`；否则切换到下一个对象。Shift+Tab 切换到上一个。
    - PgUp/PgDn：滚动；在顶部按 PgUp 时，往前多读一天的 `log/` 和更早的群帖子，每次最多 300 条。
    - Ctrl+C：输入框不为空时清空；为空时 `done()`，然后 `ctx.shutdown()`。
- 发送：
  - 用当前的选择器对象和 `tracker.peers()` 调用 `sendAsUser`。
  - 消息正文本身由下一次刷新从文件里读进时间线；投递结果的系统行立即显示。
  - 超过上限或没有对象时，不清空输入框，在输入框上方提示。
- 刷新：`setInterval(pollMs)`，`unref`。
  - 上一次刷新没结束就跳过这一次。
  - 每次做三件事：`scanPeers`；列出群目录，并列出今天和昨天的 `log/`；只读新出现的 key。
  - 读失败按临时错误处理，下次再读。
  - 刷完调用 `tui.requestRender()`。
  - 组件 `done()` 时清掉定时器。
- 名字表：每次 `scanPeers` 后更新“会话 id → 显示名”，供 `entryFromLog` 和 `entryFromPost` 用。已经加入时间线的条目不回头改名。

- [ ] **Step 3: 冒烟验证（真实终端）**

Run（在临时目录里，用伪终端跑 5 秒，看到界面后退出）：
`d=$(mktemp -d) && cd $d && timeout 6 script -qfc "pi --no-session --intercom-chat" $d/out.txt >/dev/null 2>&1; grep -c "发给" $d/out.txt; ls $d/.pi/intercom/sessions | wc -l; rm -rf $d`
Expected: 第一个数字 ≥ 1（窗口画出来了），第二个数字是 0（没有注册会话）。

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 单测全部 PASS；集成测试除已知的那一个外全部 PASS

- [ ] **Step 4: Commit**

```bash
git add intercom/extensions/intercom/chat.ts intercom/extensions/intercom/index.ts
git commit -m "intercom: pi --intercom-chat opens one window with the whole folder's traffic and a box to instruct it"
```

---

### Task 7：集成测试

**Files:**
- Modify: `intercom/test/integration.mjs`

**Interfaces:**
- Consumes: Task 3 的 `sendAsUser`（测试直接 import `../extensions/intercom/usermsg.ts` 扮演聊天窗口；`peers` 用 `scanPeers` 从磁盘读）；Task 2 的 `listLogDays`、`listLogKeys`、`readLogMessage`；现有的 `startPi`、`session`、`eventually`、`groupEnv`、`digests`

- [ ] **Step 1: 扩展 mock 模型和工具函数**

- mock 遇到 `Message from your user` 时，回文字 `ACK-USER`，不调工具。
- 加工具函数 `userMessages(pi)`：筛出 `customType === "intercom"` 且 `details.origin === "user"` 的注入。

- [ ] **Step 2: 写测试**（设计 §9 的 8 个场景，名字以 `chat:` 开头）

```js
test("chat: a busy session sees a message to everyone at its next step", ...);
  // b 跑 SLEEP3；用户发给全体 → b 在 SLEEP3 这一轮结束前就有 userMessages(b).length === 1（工具结果之后的那次请求里含有这条）
test("chat: a group message wakes an idle member at once and never reappears in a digest", ...);
test("chat: unread group posts ride along with a message to the user's target", ...);
  // a 在群里发帖（b 的安静期设长）→ 用户单独发给 b → 这条注入里含有 a 的帖子；之后 b 不再收到含它的摘要
test("chat: @bob reaches everyone, and a is told it is for bob", ...);
test("chat: a direct message reaches only its target", ...);
test("chat: a send leaves a copy under log/ equal to the inbox message", ...);
test("chat: a stale user message does not wake the session", ...);
  // 用 sendAsUser 的 now 选项构造 2 小时前的 sentAt → b 有注入（含 "may be out of date"），但 settledCount 不增加
test("chat: --intercom-chat without a terminal exits and registers nothing", ...);
  // 用 RPC 模式启动 `pi --intercom-chat`：进程在 10 秒内退出，sessions 目录没有它的注册
```

- [ ] **Step 3: 跑测试**

Run: `cd intercom && node --test --test-name-pattern="^chat:" test/integration.mjs`（跑 3 遍），再跑一遍完整的 `node --test test/integration.mjs`
Expected: `chat:` 场景 3 遍都通过；完整套件除已知的那一个外全部 PASS

- [ ] **Step 4: Commit**

```bash
git add intercom/test/integration.mjs
git commit -m "intercom: integration tests for messages from the user and the chat flag"
```

---

### Task 8：README

**Files:**
- Modify: `intercom/README.md`、`intercom/package.json`（`description` 提到 chat window）

- [ ] **Step 1: README 新增一节“聊天窗口”**，放在“群聊”之后。内容包括：
  - 启动方法 `pi --no-session --intercom-chat`，以及在 zellij 里和 agent 窗格并排的例子（`zellij run -n chat -- pi --no-session --intercom-chat`）；
  - 时间线里能看到什么：群消息、agent 之间的点对点消息、你发的消息；
  - 三种对象和 @ 的含义；
  - 消息马上送达、被当作指令，以及捎带未读群消息、过时指令不自动开工；
  - agent 不会回你消息，要看它的回应就看它的窗格；
  - 状态符号 ● ○ ◌；旧版会话需要重启；
  - “来自用户”标记的局限；
  - 人工验证清单（设计 §9）。
  - “收件箱目录”的树里加上 `log/<日期>/`。

- [ ] **Step 2: 跑单测**

Run: `cd intercom && node --test test/*.test.ts`
Expected: 全部 PASS

- [ ] **Step 3: Commit**

```bash
git add intercom/README.md intercom/package.json
git commit -m "intercom: README covers the chat window"
```

- [ ] **Step 4: 整个分支的审查**：由主会话按 subagent-driven-development 的最终审查流程进行。
