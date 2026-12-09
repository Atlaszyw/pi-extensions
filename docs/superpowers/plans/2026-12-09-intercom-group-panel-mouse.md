# intercom 组面板改为鼠标操作 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 组面板从打开到保存、解散全部用鼠标点击完成，删掉面板的所有快捷键。

**Architecture:** `panel.ts`（纯 node）的接口从按键改成点击：每行由若干段组成，段可以带点击动作；`click(action)` 推进状态，`submitName(text)` 接收输入框里的组名。`chat.ts` 用 `visibleWidth` 排出各段所在的列，每次重画时记下可点区域，在 `handleMouse` 收到 `click` 时按坐标找到动作。顶栏最左边加 `[组]` 按钮。

**Tech Stack:** TypeScript（pi 直接加载）、`node:test`、pi-tui 的 `TuiMouseEvent`（`type: "click"`，组件内 0 起的 `x`/`y`）和 `visibleWidth`。

**Spec:** `docs/superpowers/specs/2026-12-09-intercom-group-panel-mouse-design.md`（基于 `2026-12-09-intercom-leader-groups-design.md` 第 6 节）

## Global Constraints

- `panel.ts` 不 import pi 的包；列宽计算只在 `chat.ts` 里做。
- 面板没有任何快捷键：删掉 `Ctrl+G`、方向键、空格、`l`、`d`、`Esc` 的处理，以及面板开着时 `Ctrl+C` 关面板的行为（`Ctrl+C` 回到原意）。
- 只在“新建组”这一步，输入框按回车提交的是组名；其他时候输入框照常发消息。
- 名单规则、提示文字（`组至少要有 2 个成员`、`要指定一个 leader…`、`b 会从 beta 移到 alpha`、`beta 只剩 1 个成员，先改 beta`、`已经有组 alpha`、组名规则那句、保存冲突那句）沿用现有实现。
- 面板每行缩进 2 列，按钮在行首；编辑视图每行是 `[x] ★ 名字 …` / `[ ] ☆ 名字 …`，方框占第 3–5 列，星号在第 7 列（1 起）。
- 测试命令：`cd intercom && node --test test/*.test.ts`；`cd intercom && node --test test/integration.mjs`。
- 提交信息：`intercom: <一句话说用户看到的变化>`，只提交 intercom 下的文件。

## Review Focus

1. **点在按钮两字之间的空格上或行尾空白处**：什么都不发生，不报错。→ Task 2 由 `hitAt` 的单测 `a click outside every region does nothing` 覆盖。
2. **CJK 组名或会话名**：列宽按显示宽度算，点名字仍然能勾选。→ Task 2 的单测 `regions follow display width` 用中文名字。
3. **窗口很窄，行被截断**：截掉的部分没有可点区域，点击不会落到别的按钮上。→ 同一个单测里加一个窄宽度的断言。
4. **新建组时输入框里本来就有半句消息**：点 `[下一步]` 用的是输入框里的文字；不合规时文字原样留着。→ Task 1 的单测 `a refused name leaves the text for the user to fix`（`submitName` 不清空）加上 Task 2 的接线约定（只有被接受时才清空输入框）。
5. **面板比屏幕高**：滚轮翻动面板，可点区域跟着行走，不会错位。→ Task 2 的单测 `regions follow the panel's scroll`。

---

### Task 1: `panel.ts` 改为点击驱动

**Files:**
- Modify: `intercom/extensions/intercom/panel.ts`
- Test: `intercom/test/panel.test.ts`（按点击重写现有用例）

**Interfaces:**
- Produces（Task 2 使用）：

```ts
export type PanelClick =
	| { kind: "close" }
	| { kind: "new" }
	| { kind: "next" }
	| { kind: "cancel" }
	| { kind: "edit"; group: string }
	| { kind: "dissolve"; group: string }
	| { kind: "confirmDissolve"; group: string }
	| { kind: "toggle"; id: string }
	| { kind: "lead"; id: string }
	| { kind: "save" };
export type PanelStyle = "button" | "text" | "dim" | "accent";
export interface PanelSegment { text: string; style: PanelStyle; click?: PanelClick }
export interface PanelLine { segments: PanelSegment[] }
export type PanelAction =
	| { kind: "none" }
	| { kind: "close" }
	| { kind: "needName" } // [下一步]: the window passes the input box text to submitName
	| { kind: "save"; roster: Roster; expectedRev: number; clear: string[] };
class GroupPanel {
	constructor(roster: Roster, resolved: ResolvedRoster, sessions: PanelSession[]); // unchanged
	mode(): "list" | "naming" | "edit";
	lines(): PanelLine[];
	click(c: PanelClick): PanelAction;
	/** naming: accept (→ edit) or refuse with a notice; never touches the text it was given. */
	submitName(text: string): PanelAction;
	notice(): string | undefined;
	hint(): string;
}
```

删掉 `PanelKey` 和 `handle()`。

