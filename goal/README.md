# goal

轻量级 pi 目标管理扩展：保留 `pi-goal-x` 的核心能力（持久化目标、多叉任务树、有序/灵活模式、草稿确认、自动续跑、自定义验收命令与轻量独立完成审计），去掉重型事件账本/Oracle 咨询，并与 `bg-process` 深度配合，支持**任务级 + 目标级 `waiting` 状态**——局部任务等待后台返回时可继续并行推进其他非阻塞分支，全部非阻塞任务完成后再挂起整个目标，不再被反复唤醒。界面复用仓库里的 `tui-kit`，与 `bg-process`、`intercom` 共用底部按钮行和同一套圆角浮窗。无 npm 依赖。

## 核心机制：多叉任务树 + `waiting` 与 `bg-process` 联动

- **多叉任务树（最多 3 层）**：节点使用层级编号（`t1`、`t1.1`、`t1.2`、`t2`…），父节点自动汇总叶子进度（`done/total`）和状态（`done` / `in_progress` / `waiting`）。支持用 `update` + `parent_id` 单独展开/替换某节点的子任务。
- **局部等待 + 并行推进**：当某条分支在等后台进程（如 `p1`）时，将该节点标为 `task_status: "waiting"`（附 `note: "waiting for p1"`），agent 可继续推进树上其他 `pending` 非阻塞分支。
- **整目标 `waiting` 挂起**：当树上已无其他可推进的非阻塞分支时，调用 `goal(action: "wait", reason: "...", wait_for: ["p1"])` 把整个目标标记为 `waiting`：
  - `agent_settled` **不会**触发自动续跑，彻底避免反复唤醒检查目标是否完成。
  - `bg-process` 发来的**定时进展检查**（`checks`）不会打破 `waiting`，agent 汇报完一行进展后继续静默等待。
  - 一旦被等待的后台进程**退出或命中 watch**（`events`），或用户主动发言，目标自动恢复为 `active`，续跑机制重新接管。
- 若未装 `bg-process`，`waiting` 同样可用：自动续跑暂停，直到收到用户消息或调用 `goal(action: "resume")` / `/goal-resume`。

## 验收门禁与独立审计（默认开启）

调用 `goal(action: "complete")` 时，按顺序执行两层轻量核验，任一不通过则保持目标为 `active`，并将具体失败原因/缺口返回给主 agent 继续修复（同时记录在目标的 `lastAudit` 中，压缩后也不会丢失）：

1. **自定义 `verify` 命令**（可选，零 LLM 成本）：通过 `/goal-verify <cmd>` 或 `goal(create/update, verify: "...")` 设置（`/goal-verify clear` 清除）。先在项目目录执行该 shell 命令，退出码非 0 直接打回。
2. **独立只读审计子进程**（**默认开启**，可在 Goal 浮窗点 `[Audit: on/off]` 随时切换，或通过 `PI_GOAL_AUDIT=0` 全局默认关闭）：起一个干净的一次性只读 `pi -p --no-session --no-extensions` 子进程（仅开 `read,bash,grep,find,ls`），对照目标、任务和工作区真实文件独立核验，输出 `<approved/>` 才归档完成，`<rejected>...</rejected>` 则打回。
   - 审计模型默认跟随当前会话模型，也可用 `PI_GOAL_AUDIT_MODEL` 指定（支持 `provider/id[:thinking]`）。
   - 用户在 Goal 浮窗里手动点击 `[Complete]` 属于用户直接拍板，跳过审计立即归档。

## 工具：`goal`

单工具接口，不膨胀提示词缓存：

| `action` | 作用 |
|---|---|
| `status` | 查看当前聚焦目标或进行中的草稿（未聚焦时列出项目里打开的目标） |
| `propose` | 提交目标草稿并弹出 `tui-kit` 确认浮窗，用户点 `[Confirm & Start]` 或按 `Enter` 后才真正创建并开始执行 |
| `create` | 直接创建并聚焦目标（若当前处于草稿阶段则自动转入确认流程，防止绕过确认） |
| `update` | 修改标题、目标描述、模式、验收命令（`verify`）、审计开关（`audit`）、替换任务树，或通过 `parent_id` 单独展开/替换某节点的子任务 |
| `task` | 更新单个（`task_id` 如 `t1.2` + `task_status`: `pending \| in_progress \| waiting \| done \| skipped` + `note?`）或批量（`task_updates`）任务状态，父节点自动汇总 |
| `wait` | 标记为 `waiting`（`reason?`、`wait_for?: string[]`），暂停自动续跑 |
| `resume` | 从 `waiting` / `paused` / `blocked` 恢复为 `active` |
| `blocked` | 标记受阻（`reason`），停止自动续跑等待用户介入 |
| `complete` | 标记完成并归档到 `.pi/goals/archived/` |

## 命令

| 命令 | 作用 |
|---|---|
| `/goal [idea]` | 带参数：进入草稿讨论阶段，agent 澄清后调用 `propose` 弹窗确认才开始执行；无参数：打开 Goal 浮窗（草稿中则打开确认窗） |
| `/goal-ordered <idea>` | 进入有序步骤目标的草稿讨论与确认流程 |
| `/goal-direct <objective>` | 跳过草稿，立即创建并开始灵活目标 |
| `/goal-ordered-direct <objective>` | 跳过草稿，立即创建并开始有序目标 |
| `/goal-cancel` | 取消尚未确认的目标草稿 |
| `/goal-pause [reason]` | 暂停当前目标 |
| `/goal-resume [text]` | 恢复暂停/等待/受阻的目标（可选附带新指令） |
| `/goal-clear` | 归档并取消聚焦当前目标 |
| `/goal-focus` | 打开 Goal 浮窗的 `All goals` 标签页切换目标 |
| `/goal-verify [cmd \| clear]` | 查看、设置或清除当前目标的自定义验收命令 |

## 前端界面（`tui-kit`）

- **底部共用按钮行**：在 `[Group chat]`、`[Processes]` 右侧同一行显示 `[Goal]` 按钮、当前状态（`● active` / `⏳ waiting` / `⏸ paused` / `✗ blocked`）、任务进度与等待对象。
- **Goal 浮窗**：点击 `[Goal]` 或输入 `/goal` 打开，三个标签页：`Current`、`All goals`、`Archived`。
  - 支持鼠标点击操作：`[Pause]` / `[Resume]`、`[Auto: on/off]`、`[Audit: on/off]`、`[Complete]`、`[Unfocus]`；任务树为只读展示，状态由 LLM 通过 `goal` 工具维护。
  - 等待状态时实时显示 `wait_for` 对应的 `bg-process` 进程状态。
  - 窗口内快捷键遵循 `tui-kit` 统一规范：`Esc` 关闭、`Tab` / `Shift+Tab` 切标签、`↑↓` 选择、`PgUp/PgDn` 翻页、`Enter` 确认。

## 持久化与安全护栏

- 目标保存在项目目录 `<cwd>/.pi/goals/active/<id>.json` 与 `archived/<id>.json`，会话聚焦记录在会话分支的 `goal-focus` 条目中，重启、压缩、`/tree` 均不丢失。
- **按 `Esc` 中断**：自动暂停当前目标，不继续续跑。
- **空闲轮数保护**：连续自动续跑且未调用任何工具达到 `PI_GOAL_MAX_IDLE_TURNS`（默认 `3`，`0` 关闭）时自动暂停。
- **自动续跑上限**：两次用户发言之间最多自动续跑 `PI_GOAL_MAX_RUNS` 次（默认 `30`，`0` 不限），达到后自动暂停。

## 安装与测试

```sh
pi install ./goal
cd goal && npm test
```
