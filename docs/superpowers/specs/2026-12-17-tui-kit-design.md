# 公共界面库 tui-kit，统一两个浮窗和窗口内的快捷键（设计）

日期：2026-12-17。规模：项目（新目录 + 两个插件的界面改写 + 文档和测试）。取代 `2026-12-09-intercom-group-panel-mouse-design.md` 和 `2026-12-10` 前后“全部用鼠标、不要快捷键”的决定，只在窗口内的按键这一点上取代；鼠标操作全部保留。

## 为什么

- 用户原话：“请整理几个插件的UI绘制逻辑，统一整理出一个公共的UI库供所有插件调用使用”；追问后：“浮窗的的差异也统一，适当给出操作快捷键，使用一套逻辑”；“只在窗口内生效，按你的方案写设计文档”。
- 现状：真正画交互界面的只有 bg-process（`[Processes]` 栏、监视区、进程面板）和 intercom（`[Group chat]` 按钮、聊天窗口、组面板）。两边各写了一套几乎相同的东西：点击区域（bg-process `ui.ts` 的 `Seg/Hit/hitAt/draw` 和 intercom `hits.ts` 的 `lineHits/hitAt`）、按段换行（`flow` 和 `tabs.ts` 的 `layoutTabs`，同一个算法）、“按下就认领鼠标”的点击处理、`[按钮]` 和 `(•)` 单选的样式、圆角边框、浮窗尺寸（都是 90% 宽、85% 高、四周留 1）、全屏模式提示、焦点被拿走时让位。
- 两个浮窗外观有差异：关闭按钮（`[Close]` 在顶边 vs `[Back to session]` 在框内第一行）、操作结果的位置（底边 vs 输入框上方）、窗口太小时（只剩 `[Close]` vs 去掉边框）。
- 目的（我的理解，用户未反对）：以后改界面或加新插件不再复制这些代码；各插件的窗口长得一样、按键一样。

## 目标

1. 仓库根目录新建 `tui-kit/`，放所有插件共用的界面代码；bg-process 和 intercom 改用它，删掉各自的重复实现。
2. 两个浮窗按同一套规则画：顶边标题 + 右端 `[Close]`，底边显示操作结果或按键提示，同样的尺寸、同样的小窗口画法、同样的让位行为。
3. 窗口内加快捷键，按键表定义在库里，两个窗口共用；每个画面底边列出此刻可用的键，提示和实际行为出自同一张表。
4. 所有鼠标操作照旧可用。

## 非目标

- 打开窗口的快捷键、斜杠命令：不加。窗口还是只能点输入框下面的按钮打开，所以仍只在全屏模式（`tuiMode: fullscreen`）下可用。
- 常规模式下打开窗口：不做（打开要点按钮，常规模式没有鼠标）。
- subagents、personalize：不动。subagents 只画工具调用的结果（`Text`/`Container`），personalize 只用 pi 的 `notify`/`select` 和 /resume 里一行标记，没有可共享的东西。
- 监视区（输入框上方）和输入框下面的按钮栏：不加按键，它们从不拿键盘焦点。
- 把界面改用 pi-tui 自带的 `Box`/`Stack`/`MouseRegion`/`ScrollView` 组件：不做（见“方案”）。

## 反目标（做到了也算失败）

- 窗口里的任何按键漏到底下的会话。尤其是 Esc（会话里 Esc 会中断正在跑的一轮，空闲时连按两下触发 pi 的 double-Esc 动作）和 Ctrl+C（会话里按一下清空输入框，连按两下退出 pi）。
- 不可撤销的操作（结束进程、清除已结束的进程、解散组、发送给选中的对象以外的人）被一个键误触发。
- 用了 zellij 默认会截走的键：Ctrl+G/P/T/N/S/O/H/Q，以及大多数 Alt 组合。
- 底边提示写的键和实际起作用的键对不上。
- 部署方式变复杂：服务器上还是只要 pi，不要 node/npm，`./install.sh` 照旧。

