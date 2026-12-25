# tui-kit：插件共用的界面库

仓库里各个 pi 扩展画界面用的公共代码：一行里可点的段、按段换行、点击区域、圆角边框、浮动窗口和窗口里的按键。现在 `bg-process`（按钮行、监视区、进程面板）和 `intercom`（`[Group chat]` 按钮、聊天窗口、组面板）都用它画，所以两个浮窗长得一样、按键一样。

它不是 pi 包（`package.json` 里没有 `"pi"` 清单，`install.sh` 不会装它），扩展按相对路径引用它（例如 `../../../tui-kit/window.ts`）。所以 `tui-kit/` 要和用到它的扩展一起留在仓库文件夹里，不能只拷走某个扩展的目录。没有 npm 依赖，只用 pi 自带的 `@earendil-works/pi-tui`（pi 加载扩展时把这个 import 映射到它自己的副本，对仓库里任何文件都一样）。pi 用 jiti 给每个扩展各加载一份，所以库里不放需要在扩展之间共享的模块级状态。

## 文件

| 文件 | 依赖 | 提供 |
|---|---|---|
| `layout.ts` | 无（纯 node） | `Seg`（一段：文字、样式名、点击动作）、`SegStyle`、`Hit`、`hitAt`、`flow`（按段换行，不截断）、`place`（一行段的点击区域）、`button`、`radio`、`tab`、`label`、`FLOAT_OVERLAY`、`floatRows`、`FRAME_MIN` |
| `hscroll.ts` | 无 | 横向滚动：`hStep`、`hMarker`、`maxOffset`、`hWindow` |
| `keys.ts` | 无 | 按键表 `KEY_TABLE`、`KeyGroup`、`KeySource`、`dispatchKey`、`hintText`、`keyLabel`、`keysLabel`、`INPUT_SUBMIT`、`INPUT_NEWLINE` |
| `draw.ts` | pi-tui | `measure`（`visibleWidth`）、`paint`（样式名 → 主题颜色）、`drawRow`、`Notice`、`noticeText`、`BodyLine`、`frame`、`clean`、`cleanLabel`、`clickOf` |
| `window.ts` | pi-tui | `FloatingWindow`（浮窗基类）、`Screen`、`WindowDeps`、`openFloating`、`guardEscape`、`ESC_GUARD_MS`、`piKeySource`、`ButtonBar` |
| `dock.ts` | pi-tui | `dock`、`DockHandle`、`DockItem`、`DockSide`：底部状态栏上一行的共用按钮行，两侧由不同扩展按顺序放按钮（先左后右，一行内从左到右排） |

纯 node 的三个文件不 import pi，扩展里不 import pi 的模块（例如 intercom 的 `panel.ts`）也能直接用它们产出段，并且能在单元测试里跑。颜色在这三个文件里只是样式名（`button`、`strong`、`dim`……），`draw.ts` 的 `paint` 才把它们换成主题颜色。

## 统一的浮窗

```
╭─ 标题 ─────────────────────────────────────────── [Close] ─╮
│ 正文                                                       │
├─ 分隔线上的说明 ───────────────────────────────────────────┤
│ [按钮]  [按钮]  ( ) 选项  (•) 选项                         │
╰─ Esc close · ↑↓ select · Enter log · PgUp/PgDn page ───────╯
```

- 居中，宽 90%、高 85%，四周各留一行一列（`FLOAT_OVERLAY`、`floatRows`）。
- 上边框：标题，右端 `[Close]`。下边框：刚才的点击或按键的结果（`Notice`，`info` 用强调色，`problem` 用警告色），直到下一次点击或按键；没有结果时写此刻能用的键。
- 比 `FRAME_MIN`（30 列 × 8 行）小时只画一个 `[Close]`：这时键盘只认 `Esc`（关窗口，不管停在哪一层），别的键都吞掉，免得打的字落到看不见的画面上；被边框截掉的行上的按钮也点不到。
- 键盘被别处拿走时（底下的会话弹出问题、pi 打开自己的搜索框、点了别的插件的按钮打开另一个窗口），窗口让开：关掉，并用调用方给的中性措辞提示一句。
- pi 只在全屏模式下把鼠标交给扩展。窗口由输入框上下的按钮栏（`ButtonBar`）或底部共用按钮行（`dock`）打开，所以只能在全屏模式下打开；非全屏模式下按钮栏改写一句说明。
- **底部共用按钮行**：`dock(ui, "left" | "right")` 注册一行按钮，位于底部状态栏第一行正上方（也就是输入框下面那一行）。左侧的扩展和右侧的扩展共用同一行，从左到右一个接一个排（间隔两个空格），宽度不够时截断，不折行。`intercom` 的 `[Group chat]` 注册在左侧，`bg-process` 的 `[Processes]`、进程信息和 `[Move to background]` 注册在右侧，所以 `[Processes]` 紧挨在 `[Group chat]` 右边、同一行内。每个扩展在 session_shutdown 时清掉自己那一侧；两侧都清掉后整行卸载。

## 按键

