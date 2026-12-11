# bg-process 拦截重定向和 tail；移除 zellij-shell —— 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `process start` 的命令如果把输出重定向到文件，或者用了 tail，就拒绝启动，并告诉 agent 怎么改；同时从仓库里移除 zellij-shell。

**Architecture:**
- 在 `manager.ts` 的 `scanShell` 那一次扫描里，多收集两样东西：stderr 重定向的目标文件，以及命令位置上的 `tail`。新增导出函数 `detectDivertedOutput` 返回结果。
- `index.ts` 现有的 `tool_call` 处理函数遇到 `process` 工具的 `start` 时调用它，有问题就返回 `{ block: true, reason }`。

**Tech Stack:** TypeScript（node 直接剥离类型运行）、`node:test`，pi 1.9 扩展 API。

**Spec:** `docs/superpowers/specs/2026-12-11-bg-redirect-tail-guard-design.md`

## Global Constraints

- bg-process 只 import node 内置模块和 pi 自带的包；`package.json` 不加依赖。
- 包之间互不依赖。
- 给模型看的文字用英文，README 用中文。
- 开关的环境变量名就是 `PI_BG_PROCESS_ALLOW_REDIRECT`，值为 `1` 时关闭这条拦截。`PI_BG_PROCESS_ALLOW_SHELL_BG` 仍然只管 `&`。
- 只拦 `process` 工具的 `action: "start"`。bash 工具和 `process` 的其他 action 一律不拦，包括 `output` 带 `tail` 参数的调用。
- 工作区里有与本次无关的未提交改动（`intercom/`、`docs/dv-extensions.md`）。每次提交只 `git add` 本任务列出的文件。

## Review Focus

1. **`tail` 不在命令位置的命令被误拦**：`grep -n tail x`、`echo tail`、`git log | grep tail`。期望放行。测试在 Task 2。
2. **`process output` 的 `tail` 参数被当成命令里的 tail**：期望不拦，因为只检查 start 的 `command`。现有集成测试 OUTPUT_TAIL 覆盖这一条，Task 3 跑全量集成测试时一起验证。
3. **只把 stderr 写进文件**：`2> err.log`、`2>>e.log` 要拦。`2>&1`、`2>/dev/null` 放行。测试在 Task 2。
4. **写准备文件的多行命令**：`cat > cfg <<'EOF' … EOF` 后面再跑程序，会被拦。reason 必须告诉 agent 先用 bash 或 write 写好文件。测试在 Task 3，断言 reason 里有这句。
5. **用路径或前缀词调用 tail**：`/usr/bin/tail -f x`、`sudo tail -f x`、`( ./a | tail -3 )` 要拦。`$(tail -1 f)` 放行。测试在 Task 2。

---

### Task 1: 移除 zellij-shell

**Files:**
- Delete: `zellij-shell/`（整个目录，`git rm -r`）
- Modify: `README.md:10`（删除表格里 `zellij-shell` 那一行）、`README.md:26`（删除 `pi install ./zellij-shell`）
- Modify: `bg-process/extensions/bg-process/index.ts:1013`（删除 `promptGuidelines` 里以 `"If the shell tool (zellij-shell) is available` 开头的那一项）
- Modify: `docs/superpowers/specs/2026-12-11-zellij-shell-split-design.md`（第 1 行前插入一行：`> 2026-12-11：zellij-shell 已从仓库移除，见 specs/2026-12-11-bg-redirect-tail-guard-design.md。`，后面空一行）

**Interfaces:** 无。

- [ ] **Step 1：删除并修改上面列出的文件**

- [ ] **Step 2：确认没有遗漏的引用**

  Run: `git grep -n -i 'zellij-shell\|shell start' -- . ':!docs/superpowers'`

  Expected: 没有输出。

- [ ] **Step 3：bg-process 单元测试仍然通过**

  Run: `cd bg-process && node --test test/*.test.ts`

  Expected: 全部 pass。