## 约束

- 各包没有 npm 依赖。pi 从仓库目录就地加载各包（`install.sh` 对每个包 `pi install <目录>`），部署是拷整个文件夹。
- pi 用 jiti 加载扩展：`moduleCache: false`，每个扩展各自加载一份模块；`@earendil-works/pi-tui` 等由 jiti 的 alias（或打包版的 virtualModules）解析，对 jiti 加载的每个文件都生效，不限于包目录内。**这一点要在动手前用真实的 pi 验证**（见“风险”）。
- pi 把键交给获得焦点的浮窗（`TUI.handleInput` → `focusedComponent.handleInput`，Esc 和 Ctrl+C 也在内），`capturesViewportInput = true` 时全屏视口的 PgUp/PgDn 也交给它。扩展输入监听（`ctx.ui.onTerminalInput`）排在焦点组件之前，可以吞掉按键。
- `ctx.ui.custom` 的工厂函数拿到 `keybindings`（`KeybindingsManager`：`matches(data, id)`、`getKeys(id)`）。pi 的按键名里，`tui.select.cancel` 默认是 `escape` 和 `ctrl+c` 两个键。
- 测试照现有习惯：不依赖 pi 的纯逻辑用 `node --test` 直接跑；用到 pi 的界面靠集成测试（`script(1)` 开伪终端跑真实 pi）。

## 方案（考虑过的做法）

1. **仓库根目录一个共享目录，各插件按相对路径 import（选定）。** 一份源码，改一处两边生效；不需要构建、npm 或同步脚本。代价：插件目录不能脱离仓库单独拷走使用（现在的部署本来就是拷整个文件夹）。`tui-kit/` 没有 `"pi"` 清单，`install.sh` 不会把它当包装。
2. **库的源码复制进每个插件，用同步脚本 + 检查测试防止分叉**（像 dv-tools 的 covq `sync.sh`）。每个插件仍然自包含，但同一份代码在仓库里有多份，改动要记得同步。只有方案 1 的跨目录 import 在 pi 里行不通时才用它，作为退路。
3. **改用 pi-tui 自带的组件**（`Box`、`HStack/VStack`、`MouseRegion`、`ScrollView`）拼界面。pi-tui 没有带标题和按钮的边框，也没有“一行里多段各自可点”的排版，这两样还得自己写；现有界面全是按行拼字符串、记绝对坐标，换组件等于重写两个窗口，风险大、收益小。不采用。

另外两个已定的选择：浮窗外观一起统一（用户选的）；快捷键只在窗口内生效（用户选的）。

## 设计

### 1. 目录和引用

```
tui-kit/
  package.json        # "type": "module"，"scripts": {"test": ...}；没有 "pi" 清单，没有依赖
  README.md           # 用法、按键表、鼠标和按键的约定、怎么给新插件用
  layout.ts           # 纯排版，不 import pi
  keys.ts             # 按键表（动作、默认键、提示文字），不 import pi
  widgets.ts          # 用 pi-tui 和 Theme 的部分
  test/
```

插件里写 `import { ... } from "../../../tui-kit/widgets.ts"`（从 `<包>/extensions/<名>/` 出发）。根目录 README 的表格和“目录约定”、`docs/deploy.md` 写明：`tui-kit/` 是 bg-process 和 intercom 运行时要用的目录，和各包一起放在仓库里，不能单独拷走某个插件目录。

### 2. 纯排版层（`layout.ts`，不依赖 pi）

把两边的重复实现合成一份，宽度函数由调用方传入（界面里传 pi-tui 的 `visibleWidth`，测试里传简单实现）：