一张表管所有窗口的键。每个画面用 `keys()` 声明此刻能用的动作和各自做什么；同一份声明既用来匹配按键，也用来生成下边框的提示，所以提示里不会出现不起作用的键。

| 动作 | 默认键 | pi 的按键名 |
|---|---|---|
| `back` | `Esc` | 固定（pi 的 `tui.select.cancel` 还包含 `Ctrl+C`，不用它） |
| `up` / `down` | `↑` / `↓` | `tui.select.up` / `tui.select.down` |
| `pageUp` / `pageDown` | `PgUp` / `PgDn` | `tui.select.pageUp` / `tui.select.pageDown` |
| `top` / `bottom` | `Ctrl+Home` / `Ctrl+End` | `tui.altScreen.top` / `tui.altScreen.bottom` |
| `confirm` | `Enter` | `tui.select.confirm` |
| `nextTab` / `prevTab` | `Tab` / `Shift+Tab` | `tui.input.tab` / 固定 |
| `left` / `right` | `←` / `→` | 固定 |

有 pi 按键名的动作跟着 pi 的键位设置走，用户在 pi 里改过的键在这里也生效。

约定：

- **鼠标为主，按键只在窗口里。** 不加打开窗口的全局快捷键，不加斜杠命令；按钮栏和监视区不拿键盘。
- **不可撤销的操作不配键**：结束进程、清除、解散、改设置、选发送对象，只能点。
- **不漏键。** 窗口没声明的键：没有输入框的窗口吞掉，有输入框的窗口交给输入框；都不会到底下的会话。`Ctrl+C` 不绑定任何动作。用 `Esc` 关掉窗口后 1 秒内（每吞一个顺延；比按住键到开始重复的 500–660 毫秒长）再来的 `Esc` 会被吞掉（`guardEscape`），因为会话里 `Esc` 会中断正在跑的一轮。
- **避开 zellij 截走的键**：`Ctrl+G/P/T/N/S/O/H/Q` 和大多数 `Alt` 组合。
- **拦不住的两种情况**：pi 在扩展之前处理的键（全屏模式的记录搜索 `Ctrl+Shift+F`），以及点窗口下方露出的别的插件按钮。这两种都按“让位”处理。
- `back` 在最外层是关闭窗口，在里层是返回上一层；里层用一个 `[Back to …]` 按钮做同一件事。

## 给新插件用

```ts
import { label, button } from "../../../tui-kit/layout.ts";
import { ButtonBar, FloatingWindow, openFloating, type Screen } from "../../../tui-kit/window.ts";

class MyWindow extends FloatingWindow<"hello"> {
	protected screen(inner: number, rows: number): Screen<"hello"> {
		return { title: "My window", body: [" [Hello]"], hits: [{ row: 0, start: 1, end: 8, action: "hello" }] };
	}
	protected keys() {
		return [{ label: "close", on: { back: () => this.close("key") } }];
	}
	protected act(action: "hello") {
		this.notice = { text: "Hello!", tone: "info" };
	}
}

// 在扩展里：输入框下面放一个按钮，点它打开窗口。
ctx.ui.setWidget("my-bar", (tui, theme) => new ButtonBar(tui, theme, {
	segs: () => [button("My window", "open"), label("1 thing")],
	act: () => void openFloating(ctx.ui, { steppedAside: "My window closed: something else in pi took the keyboard" }, (deps) => new MyWindow(deps)),
	mouseOnly: "My window works with the mouse, in pi's fullscreen mode (TUI mode in /settings)",
}), { placement: "belowEditor" });
```

一行里有多个可点的段时，用 `flow` 排、`drawRow` 画，`drawRow` 会把点击区域记进 `hits`（行号从正文第一行算 0，列从框内第一列算 0）。别的进程写进文件的文字，显示前先过一遍 `clean` / `cleanLabel`。

要在底部共用按钮行加按钮，用 `dock`：

```ts
type Action = "open";
const bar = dock<Action>(ctx.ui, "right");
bar.set({
	segs: () => [button("My window", "open")],
	act: () => void openFloating(...),
	mouseOnly: "My window works with the mouse, in pi's fullscreen mode (TUI mode in /settings)",
});
// 隐藏这一侧：bar.set(undefined)
```

## 测试

```sh
cd tui-kit && npm test
```

即 `node --import ./test/pi-modules.mjs --test test/*.test.ts`。`test/pi-modules.mjs` 从本机装的 pi 里找 `@earendil-works/pi-tui`（依次看 `$PI_NODE_MODULES`、`${PI_CODING_AGENT_DIR:-~/.pi/agent}/install` 下的托管安装、`PATH` 里 `pi` 的真实路径），找到时用 Node 的模块钩子让测试能 import 它；找不到时用到 pi-tui 的测试跳过，并提示设置 `PI_NODE_MODULES`。纯 node 的部分（`layout`、`hscroll`、`keys`）不需要 pi。各扩展用到这些界面的行为由它们自己的集成测试（真实 pi，`script(1)` 伪终端）覆盖。
