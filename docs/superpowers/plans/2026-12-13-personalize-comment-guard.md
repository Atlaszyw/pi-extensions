# personalize：注释拦截 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 模型通过 edit / write 让代码文件的注释行变多时，拒绝这次修改并告诉模型去掉注释重交；系统提示事先说明；`/comments block|allow|status` 可临时放开。

**Architecture:** `comment-scan.ts` 是纯逻辑：按扩展名选注释语法，单遍扫描全文得到注释行，把 edit 应用到原文，比较修改前后。`comment-guard.ts` 挂 pi：`tool_call` 拦 edit / write，`before_agent_start` 加系统提示段，注册 `/comments`。设置放 `personalize.json` 的 `comments` 键。

**Tech Stack:** TypeScript（pi 用 jiti 加载）；`node --test`；pi 1.10.0。

**Spec:** `docs/superpowers/specs/2026-12-13-personalize-comment-guard-design.md`

## Global Constraints

- 包没有 npm 依赖；纯逻辑文件不导入 pi。
- 给模型看的文字（拒绝理由、系统提示段）用英文；给用户看的（通知、命令）用中文，通知以 `[comments] ` 开头。
- 默认模式 `block`；`personalize.json` 的 `comments` 只接受 `"block"` 或 `"allow"`。
- 拒绝理由里最多列 5 行新增注释。
- 提交信息：`personalize: …`，小写开头的一句话。

## Review Focus

- **字符串里的注释符号**：URL 里的 `//`、shell 的 `$#`、`${#a[@]}`，SV 的 `8'hFF`，Rust 的生命周期 `'a`，都不能算注释。→ Task 1 的扫描测试。
- **lint / 综合指令**：`# noqa`、`// eslint-disable-next-line`、`// synopsys translate_off`、第 1 行 shebang 都不算新增注释。→ Task 1。
- **替换文本在原文里对不上**（pi 自己会做模糊匹配）：退回片段比较，不崩溃；片段里新加了注释照样拒绝，没加就放行。→ Task 1 的 `judgeChange` 测试。
- **改写或删除已有注释**：行数不变或变少时放行。→ Task 1。
- **CRLF 文件**：原文是 CRLF、oldText 是 LF 时也能应用。→ Task 1。

---

### Task 1: 纯逻辑 `comment-scan.ts`

**Files:**
- Create: `personalize/extensions/personalize/comment-scan.ts`
- Test: `personalize/test/comment-scan.test.ts`

**Interfaces:**
- Produces:
  - `interface CommentSyntax { line: string[]; block: [open: string, close: string][]; quotes: string[]; hashNeedsSpace?: boolean; docstrings?: boolean }`
  - `interface CommentLine { line: number; comment: string; source: string }`：`line` 从 1 开始；`comment` 是这一行的注释部分（去掉首尾空白）；`source` 是整行（去掉首尾空白），报给模型时用
  - `syntaxFor(path: string): CommentSyntax | undefined`：按小写扩展名或文件名查表
  - `commentLines(text: string, syntax: CommentSyntax): CommentLine[]`：不含指令行
  - `applyEdits(original: string, edits: readonly { oldText: string; newText: string }[]): string | undefined`：先把原文和各段换行统一成 LF；每段 oldText 在原文里恰好出现一次且互不重叠，才按原文位置替换；否则返回 undefined
  - `addedComments(before: string | undefined, after: string, syntax: CommentSyntax): CommentLine[]`：`after` 的注释行数不超过 `before`（undefined 算 0 行）时返回 `[]`；否则返回 `after` 的注释行按 `comment` 文字对 `before` 做多重集合相减后的剩余部分，保持行号顺序
  - `type Change = { kind: "edit"; edits: readonly { oldText: string; newText: string }[] } | { kind: "write"; content: string }`
  - `judgeChange(path: string, original: string | undefined, change: Change): CommentLine[]`：不是代码文件时返回 `[]`。write：`addedComments(original, content)`。edit：没有原文时返回 `[]`（pi 自己会报错）；`applyEdits` 成功时比较整篇；失败时退回到把各段 oldText、newText 分别用 `"\n"` 连接后比较