- `Seg<A>`：一段文字，`text`、`style`、可选的 `click: A`。`style` 是与主题无关的样式名（例如 `button`、`buttonWarn`、`radioOn`、`radioOff`、`tab`、`tabCurrent`、`tabUnread`、`label`、`dim`、`muted`、`accent`、`warning`、`error`），这样 intercom 的 `panel.ts` 这类不 import pi 的模块也能直接产出段，并被单元测试；需要特殊着色时允许传函数。
- `Hit<A>`、`hitAt(hits, x, y)`：点击区域（行、起止列、动作）和按坐标查找。
- `flow(segs, width, gap = 2)`：按段换行，段不截断，一段比整行还宽时独占一行。合并 bg-process 的 `flow` 和 intercom 的 `layoutTabs`。
- `place(segs, row, col, limit, measure)`：把一行段从第 `col` 列画起，返回画好的文字和点击区域（超过 `limit` 的部分不可点）。合并 bg-process 的 `draw` 和 intercom 的 `lineHits`。
- 横向滚动：bg-process 的 `hscroll.ts`（`hStep`、`hMarker`、`maxOffset`、`hWindow`）整体搬进来，测试一起搬。
- 浮窗尺寸：`FLOAT_OVERLAY`（居中、宽 90%、最高 85%、边距 1）和 `floatRows(terminalRows)`（窗口实际拿到的行数）。

### 3. 按键表（`keys.ts`，不依赖 pi）

一张表，每个动作有：名字、默认键、优先使用的 pi 按键名（有合适的就用，这样用户在 pi 里改过的键也生效）、底边提示里的写法。窗口每个画面声明“此刻支持哪些动作、各做什么”，库负责匹配按键和生成提示，提示永远只列出声明了的动作。

| 动作 | 默认键 | pi 按键名 | 说明 |
|---|---|---|---|
| back | Esc | 不用 pi 的名字，固定 `escape` | 返回上一层；已在最外层时关闭窗口。`tui.select.cancel` 默认还包含 Ctrl+C，不能用（见反目标） |
| pageUp / pageDown | PgUp / PgDn | `tui.select.pageUp` / `tui.select.pageDown` | 翻页 |
| top / bottom | Ctrl+Home / Ctrl+End | `tui.altScreen.top` / `tui.altScreen.bottom` | 到最早 / 到最新（日志里是“跟随新输出”） |
| up / down | ↑ / ↓ | `tui.select.up` / `tui.select.down` | 选上一个 / 下一个，或滚一行 |
| confirm | Enter | `tui.select.confirm` | 打开选中的项 |
| nextTab / prevTab | Tab / Shift+Tab | `tui.input.tab` / 固定 `shift+tab` | 切换标签页 |
| left / right | ← / → | 固定 `left` / `right` | 左右滚动（`tui.editor.cursorLeft` 还包含 Ctrl+B，不用） |

规则：

- 窗口声明了的动作才响应；没声明的键：没有输入框的窗口直接吞掉，有输入框的窗口交给输入框。除下面“例外”两条外，任何键都不会漏到底下的会话。
- Ctrl+C 不绑定任何动作，在窗口里什么也不做（保持现状）。
- 不可撤销的操作（结束进程、清除已结束的、解散组、改设置、选发送对象）不配键，只能点。
- 底边提示由同一张表生成，键的写法取实际生效的键（有 pi 按键名的用 `keybindings.getKeys`）：
  - 只列**此刻真正起作用**的动作：例如 ←→ 只在有行超出宽度时列，Tab 只在不止一个标签页时列，Ctrl+End 在日志里只在停住（没在跟随）时列。窗口在声明动作时同时给出它此刻是否可用，匹配和提示用同一个判断。
  - 有输入框的画面可以追加输入框自己的键作为提示项，键取自 `tui.input.submit`（发送）和 `tui.input.newLine`（换行），只做提示，不经过按键表匹配。
  - 顺序：back 永远第一，然后按画面声明的顺序；底边放不下时从末尾截断，以 `…` 结尾。