各视图的行（`·` 处为一个空格，按钮段 `style: "button"` 并带 `click`）：
- 列表：`[关闭]`（close）、`  组`（dim）；每组 `[编辑]`（edit）`[解散]`（dissolve）`  alpha   ★ planner · a, c`；正在确认解散的那一组改为 `[确认解散]`（confirmDissolve）`[取消]`（cancel）`  解散 alpha？`；最后一行 `[+ 新建组]`（new）。
- 命名：`[下一步]`（next）`[取消]`（cancel）`  新建组：在下面的输入框里输入组名`。
- 编辑：`[保存]`（save）`[取消]`（cancel）`  编辑组 alpha`（新建时 `新建组 alpha`）；每个会话一行：方框段 `[x]`/`[ ]`（toggle）、`★`/`☆` 段（lead；leader 为 `★`，accent）、名字段（toggle），再跟状态段（`在 beta`、`已被 b 接替`、`●`/`○`/`○ 已退出`/`◌ 旧版，需重启`，dim）。
- 段与段之间的空格属于前一段的文字之外，不可点（单独的 `text` 段）。

点击规则：
- `close` → 返回 `{ kind: "close" }`。`new` → naming。`cancel`：naming/edit → 列表；列表里取消解散确认。
- `dissolve` → 进入确认状态并设 notice `解散 alpha？点 [确认解散]`；`confirmDissolve` → 和现在的解散一样返回 `save`。
- `next` → 返回 `{ kind: "needName" }`；`submitName` 做现在 naming 时 Enter 的校验。
- `toggle` / `lead` / `save` 与现在空格、`l`、Enter 的规则相同。
- `hint()`：列表 `点 [编辑] 改组、[解散] 解散、[+ 新建组] 建组；点顶栏的 [组] 或 [关闭] 回到聊天`；命名 `在下面的输入框里输入组名，点 [下一步]（或按回车）`；编辑 `点方框勾选，点 ☆ 设为 leader，点 [保存] 或 [取消]`。

- [ ] **Step 1: 重写 `panel.test.ts`**

helper：`clickOn(p, label, rowText?)` 找到文字等于 `label`、并且所在行的拼接文字包含 `rowText` 的段，调用 `p.click(seg.click)`；`rowOf(p, needle)` 返回拼接后的行文字。用例（沿用现有用例的断言，只换成点击）：
- `creating a group needs a name, two members and a leader`：`[+ 新建组]` → `submitName("alpha")` → 点 a 行的 `[ ]`、`[保存]`（notice 2 个成员）→ 点 b 的名字、`[保存]`（notice leader）→ 点 b 行的 `☆`、`[保存]` 得到 save，leader b，`clear` 为 `["alpha"]`。
- `a bad or taken group name is refused`：`submitName("Bad Name")` 仍是 naming 并有组名规则 notice；`submitName("alpha")` 为 `已经有组 alpha`；点 `[取消]` 回到 list。
- `a refused name leaves the text for the user to fix`：`submitName` 拒绝后 `mode()` 仍是 naming（输入框由窗口保留，面板不碰它）。
- `next asks the window for the name`：命名视图里点 `[下一步]` 返回 `{ kind: "needName" }`。
- `ticking a session from another group moves it and says so`、`a move that breaks the other group is refused`、`unchanged members keep their since`、`a replaced session is labelled and can still be ticked`、`ticking a replaced session into another group keeps both seats and one id per group`：同现有断言。
- `dissolving needs a confirming click`：点 alpha 的 `[解散]` 后，该行出现 `[确认解散]`；点 `[取消]` 回到原样，名单不变；再 `[解散]` → `[确认解散]` 返回 save，`clear` 为 `["alpha"]`。
- `close and cancel`：列表 `[关闭]` 返回 close；编辑里 `[取消]` 回到 list。
- `the edit rows put the box and the star first`：编辑视图的会话行拼接后以 `[ ] ☆ ` 或 `[x] ★ ` 开头。

- [ ] **Step 2: 运行，确认失败**

Run: `cd intercom && node --test test/panel.test.ts`
Expected: FAIL（`click` 不存在）。

- [ ] **Step 3: 实现**（见上）。

- [ ] **Step 4: 运行，确认通过**

Run: `cd intercom && node --test test/*.test.ts`
Expected: panel 测试通过；chat.ts 仍引用旧接口，但单测不加载它，所以单测全过。集成测试在 Task 2 一起改。

- [ ] **Step 5: Commit**

```bash
git add intercom/extensions/intercom/panel.ts intercom/test/panel.test.ts
git commit -m "intercom: the group panel is driven by clicks on its buttons and rows"
```

---

### Task 2: 聊天窗口的 `[组]` 按钮和点击

**Files:**
- Create: `intercom/extensions/intercom/hits.ts`（纯 node 的可点区域计算，带一个可注入的宽度函数）
- Modify: `intercom/extensions/intercom/chat.ts`
- Modify: `intercom/README.md`（“组面板”小节、按键表、人工验证清单）
- Test: `intercom/test/hits.test.ts`、`intercom/test/integration.mjs`

**Interfaces:**
- Consumes: Task 1 的 `PanelLine`、`PanelClick`、`PanelAction`、`GroupPanel.click/submitName/hint/mode`。
- Produces：

