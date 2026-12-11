> 2026-12-11：zellij-shell 已从仓库移除，见 specs/2026-12-11-bg-redirect-tail-guard-design.md。

# zellij 部分从 bg-process 拆成独立扩展 zellij-shell（设计）

日期：2026-12-11 · 范围：`bg-process/`（撤销加一句说明）、新包 `zellij-shell/`、仓库根 `README.md`

## 为什么

`2026-12-10-bg-process-zellij-design.md` 把 zellij shell 做进了 bg-process：交互模式下，`process start` 改为在 zellij 里跑，同时删掉了面板。用户不希望 bg-process 和 zellij 绑在一起。现在的做法是：bg-process 回到原样，zellij 那部分单独做成一个扩展，两个可以一起装。

## 决定

- **bg-process 原样撤销**：
  - 用 `git revert` 撤掉 2b7fe57 和 9d7d33e。面板、监视区、按钮行都恢复，只走管道。
  - 在给模型的使用指引里加一句：有 `shell` 工具时，仿真、回归、长构建改用它；dev server、watcher、日志 tail 仍用 `process`。（用户选了甲：在交互模式下，长任务交给 zellij 扩展。）
- **新包 `zellij-shell/`**：
  - **工具**：注册 `shell` 工具，动作和原来的 zellij 版 `process` 相同（start、list、output、wait、write、kill、clear、watch、screen、keys）。
  - **沿用的机制**：退出和 watch 通知、关键行摘要、定时检查、刹车、用户命令按 context 送达、保留和接回、崩溃后接回、重启后复活、孤儿清理，都与原设计相同。
  - **代码来源**：`shell.ts`、`zellij.ts`、`panes.ts` 原样搬过来，包括撤销前还没提交的两处修复：重启后复活，以及 pane 改名按顺序进行。
  - **不依赖 bg-process**：`manager.ts`、`digest.ts` 复制一份，按仓库惯例各包互不依赖。
  - **不接管 bash 工具**：不替换 bash 工具，不拦截 `&`，没有管道模式。超过 60 秒的 bash 命令仍由 bg-process 处理，因此原设计里"bash 转后台时开只读 pane"这一条不再有。
  - **只在交互模式提供**：其他模式下用 `pi.setActiveTools` 把 `shell` 从模型可见的工具里拿掉。`PI_ZELLIJ_SHELL=on` 让 RPC 模式也能用，集成测试就靠它。
  - **改名**：
    - 环境变量统一用 `PI_ZELLIJ_SHELL_*` 前缀，其中 shell 程序用 `PI_ZELLIJ_SHELL_PATH`；
    - 消息前缀改成 `[zellij-shell]`；
    - 状态目录改成 `~/.local/state/pi-zellij-shell`；
    - 会话文件里的条目叫 `zellij-shell`；
    - zellij session 名仍以 `pi-` 开头。
- **测试**：
  - bg-process 恢复原来的测试：单元 58 个、集成 38 个。
  - zellij-shell 带上原有的单元测试和真实 zellij 测试（110 个），以及集成测试。集成测试去掉"bash 只读 pane"一条，新增"非交互模式下不提供 shell 工具"一条。
  - 本机和 THU（zellij 0.46.1）都要跑。
- **提交**：本地 `main` 上依次是两个 revert 提交，再加一个提交，内容是新包、bg-process 那句说明和这些文档。不推送。