- 例外（接受并写进 README）：pi 自己在扩展之前处理的键（目前是全屏模式的记录搜索 Ctrl+Shift+F）窗口拦不住，它会打开 pi 的搜索框并拿走焦点；点窗口下方露出的另一个插件的按钮也会拿走焦点。这两种情况窗口都按“让位”关闭，所以让位提示要用中性措辞（例如 `Process panel closed: something else in pi took the keyboard`），不能说成“会话在等你回答”。不为区分这两种情况在插件之间共享状态。

### 4. 组件层（`widgets.ts`，用 pi-tui 和 Theme）

- **样式**：样式名到主题颜色的映射，和现在的颜色一致（按钮 accent、警告按钮 warning、选中的单选 bold accent、未选 muted、当前标签 bold accent、有未读的标签 bold warning、其余 muted，等等）。提供 `button(label, click, tone?)`、`radio(label, chosen, click)`、`tab(label, state, click)`、`label(text, tone?)` 这些段的构造函数。
- **边框 `frame`**：输入宽度、高度、标题、正文行、底边内容，输出整框并记下 `[Close]` 的点击区域：
  - 顶边 `╭─ 标题 ──── [Close] ─╮`，标题过长时截断，`[Close]` 永远在。
  - 两侧 `│…│`，正文行截断或补齐到框内宽度；正文里可以有 `├─ 说明 ──┤` 分隔线。
  - 底边 `╰─ 内容 ────╯`：有操作结果时显示结果（`info` 用 accent，`problem` 用 warning），直到下一次点击或按键；没有时显示当前画面的按键提示（dim）。
  - 窗口太小（宽 < 30 或高 < 8，取两边现在的较大值）：不画边框，只画一个 `[Close]`。
- **`FloatingWindow` 基类**：两个浮窗都继承它。
  - `capturesViewportInput = true`；`focused` 的 setter 在失去焦点时回调（让位）。
  - 鼠标：减去边框偏移，左键按下在可点区域上时认领（`{ handled: true, render: false }`），点击时分发动作（带双击次数），滚轮交给子类；其它鼠标事件不认领，保留选字。
  - 按键：先按当前画面声明的动作匹配，匹配上就执行；否则交给子类的“其余按键”（聊天窗口交给输入框，进程面板什么也不做）。每次按键或点击都清掉上一次的操作结果。
  - 渲染：子类给出标题、正文行（带点击区域）、底边的操作结果和当前声明的动作，基类负责边框和提示。
- **`openFloating(ui, options, build)`**：打开浮窗并返回一个 Promise，统一处理现在两边各写一遍的东西：`overlay` 选项、`done`/关闭/已销毁几个标志、pi 在 reload 或切换会话时直接销毁组件、失去焦点时延后一拍关闭并 `notify`（文字由调用方给，例如 `Process panel closed: this session is waiting for your answer`）。
  - **Esc 防漏**：窗口因为 Esc 关闭后，用 `ui.onTerminalInput` 在 1 s 内（复审后由 400 ms 改为 1 s：按住键到开始重复要等 500–660 ms）吞掉接着来的 Esc，然后注销监听。按住 Esc 或连按几下，第一下返回，最后一下关窗，多出来的不会中断会话正在跑的一轮。
- **`ButtonBar`**：输入框下面的一行按钮（`setWidget` 用），段 + 点击；非全屏模式时改为一句 dim 提示，两个插件的提示统一成 `<什么> works with the mouse, in pi's fullscreen mode (TUI mode in /settings)` 的句式。
- **`clean(text)` / `cleanLabel(text)`**：去掉别处写进来的文字里的转义序列和控制字符（从 intercom 搬来，用 pi-tui 的 `stripTerminalSequences`、`replaceControlCharacters`）。

### 5. 统一后的两个窗口

进程面板（列表画面）：

```
╭─ Background processes  2 running, 3 in all ───────────── [Close] ─╮
│ ›● p1  build    running  0:42  make -j8 …                         │
│  ✓ p2  test     exited 0 1:05  pytest …                           │
├─ p1 build · /tmp/…/p1.log ────────────────────────────────────────┤
│   …最后几行输出…                                                   │
├───────────────────────────────────────────────────────────────────┤
│ [View log]  [Stop p1]  [Clear finished]                           │
│ Monitor  (•) on  ( ) off                                          │
│ Periodic checks  (•) auto  ( ) off  ( ) every 10m                 │
╰─ Esc close · ↑↓ select · Enter log · PgUp/PgDn page · Ctrl+Home/End… ╯
```

