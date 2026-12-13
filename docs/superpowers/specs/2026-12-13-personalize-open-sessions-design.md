# personalize：去掉胶囊标签，/resume 里标出并拦下正在运行的会话

日期：2026-12-13　状态：已获批准（简短设计）

## 意图

1. 胶囊标签（`[]` 重绘成彩色胶囊，`/capsule`）不要了，整项删除。
2. 防止手快恢复了另一个 pi 里正开着的会话：两个 pi 同时往同一个会话文件追加记录，会话树会交错写乱。pi 本身没有锁，也不记录会话被谁打开。

## 目标 / 非目标

- 目标：会话内 `/resume`（以及同一快捷键）打开的窗口里，正在别的 pi 里打开的会话行前有彩色 `●`，标题下有一行说明；回车选中这样的会话会被拦下，并说明它开在哪（主机、pid，在 zellij 里时附 zellij 会话名和窗格号）。
- 目标：LSF 集群上共享 HOME 时也成立：不同节点 PID 会重复、时钟可能不一致。
- 目标：`pi -r` / `pi -c` / `--session` 启动时打开了正在别处运行的会话，打开后立即警告。
- 非目标：拦下启动时的 `pi -r` 选择器（它在扩展加载之前运行，扩展够不着）。
- 非目标：拦下删除（Ctrl+D）别处正开着的会话。
- 反目标：NFS 卡住时让 pi 界面卡住或退出卡住；把真正在跑的会话漏判成没在跑（宁可刚被 bkill 的作业多显示一两分钟）。

## 做法比较

- **直接拦下（选定）**：选中运行中的会话时取消恢复并提示位置。简单，符合"防止"。代价：别的节点的作业刚被 bkill 后约 90 秒内仍被判为运行中。
- 弹窗确认"仍然恢复？"：误判时能绕过，但多一步，也容易顺手点"是"。未选。
- 只做标记不拦截：不满足"防止"。未选。

存活判断的做法：
- 只看 PID（`kill(pid, 0)`）：跨节点 PID 重复，不可用。
- 复用 intercom 的注册：依赖 intercom 安装并在该文件夹开启，而且按项目文件夹分根。未选。
- **自己的登记目录 + 心跳（选定）**，见下。

## 设计

### 登记

- 目录 `<agentDir>/open-sessions/`，每个 pi 进程一个文件 `<host>-<pid>.json`：`{ v, host, pid, sessionFile, cwd, startedAt, beat, zellij?: { session, pane } }`。
- `session_start`（任何 reason）时写入当前会话文件路径；没有会话文件（`--no-session`）时不登记。所有模式都登记（RPC / print 的 pi 也在写会话文件），界面部分只在 TUI 模式。
- 每 20 秒重写一次（`beat` 加一，写内容而不是 `utimes`，这样 mtime 由文件服务器给出），定时器 `unref`。
- `session_shutdown` 时停心跳，删除自己的文件，最多等 1 秒（NFS 卡住不能拖住退出）。没删掉的由存活判断兜底。
- 写入都是异步的：先写临时文件再 rename。

### 存活判断

- 扫描时先在同一目录写一个参照文件（`.probe-<host>-<pid>`），读它的 mtime 作为"现在"（与其他登记文件的 mtime 出自同一时钟）。
- 登记文件 mtime 不早于参照 mtime − 90 秒 → 心跳新鲜。
- 同一主机：进程存在（`kill(pid, 0)` 成功或 EPERM）。登记里有进程启动时间（Linux `/proc/<pid>/stat` 第 22 项）且读得到时，启动时间相同即运行中（不看心跳，Ctrl+Z 挂起、睡眠唤醒都不漏判），不同即 pid 被复用、删掉；读不到时退回"进程存在且心跳新鲜"。进程已不在的登记文件顺手删掉。（2026-12-13 审查后修订：原规则只看心跳，挂起的 pi 90 秒后会被漏判。）
- 别的主机：心跳新鲜即视为运行中；超过 1 天没更新的顺手删掉。
- 自己这个进程的登记不算。
- 会话文件路径用规范化后的绝对路径比较。

### /resume 窗口

- 挂在 pi 导出的 `SessionSelectorComponent` 原型的 `buildBaseLayout` 上（构造时调用）；只挂一次，全局 symbol 保存原函数，`/reload` 后新代码接替。
- 第一次构建时：异步扫描登记，完成后 `requestRender`；之后每次渲染时若结果超过 3 秒就再异步扫描一次。
- 在实例上包一层 `sessionList.buildTreePrefix(node)`：运行中的会话在前缀后加彩色 `● `（前缀宽度变了，pi 会相应截短标题，列不乱）。
- 在实例上包一层 `header.render`：有运行中的会话时，在标题行后加一行说明"● 正在别的 pi 里打开（N 个），恢复会被拦下"。
- pi 内部字段不在（版本变了）时不改动，退回原样。

### 拦截

- `session_before_switch`，`reason === "resume"`，`targetSessionFile` 在运行中集合里（重新扫描一次，最多等 2 秒；超时则不拦）→ 返回 `{ cancel: true }`，`notify` 说明位置（主机、pid、zellij 会话/窗格、cwd）。
- `session_start` 的 reason 为 `startup` / `resume` 时，如果同一会话文件被另一个运行中的 pi 登记，发出 warning。

### 删除胶囊标签

- 删 `capsule.ts`、`capsule-render.ts`、`test/capsule-render.test.ts`、`test/capsule-tui.mjs`、`npm run test:tui`、集成测试里的 `/capsule` 场景。
- `settings.ts` 去掉 `capsule` 键的类型和校验；文件里已有的 `capsule` 键作为不认识的键原样保留。
- 更新 `personalize/README.md`、根 `README.md`、`docs/deploy.md`、`package.json` 描述。

## 留给实现者

- 模块拆分：纯逻辑（登记读写、存活判断）放一个不依赖 pi 的文件，用 `node --test` 测；挂接 pi 的部分放功能模块。
- 时间常数（20 秒心跳、90 秒新鲜窗口）可由环境变量缩短，供测试使用。