语言表（扩展名都是小写，文件名精确匹配）：

| 语法 | line | block | quotes | 其他 | 扩展名 / 文件名 |
|---|---|---|---|---|---|
| C 系 | `//` | `/* */` | `"` `'` | | c h cc cpp cxx hpp hh hxx ino m mm java kt kts scala groovy gradle cs dart zig php proto sol scss less |
| JS/TS | `//` | `/* */` | `"` `'` `` ` `` | | js jsx mjs cjs ts tsx mts cts |
| Go | `//` | `/* */` | `"` `'` `` ` `` | | go |
| Rust/Swift | `//` | `/* */` | `"` | | rs swift |
| SV/Verilog | `//` | `/* */` | `"` | | sv svh v vh |
| CSS | — | `/* */` | `"` `'` | | css |
| Python | `#` | — | `"""` `'''` `"` `'` | docstrings | py pyi |
| `#` 系 | `#` | — | `"` `'` | hashNeedsSpace | sh bash zsh fish ksh rb pl pm r tcl mk cmake yaml yml toml nix ex exs jl ps1 conf cfg awk；文件名 Makefile makefile GNUmakefile Dockerfile CMakeLists.txt；扩展名 dockerfile |
| Lua | `--` | `--[[ ]]` | `"` `'` | | lua |
| SQL | `--` | `/* */` | `'` `"` | | sql |
| Haskell/Elm | `--` | `{- -}` | `"` | | hs elm |
| VHDL/Ada | `--` | — | `"` | | vhd vhdl ada adb ads |
| HTML/XML | — | `<!-- -->` | — | | html htm xml xhtml svg xsd xsl |
| Lisp | `;` | — | `"` | | el clj cljs scm lisp |
| ini | `;` `#` | — | — | hashNeedsSpace | ini |

扫描（单遍，状态：代码 / 字符串 / 块注释）：
- 代码状态下按顺序试：块注释开头（先试较长的，如 `--[[` 先于 `--`）→ 行注释符号 → 引号（三引号先于单引号）。
- `hashNeedsSpace`：`#` 只在行首或空白字符之后才开始注释。
- `docstrings`：一行在三引号之前只有空白时，这个三引号字符串当作块注释（结束符是同样的三引号）；否则是普通字符串。
- 字符串：反斜杠转义下一个字符；`"`、`'` 字符串遇到换行就结束（未闭合不拖累后面的行）；三引号和反引号字符串可以跨行。
- 块注释跨几行，每一行都是注释行。一行上有多段注释时算一行，`comment` 是这些片段拼起来的文字。
- 指令（不算注释）：注释文字去掉开头的注释符号后，匹配 `/^\s*(-\*-|noqa\b|type:\s*ignore|pylint:|pyright:|mypy:|fmt:\s*(off|on|skip)|isort:|eslint|prettier-ignore|@ts-|istanbul ignore|c8 ignore|biome-ignore|go:|nolint|NOLINT|clang-format|synopsys|pragma|verilator|cadence|shellcheck|rubocop:|#?region|#?endregion)/`；另外，第 1 行以 `#!` 开头的不算注释。

