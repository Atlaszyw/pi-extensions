# bg-process：process start 拦截重定向到文件和 tail；移除 zellij-shell（设计）

日期：2026-12-11 · 范围：`bg-process/`，删除 `zellij-shell/`，仓库根 `README.md`

## 为什么

后台任务把输出重定向到文件，或者交给 tail 时，bg-process 什么都看不到：日志、摘要、watch 匹配和退出消息全是空的。agent 只能回头读文件，或者反复轮询。

- `| tail -5` 更隐蔽：tail 要等命令结束才输出，运行过程中 watch 一行都匹配不到。
- 现在只是在结果里事后提醒一句，agent 照样这么写。

用户要求在 bg-process 里直接拦下。zellij-shell 不再需要，整包移除。

## 做法的取舍

| 做法 | 取舍 | 结论 |
|---|---|---|
| `tool_call` 钩子返回 `{ block: true, reason }` | pi 官方的拦截方式，与现有的 `&` 拦截同一套写法；被拒时命令完全不启动，agent 按 reason 改写 | **采用**（用户选定放在 bg-process 里） |
| 在 `process start` 内部检查后报错 | 效果相同，但拦截逻辑散在工具代码里 | 不用 |
| 自动改写命令（`> f` 改成 `\| tee f`，删掉 `\| tail`） | 会改变退出码，`tail -f` 也没法改写；agent 看不出命令被改过 | 不用 |

## 决定

### 移除 zellij-shell

- `git rm -r zellij-shell/`。
- 根 `README.md`：删除表格里的 `zellij-shell` 一行，以及 `pi install ./zellij-shell`。
- bg-process 工具说明里"有 shell 工具时改用 shell start"那句删掉（`index.ts:1013`）。
- 旧的 specs 和 plans 留作历史。在 `2026-12-11-zellij-shell-split-design.md` 开头加一行说明：该扩展已于 2026-12-11 移除。
- 本机不需要清理：pi 的 settings 里没装它，没有 `pi-*` zellij session，也没有 `~/.local/state/pi-zellij-shell`。

### 拦截（bg-process）

- **位置**：现有的 `pi.on("tool_call")` 处理函数里，紧挨着 `&` 守卫。
  - 只针对 `process` 工具，且 `action` 为 `start`。
  - bash 工具不拦：短命令里的 `| tail -5`、`> file` 是正常用法。本机两周的会话里有几百次，几乎都是这种。
  - bash 命令超过 60 秒自动转后台时，仍然保留现在的事后提醒。
- **拦哪些写法**：只看引号外的部分，`$( )` 里的不算，沿用 `scanShell` 的解析规则。
  - **输出写进文件**：
    - stdout：`>`、`>>`、`>|`、`1>`、`&>`、`&>>`、`>& file`；
    - stderr：`2>`、`2>>`；
    - 目标是 `/dev/...`，或者是 fd 复制（`2>&1`、`>&2`）的，不算。
  - **`tail` 出现在命令位置**：`| tail -5`、`tail -f x.log`、`; tail …`、`sudo tail …`。
- **放行**：
  - `| tee file`、`> /dev/null`、`2>&1`；
  - heredoc 正文、引号里的内容、注释；
  - `$(tail -1 f)`：这是读取一个值，不影响输出。
- **拒绝时给 agent 的 reason**：
  - 列出发现的问题：哪些文件，或者用了 tail；
  - bg-process 会自己把 stdout 和 stderr 收进日志，用 `output`、`wait`、`watch` 查看；
  - 要另存一份文件，用 `cmd 2>&1 | tee file`；
  - 配置文件先用 bash 或 write 写好，再 start；
  - 要看别的程序写的日志，用 bash 直接读那个文件，不要放到后台 tail。
- **开关**：设置 `PI_BG_PROCESS_ALLOW_REDIRECT=1` 关闭这条拦截。`&` 拦截仍由 `PI_BG_PROCESS_ALLOW_SHELL_BG` 单独控制。
- **检测函数**：新增 `detectDivertedOutput(command)`，返回 `{ files: string[]; tail: boolean }`，与 `scanShell` 共用一次扫描。
  - `detectOutputRedirect` 保持原样，转后台后的事后提醒仍然用它。
- **文档和说明**：
  - 工具说明里的"log tails"去掉；
  - 提示词里关于重定向的那句改成"process start 会拒绝……"；
  - README 开头的"日志 tail"去掉；
  - README 加一节，说明拦截规则和开关，与 `&` 拦截那节并列。

### 测试

- `manager.test.ts`：给 `detectDivertedOutput` 加用例。
  - 要拦的：上面列出的每种写法。
  - 要放行的：上面列出的每种写法，另外还有 `grep tail x`、`echo tail`（tail 不在命令位置）。
- `integration.mjs`：加一条。带重定向的 `process start` 和带 `| tail` 的 `process start` 都被拒绝，`process list` 里看不到它们；设了开关的 pi 则照常启动。

## 不做

- 不拦 bash 工具，不拦 `| head`。
- 不检查 `bash -c '…'` 引号里面的内容。当初要查，是因为 zellij-shell 用 fish，agent 会把 bash 语法包进 `bash -c`；这个包已经移除，没有这个需要了。
- 命令调用的脚本内部做的重定向，检测不到，不处理。
- 不自动改写命令。
