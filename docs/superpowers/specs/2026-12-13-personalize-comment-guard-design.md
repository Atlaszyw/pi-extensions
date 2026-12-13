# personalize：拦截模型往代码里加注释

日期：2026-12-13　状态：已获批准（简短设计）

## 意图

模型写代码、改代码时总爱加解释性注释，用户不想要。模型通过 edit / write 修改代码文件时，只要新加了注释，这次修改就被拒绝，模型看到原因后重新提交不带注释的版本。

## 目标 / 非目标

- 目标：edit / write 让代码文件的注释行变多时，修改不落盘，工具返回错误，错误里列出新增的注释行（最多 5 行）。
- 目标：事先在系统提示里告诉模型不要加注释，少浪费重试的轮次。
- 目标：`/comments block | allow | status` 可以临时放开；设置存在 `personalize.json` 的 `comments` 键，默认 `block`。
- 非目标：用 bash 写的文件（heredoc、`sed -i`、脚本）不检查，pi 看不到这些写入。
- 非目标：不自动删除注释（用户选了拒绝重来）。
- 反目标：把代码误判成注释，挡住正常修改（字符串里的 `//`、`#`，shell 的 `$#`，SV 的 `8'hFF`）；拦下改写或删除已有注释。

## 做法比较

- **拒绝，让模型重来（选定）**：修改不落盘，模型看到原因和新增的注释行后重交。偶尔多一轮。
- 自动删掉新增注释后落盘：不多一轮，但行尾注释、块注释删起来容易误伤代码，模型也学不会。未选。
- 只在系统提示里要求：模型常常不听。只作为辅助。

判断"加了注释"的做法：
- **整个文件修改前后的注释行数比较（选定）**：把 edit 的各段替换应用到文件原文上，得到修改后的全文，按语言扫描前后两份全文。注释行变多就拒绝。块注释、字符串的起止状态从文件开头算起，不会因为片段从字符串或注释中间开始而误判。
- 只比较 oldText / newText 片段：片段可能从字符串、块注释中间开始，扫描状态不可靠。只作为退路：替换文本在原文里对不上时（pi 自己会报错）才用。
- 真正的语法解析器：包里不能带 npm 依赖，没有。未选。

## 设计

### 规则

- 只检查代码文件，按扩展名（及 `Makefile`、`Dockerfile` 等文件名）识别语言。Markdown、纯文本、JSON、CSV 和认不出的扩展名都不检查。
- 注释行：含有注释内容的行。块注释跨几行就算几行。Python 的 docstring（行首就是三引号字符串）算注释。
- 修改后的注释行数 > 修改前 → 拒绝。新建文件（写之前不存在）没有"修改前"，出现任何注释都算新增。改写已有注释（行数不变）、删除注释都放行。
- 报给模型的"新增注释行"：修改后的注释行里，文字不在修改前注释行中的那些（按多重集合相减），最多列 5 行，带行号。
- 不算注释的指令：shebang（第 1 行 `#!`）、`-*- coding -*-`，以及 lint、类型检查、格式化、综合和仿真工具的指令，例如 `noqa`、`type: ignore`、`pylint:`、`eslint-`、`@ts-`、`prettier-ignore`、`go:`、`nolint`、`NOLINT`、`clang-format`、`synopsys`、`pragma`、`verilator`、`shellcheck`、`region`。

### 语言

- `//` 和 `/* */`：C/C++、Objective-C、Java、Kotlin、Scala、Go、Rust、Swift、C#、Dart、Zig、JS/TS、SystemVerilog/Verilog、PHP、proto、Solidity、SCSS/Less；CSS 只有 `/* */`。
- `#`：Python、shell（sh/bash/zsh/fish）、Ruby、Perl、R、Tcl、Makefile、CMake、YAML、TOML、Nix、Elixir、Julia、PowerShell、Dockerfile、conf/cfg。`#` 只在行首或空白之后才开始注释（`$#`、`${#x}` 不算）。
- `--`：Lua、SQL（另有 `/* */`）、Haskell（另有 `{- -}`）、VHDL、Ada。
- `<!-- -->`：HTML、XML、SVG。
- `;`：Lisp 系（el、clj、scm、lisp）、ini（另有 `#`）。
- 字符串按语言跳过：SV/Verilog 和 Rust 只认 `"`，其他 C 系认 `"` 和 `'`，JS/TS 加反引号，Go 加反引号，Python 加三引号；反斜杠转义。

### 接到 pi

- `tool_call`：`edit`（`{ path, edits: [{ oldText, newText }] }`，pi 已经规范化过）和 `write`（`{ path, content }`）。路径相对 `ctx.cwd`。读不到原文件时：edit 交给 pi 自己报错，不拦；write 当作新建。codemode 等工具发起的嵌套调用同样检查。
- 拒绝：返回 `{ block: true, reason }`，reason 用英文写给模型（与 bg-process 一致）：哪个文件、新增了几行注释、列出的行，以及"去掉它们重新提交；改写或删除已有注释可以"。
- 系统提示：`before_agent_start` 里加 `systemPromptOptions.sections.comments`（模式为 `block` 时），一句英文：写代码和改代码时不要加注释（包括 docstring 和行尾注释），加了注释的 edit / write 会被拒绝。
- `/comments`：`block` / `allow` 写入 `personalize.json` 的 `comments` 键；`status` 显示当前模式和来源；不带参数时交互选择。设置文件格式不对时按默认 `block`，命令报出文件和原因。

## 留给实现者

- 纯逻辑（语言表、扫描器、应用 edit、比较）放一个不依赖 pi 的文件，用 `node --test` 测；挂接 pi 的部分放功能模块。
- edit 应用：各段按原文定位（每段在原文中唯一，不重叠），换行统一成 LF 后匹配；对不上时退回片段比较。