聊天窗口：

```
╭─ intercom · proj ─────────────────────────────────────── [Close] ─╮
│[Groups]                                  ★ planner ●  a ●  c ●    │
│[All]  [#alpha]  [#beta 3]                                         │
│10:02 planner → #alpha  先把接口定下来                             │
│To  (•) #alpha  ( ) a  ( ) c  ( ) planner                   [Send] │
│ 输入框                                                            │
╰─ Esc close · Enter send · Shift+Enter new line · Tab tab · PgUp/Pg… ╯
```

各画面的按键（没列出的动作在该画面不响应）：

| 画面 | back (Esc) | up/down | pageUp/Down | top/bottom | confirm (Enter) | next/prevTab | left/right |
|---|---|---|---|---|---|---|---|
| 进程列表 | 关闭窗口 | 选上/下一个进程 | 按页选进程 | 第一个/最后一个进程 | 打开选中进程的日志 | – | 命令列左右滚 |
| 进程日志 | 回列表 | 滚一行 | 翻页 | 到顶 / 跟随 | – | – | 左右滚 |
| 聊天 | 关闭窗口 | –（归输入框） | 时间线翻页（翻到顶继续加载更早的，和滚轮一样） | 最早已加载 / 最新 | –（Enter 是输入框的发送） | 切标签 | –（归输入框） |
| 组面板 | 列表层回聊天；命名、编辑、确认解散时等于 `[Cancel]` | – | 面板翻页 | 面板顶 / 底 | –（命名时 Enter 照旧提交名字） | 切标签（和点标签一样，先关面板） | – |

其余统一项：

- **关闭按钮**：两个窗口都是顶边右端的 `[Close]`。intercom 原来框内第一行右端的 `[Back to session]` 去掉，第一行只剩 `[Groups]` 和会话列表。
- **返回上一层的按钮和 Esc 是同一个动作**，按钮统一叫 `[Back to …]`：进程日志的 `[Back to list]` 不变；组面板列表层原来的 `[Close]` 改名 `[Back to chat]`，免得和窗口的 `[Close]` 混淆。
- **操作结果**：都写在底边。intercom 原来在输入框上方的那一行（发送被拒、加载更早消息的结果、保存结果、组被解散的提示）移到底边；发送被拒、出错这类用 problem 色，其余用 info 色。
- **intercom 框内最后一行的灰色帮助文字去掉**，由底边的按键提示代替。组面板原来放在那一行的操作说明（例如 `Click a box to add or remove a member, ☆ to make the leader, then [Save] or [Cancel]`）移到面板自己的标题行下面，作为一行 dim 文字。
- **窗口太小**：两个窗口都只剩 `[Close]`。
- **让位**：键盘焦点被别处拿走时（底下的会话弹出问题或确认框，或上面“例外”里的两种情况），两个窗口都自动关闭并用中性措辞提示一句（现状是“会话在等你回答”，改由 `openFloating` 统一做）。
- **聊天草稿保留**：Esc 让误关变得容易，所以聊天窗口关闭时（不管怎么关的）输入框里没发出去的文字，连同它所在的标签页和那个标签页选中的发送对象，一起留在这个会话的内存里；下次在同一个会话里打开时，回到那个标签页、选回那个对象、放回草稿。那个对象已经不在了，就走现有的“对象没了”规则（不发送，提示对象变了，草稿留着）。会话被换掉或 reload 后不保留。

**发送安全**（反目标里“发给选中对象以外的人”的具体做法）：