- [ ] **Step 1: 写失败的测试** `test/comment-scan.test.ts`，断言 `commentLines(text, syntaxFor(name)!)` 返回的行号：
  - JS：`const u = "http://x"; // real` → `[1]`，且 `comment === "// real"`；`` const t = `a // b`; `` → `[]`。
  - 三行 `/* a\n b\n */` 后接 `x();` → `[1, 2, 3]`。
  - SV：`assign a = 8'hFF; // c` → `[1]`；`$display("// no");` → `[]`。
  - Rust：`fn f<'a>(x: &'a str) {}` → `[]`；`/// doc` → `[1]`。
  - shell：`echo $# ${#arr[@]} a#b` → `[]`；`echo hi # c` → `[1]`；`# full` → `[1]`。
  - Python：`def f():\n    """doc\n    more\n    """\n    x = """not doc"""\n    s = "#no"` → `[2, 3, 4]`。
  - 指令：`#!/usr/bin/env python3` 在第 1 行 → `[]`；`x = 1  # noqa: E501` → `[]`；`// eslint-disable-next-line` → `[]`；`// synopsys translate_off` → `[]`；`# -*- coding: utf-8 -*-` → `[]`；`// @ts-expect-error` → `[]`。
  - HTML `<p>a</p> <!-- c -->` → `[1]`；Lua `--[[ a\n b ]]\nx = 1 -- c` → `[1, 2, 3]`；SQL `select '--no' -- c` → `[1]`。
  - `syntaxFor`：`a/b.ts`、`Makefile`、`X.PY` 有语法；`x.md`、`x.json`、`notes.txt`、`noext` 返回 undefined。
  - `applyEdits("a\nb\nc\n", [{oldText:"a",newText:"A"},{oldText:"c",newText:"C"}])` 等于 `"A\nb\nC\n"`；原文 `"a\r\nb\r\n"` 配 `{oldText:"a\nb",newText:"x"}` 得到 `"x\n"`；oldText 找不到，或出现两次，都返回 undefined。
  - `addedComments`：改写（`// old` → `// new`，行数不变）→ `[]`；删除 → `[]`；新加一行 `// why` → 只含它（带行号）；`before` 为 undefined 且有 1 行注释 → 含它；同一句注释从 1 次变 2 次 → 1 项。
  - `judgeChange`：`x.md` 加注释 → `[]`；edit 能应用并加了 `# c` 的 `.py` → 1 项；oldText 对不上原文时，newText 比 oldText 多一行 `// c` → 1 项，没多注释 → `[]`；write 新文件（original undefined）含 `// c` → 1 项。

- [ ] **Step 2: 运行，确认失败**

Run: `cd personalize && node --test test/comment-scan.test.ts`
Expected: FAIL，找不到模块 `comment-scan.ts`

- [ ] **Step 3: 实现 `comment-scan.ts`**（签名、语言表、扫描规则见上）

- [ ] **Step 4: 运行，确认通过**