- [ ] **Step 4：提交**

  ```bash
  git add -A zellij-shell README.md bg-process/extensions/bg-process/index.ts docs/superpowers/specs/2026-12-11-zellij-shell-split-design.md
  git commit -m "zellij-shell: removed; bg-process no longer points to the shell tool"
  ```

### Task 2: `detectDivertedOutput`

**Files:**
- Modify: `bg-process/extensions/bg-process/manager.ts`，即 `scanShell` 和它上方的检测函数（约 1112–1395 行）
- Test: `bg-process/test/manager.test.ts`，在 `detectOutputRedirect` 那个测试后面

**Interfaces:**
- Produces: `export function detectDivertedOutput(command: string): { files: string[]; tail: boolean }`
  - `files`：stdout 和 stderr 被重定向去的文件，保留书写时的样子（包括引号），去重，按出现顺序排列。
  - `tail`：引号外、不在 `$( )` 里的命令位置上出现了 `tail`。
- `detectOutputRedirect` 和 `detectShellBackground` 的行为不变，它们现有的测试一行都不改。

- [ ] **Step 1：写失败的测试** `test("detectDivertedOutput finds output sent to files and tail", …)`

  ```ts
  const D = detectDivertedOutput;
  // files
  assert.deepEqual(D("./sim > sim.log 2>&1"), { files: ["sim.log"], tail: false });
  assert.deepEqual(D("cmd 1> o.txt 2> e.txt"), { files: ["o.txt", "e.txt"], tail: false });
  assert.deepEqual(D("cmd 2>>err.log"), { files: ["err.log"], tail: false });
  assert.deepEqual(D("npm test &> out.txt"), { files: ["out.txt"], tail: false });
  assert.deepEqual(D("cmd >& out.log"), { files: ["out.log"], tail: false });
  assert.deepEqual(D("a > x.log; b 2> x.log"), { files: ["x.log"], tail: false });
  assert.deepEqual(D("cat > run.sh <<'EOF'\necho hi > inner.txt\nEOF\n./run.sh"), { files: ["run.sh"], tail: false });
  // tail
  for (const cmd of ["make 2>&1 | tail -5", "tail -f x.log", "./a; tail -n 3 log", "sudo tail -f /var/log/x",
    "/usr/bin/tail -F x", "( ./a | tail -3 )", "make |& tail", "a && tail x"])
    assert.equal(D(cmd).tail, true, cmd);
  // allowed
  for (const cmd of ["cmd 2>&1 | tee log", "cmd > /dev/null 2>&1", "cmd 2>/dev/null", "cmd >&2", "exec 3> fd.log",
    "exec {fd}>f.log", "echo 'a > b'", "x=$(cmd > f.txt)", "echo \"last: $(tail -1 f)\"", "grep -n tail x",
    "echo tail", "git log | grep tail", "echo 'x | tail'", "cat <<EOF\ntail -f x\nEOF", "ls # | tail",
    "[[ \"$a\" > \"$b\" ]] && echo y", "make && make test"])
    assert.deepEqual(D(cmd), { files: [], tail: false }, cmd);
  ```

- [ ] **Step 2：运行，确认失败**

  Run: `cd bg-process && node --test --test-name-pattern detectDivertedOutput test/manager.test.ts`

  Expected: FAIL，报 `detectDivertedOutput` 没有导出（不是函数）。

- [ ] **Step 3：实现**
  - `scanShell` 的返回值加两个字段：`diverted: string[]`（fd 1 和 fd 2 的目标文件，去重）和 `tail: boolean`。
  - 内部的 `redirect(i, stdout)` 改为接收 fd 的种类：`"out" | "err" | "other"`。
    - 无 fd、`1`、`&>`、`>&` 都是 `"out"`，`2` 是 `"err"`，其余是 `"other"`。
    - `"out"` 的目标照旧进 `redirects`；`"out"` 和 `"err"` 的目标都进 `diverted`。
    - 设备、`$( )` 里面、`[[ ]]` 里面的排除规则保持不变。
  - `pushWord` 里，满足 `commandPos && !inParen` 且词是 `tail` 或以 `/tail` 结尾时，记下 `tail`。
  - `|&` 要当作管道符处理：`&` 紧跟在 `|` 后面时，不并进单词，命令位置保持为真。否则 `make |& tail` 里的 tail 会被当成参数。现在 `|&` 是并进单词 `&` 的，`detectShellBackground` 不受影响。
  - `detectDivertedOutput` 返回 `{ files: diverted, tail }`。