- **切了标签页之后的第一次发送要确认**：输入框里有字时切换标签页（按 Tab/Shift+Tab 或点标签，一视同仁），发送对象变成了新标签页的对象；之后第一次 Enter 或 `[Send]` 不发送，草稿留着，底边提示 `Not sent: the tab changed, so the target is now [#alpha]. Check it, then send again`；再发一次才真正发出。没切标签、或切的时候输入框是空的，照常发送。
- **建组时的组名不和草稿混在一起**：点 `[+ New group]` 进入命名时，输入框里已有的文字先收起来，输入框清空给组名用；命名结束（`[Next]` 成功、`[Cancel]`、Esc、Tab 或点标签离开面板）时，打的组名丢掉，收起来的文字放回输入框。窗口在命名时关闭，保存的草稿是收起来的那段文字，不是组名。这样 Esc 取消命名后再按 Enter，不会把组名当消息发出去。

### 6. 两个插件的改动

bg-process：

- `ui.ts`：`Seg`、`Hit`、`flow`、`draw`、`mouse`、`button`、`radio`、`label`、边框和 `PANEL_OVERLAY`/`panelRows` 删掉，改用 tui-kit。`ProcessBar` 改用 `ButtonBar`，`MonitorWidget` 用库的段和点击处理（外观不变，不加键），`ProcessPanel` 继承 `FloatingWindow`，声明列表和日志两个画面的动作。
- `hscroll.ts` 和 `test/hscroll.test.ts` 搬到 tui-kit。
- `index.ts` 的 `openPanel` 改用 `openFloating`。

intercom：

- `chat.ts`：`ChatView` 继承 `FloatingWindow`；顶栏、标签行、“To” 一行用库的段和 `flow`；`chatButton` 改用 `ButtonBar`；`WINDOW_OVERLAY`/`windowRows`、自己的边框和点击处理删掉；`openChat` 改用 `openFloating`；加草稿保留。
- `hits.ts` 和 `test/hits.test.ts` 删掉（并入 tui-kit 的测试）；`tabs.ts` 的 `layoutTabs` 和 `TAB_GAP` 删掉，改用 `flow`，`tabLabel` 留在 intercom。
- `panel.ts`：`PanelSegment`/`PanelStyle` 换成 tui-kit 的 `Seg` 和样式名；`[Close]` 改名 `[Back to chat]`；`hint()` 的内容改为面板里的一行；加一个“返回”入口给 Esc 用（列表层关面板，其余层等于取消）。

### 7. 文档

- `tui-kit/README.md`：两层各提供什么、按键表和画面声明的写法、“鼠标为主，按键只在窗口内、不可撤销的操作不配键、不能漏键”的约定、给新插件的最小示例。
- `bg-process/README.md`、`intercom/README.md`：去掉“没有快捷键”“这些键什么也不做”的说法，写上各画面的按键；更新窗口示意图（`[Back to session]` → `[Close]`、底边、组面板的 `[Back to chat]`）、操作表、组面板说明。
- 根目录 `README.md`：表格里两个包的描述（“全部用鼠标操作” → 鼠标操作、窗口内有快捷键），目录约定里加上 `tui-kit/`。
- `docs/deploy.md`：说明 `tui-kit/` 必须和各包一起留在仓库文件夹里。

### 8. 测试和验证