Run: `cd personalize && npm test`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add personalize/extensions/personalize/comment-scan.ts personalize/test/comment-scan.test.ts
git commit -m "personalize: comment-scan, which lines of a code file are comments, and whether a change adds some"
```

---

### Task 2: 接到 pi 上 `comment-guard.ts`，设置、命令、文档

**Files:**
- Create: `personalize/extensions/personalize/comment-guard.ts`
- Modify: `personalize/extensions/personalize/settings.ts`、`personalize/extensions/personalize/index.ts`
- Modify: `personalize/test/settings.test.ts`、`personalize/test/integration.mjs`
- Modify: `personalize/README.md`、`README.md`（仓库根）、`personalize/package.json`（description）

**Interfaces:**
- Consumes: Task 1 的 `syntaxFor`、`judgeChange`、`CommentLine`。
- Produces:
  - `settings.ts`：`Settings.comments?: "block" | "allow"`；其他值抛出 `Invalid <file>: "comments" must be "block" or "allow"`；`updateSettings` 打补丁时 `comments: undefined` 删除这个键。
  - `registerCommentGuard(pi: ExtensionAPI, store: SettingsStore): void`，在 `index.ts` 里调用。

行为：
- 模式：`store.load().comments ?? "block"`；设置文件读不出来时按 `block`。
- `tool_call`：模式为 `block`，`toolName` 是 `edit` 或 `write` 时，路径按 `ctx.cwd` 解析，读原文（读不到时为 undefined），然后调用 `judgeChange`。结果非空时返回 `{ block: true, reason }`。reason 逐字如下（`<n>` 是新增注释行总数，`<lines>` 是最多 5 行 `  L<line>: <source>`，多出的部分写一行 `  … and <k> more`）：

```
personalize: <edit|write> of <path> rejected: it adds <n> comment line(s):
<lines>
The user does not want comments added to code (this includes docstrings and trailing comments). Resubmit the change without them. Rewording or removing existing comments is fine.
```

- `before_agent_start`：模式为 `block` 时，设置 `event.systemPromptOptions.sections = { ...其余, comments: TEXT }`；模式为 `allow` 时去掉 `comments` 段。TEXT 逐字：`Do not add comments when writing or editing code: no new comment lines, docstrings or trailing comments. Rewording or removing existing comments is fine. An edit or write that adds comments to a code file is rejected.`
- `/comments`：`block` / `allow` 写入设置，并通知 `[comments] 已改为 <模式>：<说明>`；`status` 通知 `[comments] 当前：<block 拦截 | allow 放开>（来源：personalize.json | 默认）`，设置文件无效时附上原因；不带参数且有 UI 时用 `ctx.ui.select` 选 block / allow；其他参数通知 `[comments] 不认识 <参数>，可用：block、allow、status`。参数可 Tab 补全。

- [ ] **Step 1: 写失败的测试**
  - `settings.test.ts`：`updateSettings(file, { comments: "allow" })` 之后 `loadSettings` 等于 `{ comments: "allow" }`；`{ comments: "maybe" }` 被拒，报错匹配 `/comments/`。
  - `integration.mjs`：mock 服务器加一个通用触发：最后一条用户消息匹配 `/TOOLCALL (\w+) (\{.*\})$/` 时，像 READFILE 那样发出这个工具调用（名字、参数取自匹配）。另外记录最近一次请求的系统提示（`body.messages` 里 role 为 `system` 或 `developer` 的文本）到 `lastSystem`。新用例：
    1. `"an edit that adds a comment is rejected and the file stays as it was"`：`workDir/code.py` 写入 `x = 1\n`；prompt `TOOLCALL edit {"path":"code.py","edits":[{"oldText":"x = 1","newText":"# set x\nx = 1"}]}`；之后存在一个 role 为 `toolResult`、`isError` 为 true 的 `message_end`，文字包含 `rejected: it adds 1 comment line` 和 `L1: # set x`；文件内容仍是 `x = 1\n`；`lastSystem` 包含 `Do not add comments`。
    2. `"/comments allow lets the same edit through and drops the prompt section"`：`/comments allow` 后，`personalize.json` 等于 `{ comments: "allow" }`；同样的 prompt 之后，文件内容是 `# set x\nx = 1\n`；`lastSystem` 不含 `Do not add comments`；`/comments status` 的通知包含 `allow`。
    3. `"a write of a new file without comments goes through"`：prompt `TOOLCALL write {"path":"new.ts","content":"export const a = 1;\n"}` 之后文件存在；再 prompt 写 `new2.ts` 且内容含 `// why` 时，文件不存在，工具结果是错误。

- [ ] **Step 2: 运行，确认失败**

Run: `cd personalize && npm test && npm run test:integration`
Expected: 新加的设置用例和三条集成用例 FAIL，其余 PASS

- [ ] **Step 3: 实现**：`settings.ts` 加 `comments` 键；写 `comment-guard.ts`；在 `index.ts` 里调用，并更新头注释的功能列表。

- [ ] **Step 4: 运行，确认通过**

Run: `cd personalize && npm test && npm run test:integration && npm run test:resume`
Expected: 全部 PASS

- [ ] **Step 5: 文档**
  - `personalize/README.md`：功能表加一行"注释拦截"（命令 `/comments`）。设置文件示例加上 `"comments": "block"`。新增一节，写清楚：
    - 规则：注释行变多就拒绝；改写、删除已有注释放行；新文件里的注释都算新增；docstring 算注释。
    - 哪些文件检查：按语言列表；哪些不检查：Markdown、文本、JSON 等。
    - 不算注释的指令。
    - 模型会看到什么：拒绝理由，以及系统提示里的那句话。
    - `/comments` 的用法。
    - 已知限制：用 bash 写的文件不检查；pi 自己模糊匹配时退回片段比较；读不到的已有文件被 write 覆盖时当新文件处理；按行扫描，不是语法解析，少见写法可能误判。
    
    同时更新"测试"一节（数量）和"文件"清单。
  - 根 `README.md`：personalize 那一行加上这项功能和 `/comments`。
  - `package.json` 的 description 末尾加 `; edits that add comments to code are rejected`。

- [ ] **Step 6: Commit**

```bash
git add personalize README.md
git commit -m "personalize: comment-guard, an edit or write that adds comments to code is rejected and the model is told why; /comments allow lifts it"
```