- [ ] **Step 4：运行单元测试，确认通过**

  Run: `cd bg-process && node --test test/manager.test.ts`

  Expected: 全部 pass，包括原有的 `detectOutputRedirect` 和 `detectShellBackground` 测试。

- [ ] **Step 5：提交**

  ```bash
  git add bg-process/extensions/bg-process/manager.ts bg-process/test/manager.test.ts
  git commit -m "bg-process: detectDivertedOutput finds output sent to files (stdout or stderr) and tail"
  ```

### Task 3: 在 `process start` 拦截，并更新说明

**Files:**
- Modify: `bg-process/extensions/bg-process/index.ts`
  - 文件头注释里的 Environment 列表（约 30 行），在 `PI_BG_PROCESS_ALLOW_SHELL_BG` 下面加一行：`PI_BG_PROCESS_ALLOW_REDIRECT=1   do not block output redirected to a file, or tail, in process start`。
  - `allowShellBg` 旁边（约 519 行）加 `const allowRedirect = process.env.PI_BG_PROCESS_ALLOW_REDIRECT === "1";`。
  - `tool_call` 处理函数（约 978 行）。
  - 工具说明（约 1000 行）。
  - `promptGuidelines` 里以 `"Do not redirect a command's output to a file` 开头的那一项（约 1018 行）。
- Modify: `bg-process/README.md`
  - 第 3 行；
  - `### 不要把输出重定向到文件`（56–61 行）；
  - 在 `## 拦截 bash 里的后台写法` 后面新增一节；
  - `## 测试` 里集成测试那一行的说明。
- Test: `bg-process/test/integration.mjs`

**Interfaces:**
- Consumes: Task 2 的 `detectDivertedOutput(command): { files: string[]; tail: boolean }`，从 `./manager.ts` import。

- [ ] **Step 1：写失败的集成测试**
  - `SCRIPT` 里加两项：
    - `REDIRECT_BLOCK: ["process", { action: "start", name: "redir", command: "cat > cfg.txt <<'EOF'\nx\nEOF\n./sim > sim.log 2> err.log" }]`
    - `TAIL_BLOCK: ["process", { action: "start", name: "tailed", command: "seq 1 50 | tail -5" }]`
  - 新测试 `test("process start refuses output sent to files or tail, unless allowed", …)`，用 `startPi()`：
    - 先 prompt `REDIRECT_BLOCK`，取 `r = pi.toolResults().at(-1)`，断言：
      - `r.name === "process"`、`r.isError === true`；
      - `r.text` 依次匹配 `/bg-process: process start refused/`、`/cfg\.txt, sim\.log, err\.log/`、`/\| tee file/`、`/with bash or write first/`、`/read that file with bash/`。
    - 再 prompt `TAIL_BLOCK`，断言 `r.isError === true`，且 `r.text` 匹配 `/runs tail/`。
    - 再 prompt `LIST`，断言 `r.text` 里没有 `redir` 和 `tailed`。
    - 换用 `startPi({ PI_BG_PROCESS_ALLOW_REDIRECT: "1" })`，prompt `TAIL_BLOCK`，断言 `r.isError !== true`，`r.text` 匹配 `/tailed/` 且不匹配 `/refused/`。命令很快结束，所以结果可能是"已结束"而不是 `started`。
  - 已有的测试 `"a redirect to a file is pointed out to the model, not in the tool box"` 改用 `startPi({ PI_BG_PROCESS_AUTO_BG: "1", PI_BG_PROCESS_ALLOW_REDIRECT: "1" })`。开关打开时，事后提醒仍然要出现。