```ts
// hits.ts
export interface Hit<A> { row: number; start: number; end: number; action: A } // columns 0-based, end exclusive
/** Regions of one line of segments drawn at `row`, starting at column `indent`, cut at `width`. */
export function lineHits<A>(row: number, indent: number, segments: { text: string; click?: A }[], width: number, measure: (text: string) => number): Hit<A>[];
export function hitAt<A>(hits: Hit<A>[], x: number, y: number): A | undefined;
```

行为：
- 顶栏改为 `[组]  intercom · <folder>` 加右侧的会话列表；`[组]` 是第 0 行、第 0–3 列（宽 4）的可点区域，面板开着时用 accent 色。
- `render()`：面板开着时，正文区画面板的行（缩进 2，按钮用 accent 粗体，dim 段用 dim），并按 `panelScroll`（从第几行开始画）截取；每次重画都重建 `this.hits`（`[组]` 按钮 + 面板各行的区域，行号是屏幕行）。底部提示行用 `panel.hint()`。
- `handleMouse(event)`：`wheel` 时面板开着就改 `panelScroll`（限制在 0 到行数减正文高度），否则照旧滚时间线；`type === "click" && button === "left"` 时 `hitAt(this.hits, event.x, event.y)`：`[组]` 切换面板；面板动作交给 `panel.click`，返回 `needName` 时把 `this.editor.getText()` 交给 `submitName`，被接受（`mode()` 变成 edit）才清空输入框；`save`/`close` 同现有 `onPanel`。点到空白返回 `undefined`（交还给 pi）。
- `submit(text)`：面板在 naming 时，回车把 `text` 交给 `submitName`；不被接受就把文字放回输入框（`setText`）。
- 删掉 `Ctrl+G`、`panelKey`、面板开着时 `Ctrl+C` 关面板的分支；`HELP` 去掉 `Ctrl+G 组`，改为 `点顶栏的 [组] 管理组`。

- [ ] **Step 1: 写失败的单测 `hits.test.ts`**

用 `const measure = (t: string) => [...t].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0)` 作为宽度函数。
- `regions follow display width`：段 `[编辑]`（宽 6）、` `、`[解散]`、`  ` 、`中文名`（宽 6）缩进 2 画在第 3 行；`[解散]` 的区域是 `{ row: 3, start: 9, end: 15 }`；`中文名` 的区域从 17 开始。宽度 12 时，`[解散]` 只剩 `start: 9, end: 12`，`中文名` 没有区域。
- `a click outside every region does nothing`：`hitAt` 在两个按钮之间的空格和行尾返回 `undefined`。
- `regions follow the panel's scroll`：同一组行以 `panelScroll = 2` 画时，原第 2 行的区域落在正文第 1 行（行号按调用方传入的屏幕行）。

- [ ] **Step 2: 改集成测试**

把 `chat: Ctrl+G creates a group and writes the roster` 改为 `chat: clicking [组] creates a group and writes the roster`。helper `click(col, row)` 写 `\x1b[<0;${col};${row}M` 再写 `\x1b[<0;${col};${row}m`（1 起的列和行）。步骤：
1. 点 (2, 1) 打开面板，等屏幕出现 `[+ 新建组]`；
2. 点 (4, 3)，即 `[+ 新建组]`；
3. 输入 `alpha` 后回车，等出现 `新建组 alpha`；
4. 点 (4, 3)，即 a 行的方框；点 (7, 4)，即 b 行的 `☆`；点 (4, 2)，即 `[保存]`；
5. 断言 `roster.json` 内容和现在一样，b 的组那一行写着 `you lead it`，屏幕上出现 `★ b`；
6. 点 (2, 1) 关闭面板，再 `quit()`。

再加 `chat: no key opens the group panel`：写入 `\x07`（Ctrl+G）后等 1 秒，屏幕上不出现 `[+ 新建组]`。

- [ ] **Step 3: 运行，确认失败**

Run: `cd intercom && node --test test/hits.test.ts && node --test --test-name-pattern "chat: (clicking|no key)" test/integration.mjs`
Expected: FAIL。

- [ ] **Step 4: 实现** `hits.ts` 和 `chat.ts` 的改动（见上）。

- [ ] **Step 5: README**：“组面板”小节改为点按钮的说法和新的示意图，写明需要全屏模式；按键表删掉 `Ctrl+G` 一行、`Ctrl+C` 恢复原意；人工验证清单第 7 条改成“点 `[组]` 建组…”。

- [ ] **Step 6: 运行全部测试**

Run: `cd intercom && node --test test/*.test.ts && node --test test/integration.mjs`
Expected: 全部 PASS。

- [ ] **Step 7: Commit**

```bash
git add intercom/extensions/intercom/hits.ts intercom/extensions/intercom/chat.ts intercom/README.md intercom/test/hits.test.ts intercom/test/integration.mjs
git commit -m "intercom: a [组] button in the chat window's top bar opens the group panel, and everything in it is clicked"
```