- `tui-kit/test/`：`flow`、`place`、`hitAt`、横向滚动（从两个插件搬来的用例加新用例）；按键表（动作匹配、没声明的动作不响应、提示只列声明的动作、提示和匹配用同一组键）；边框渲染（标题截断、`[Close]` 的点击区域、底边结果和提示的切换、窗口太小时的画法）。用到 pi-tui 的测试通过一个 Node 模块解析钩子从本机装的 pi 里找到 `@earendil-works/pi-tui`，找不到 pi 时跳过并说明。
- intercom 的 `panel.test.ts`、`tabs.test.ts` 跟着改。
- 集成测试：
  - bg-process：原来的 “no key does anything there” 改成：日志里 Esc 回列表、列表里 Esc 关窗；Ctrl+C、q、x 什么也不做；Esc 关窗时连按的 Esc 不会中断会话正在跑的一轮；↑↓ 和 Enter 打开日志。`[Close]` 照旧。
  - intercom：原来的 “no key closes the window” 改成：Ctrl+C 两次不关窗、不漏到会话；Tab 切标签；PgUp 翻页；Esc 关窗，会话里的草稿还在；再打开时聊天窗口的草稿、标签页和发送对象都回来了。切标签后第一次发送被拦下、第二次才发出；命名时按 Esc，组名不留在输入框里。`[Back to session]` 全部改成 `[Close]`。
  - intercom 的 `panel.test.ts` 或新单元测试覆盖：命名开始时收起草稿、结束时放回。
  - bg-process 有约 2/8 的伪终端用例本来就会超时（main 上也是），比对时和 main 的完整运行对照。
- 手工检查：在 zellij 里用真实 pi 打开两个窗口，宽窄各看一次，确认外观一致、键在 zellij 里收得到（Ctrl+Home/End、Shift+Tab）。

## 风险

- **跨目录 import 在 pi 里是否可用**：已验证（2026-12-17）：一个扩展 import 了它目录外、再 import `@earendil-works/pi-tui` 的文件，在本机 pi 1.10.0 和 1.9.1（npm 安装版，走 alias）下都正常加载，`visibleWidth`、`truncateToWidth` 结果正确。没验证的是单文件版 pi（走 virtualModules），部署到用单文件版的服务器前在那里确认一次；不行就改用方案 2（同步副本）。
- **每个扩展各自加载一份 tui-kit**（`moduleCache: false`）：库里不能有需要在插件之间共享的模块级状态。目前的设计没有（Esc 防漏是每个窗口自己的）。
- **zellij 截键**：Ctrl+Home/End、Shift+Tab 在 zellij 默认配置下应该能到 pi，手工检查时确认；收不到的话只是少一个键，鼠标照常可用。
- **输入框失去的键**：聊天窗口里 PgUp/PgDn、Tab、Ctrl+Home/End 归窗口，不再到输入框（输入框原来用 PgUp/PgDn 在长草稿里翻页，Tab 在这里本来就没有补全）。

## 用户定下的

- 建一个所有插件共用的界面库，现有插件改用它。
- 两个浮窗的外观差异一起统一。
- 加快捷键，所有窗口一套逻辑；只在窗口打开后生效，不加打开窗口的快捷键。

## 我做的判断（可以改）

- 库放在仓库根目录 `tui-kit/`，按相对路径 import（方案 1）。
- 统一后的具体样子：`[Close]` 在顶边、底边放操作结果或按键提示、小窗口只剩 `[Close]`、组面板的 `[Close]` 改名 `[Back to chat]`。
- 上面的按键表和各画面的分配；Esc 用固定键而不是 `tui.select.cancel`（避开 Ctrl+C）；不可撤销的操作不配键。
- Esc 关窗后 1 s 内的 Esc 被吞掉（复审后由 400 ms 改为 1 s）。
- 聊天窗口关闭时保留草稿，连同标签页和发送对象一起恢复。
- 输入框有字时切了标签页，第一次发送被拦下确认（Tab 和点击一样）；命名组时先收起草稿、结束后放回。
- 底边提示只列此刻起作用的键，可以带上输入框的发送和换行键，放不下时 Esc 优先。
- Ctrl+Shift+F 和点另一个插件的按钮拦不住，接受并写进 README，让位提示改成中性措辞。
- subagents、personalize 不动；监视区和按钮栏不加键。

## 留给实现者

- 样式名的具体列表、函数和类型的最终命名、`FloatingWindow` 子类接口的细节。
- pi-tui 测试解析钩子的具体做法。
- 每条 intercom 提示归 info 还是 problem。
- 拆成几步提交、先改哪个插件（建议先建库并让 bg-process 用上，再改 intercom）。