- [ ] **Step 2：运行，确认新测试失败**

  Run: `cd bg-process && node --test --test-name-pattern 'refuses output' test/integration.mjs`

  Expected: FAIL，因为 `isError` 不是 true，命令被启动了。

- [ ] **Step 3：实现拦截**
  - 在 `tool_call` 处理函数开头加一段：
    - 条件：`event.toolName === NAME_TOOL`、`input.action === "start"`、`command` 是字符串、`!allowRedirect`。
    - 用 `detectDivertedOutput` 检查。有文件或 `tail` 时返回 `{ block: true, reason }`；否则 `return`，不往下走到 bash 分支。
  - reason 的原文：`parts` 有文件时加 `it redirects output to ${files.join(", ")}`，有 tail 时加 `it runs tail, which holds output back until the command ends or follows a file instead of the command's own output`，两部分用 `"; "` 连接：

  ```
  bg-process: process start refused: ${parts}. bg-process captures the command's stdout and stderr itself into a log (process output, wait and watch read it, and exit messages and digests come from it); output sent to a file or through tail never reaches it. Start the command without the redirection or tail. To also keep the output in a file, pipe it through tee: cmd 2>&1 | tee file. Write setup files with bash or write first, then start the command. To follow a log another program writes, read that file with bash instead of tailing it in the background.
  ```

- [ ] **Step 4：更新说明文字**
  - **工具说明**：`(dev servers, watchers, long builds, log tails)` 改成 `(dev servers, watchers, long builds)`。
  - **`promptGuidelines`**：那一项整句换成：
    `process start refuses a command that sends output to a file (> file, >> file, 2> file, &> file) or through tail (| tail -n 5, tail -f log): bg-process captures stdout and stderr itself into a log you can read, grep and get digests of. Do not redirect bash commands that may run long either. To also keep a file, pipe through tee (cmd 2>&1 | tee file).`
  - **README 第 3 行**：去掉"、日志 tail"。
  - **README `### 不要把输出重定向到文件`**：
    - 第二个要点改成：`process start` 会被拦下，见下文"拦截 process start 里的重定向和 tail"；转到后台的 bash 命令照旧只在结果里提醒模型。
    - 第三个要点（"不算重定向的"）只针对事后提醒，保留，开头加"事后提醒里"。
  - **README 新增一节 `## 拦截 process start 里的重定向和 tail`**，写这几件事：
    - 拦哪些写法：stdout 和 stderr 重定向到文件，命令位置上的 `tail`；
    - 放行哪些写法：`| tee`、`/dev/` 下的设备、fd 复制、引号里的内容、`$( )`、heredoc 正文、注释、不在命令位置的 tail；
    - 拒绝时给模型的提示里有什么；
    - 拦截只针对 start，bash 工具不拦；
    - 设置 `PI_BG_PROCESS_ALLOW_REDIRECT=1` 关闭。
  - **README `## 测试`**：集成测试那一行的"重定向提示"改成"重定向和 tail 的拦截与提示"。

- [ ] **Step 5：跑全部测试**

  Run: `cd bg-process && node --test test/*.test.ts && node --test test/integration.mjs`

  Expected: 全部 pass。集成测试原有 38 个，加上新增的 1 个，共 39 个。

- [ ] **Step 6：提交**

  ```bash
  git add bg-process/extensions/bg-process/index.ts bg-process/README.md bg-process/test/integration.mjs docs/superpowers/specs/2026-12-11-bg-redirect-tail-guard-design.md docs/superpowers/plans/2026-12-11-bg-redirect-tail-guard.md
  git commit -m "bg-process: process start refuses output redirected to a file or through tail (PI_BG_PROCESS_ALLOW_REDIRECT=1 allows it)"
  ```
