# pi-extensions 项目规范

本仓库是 pi coding agent 的本地扩展与 DV 工具/skill 合集，设计目标之一是**可整体拷贝到离线服务器直接使用**。

## 核心约束

- **零 npm 运行时依赖**：所有包与 `tui-kit` 不得声明需要安装的 npm `dependencies`（无 `node_modules`）。TypeScript 代码只使用 Node 内置模块和 pi 自带模块（如 `@earendil-works/pi-tui`、`@earendil-works/pi-coding-agent`）；不要在仓库根目录生成或提交 `package-lock.json`。
- **Python 只用标准库**：`dv-tools`、`dv-vp` 等包中的 Python 脚本仅使用标准库，其中 `dv-tools` 需兼容 Python 3.6+（以支持 Verdi 自带 Python）。
- **离线可部署**：新增或修改 MCP 启动脚本时，带 `#!` 的脚本放进 `<pkg>/mcp/`，或把相对路径登记到 `<pkg>/mcp/executables`，以便 `./install.sh` 自动补 `+x`。
- **不要提交敏感信息**：不要把内部 license 服务器地址、SSH 密钥或 `dv-tools/lab/` 生成的答案表写入仓库。

## 仓库结构

- **通用 pi 扩展包**：`personalize`、`subagents`、`bg-process`、`intercom`、`output-guard`、`token-ps`、`goal`
- **DV 套件包**：`dv-rampup`、`dv-vp`、`dv-debug`、`dv-tools`
  - `dv-rampup` 与 `dv-vp` 互相引用，需一起安装；子代理派发依赖本仓库 `subagents`（与第三方 `pi-subagents` 冲突）。
  - `dv-debug`、`dv-rampup`、`dv-vp` 调用的命令行工具和 MCP server 都在 `dv-tools`。
  - 同包内 skill 通过同级相对路径互相引用（`<skill>/../<other-skill>`），不要拆散。
- **共享界面库 `tui-kit/`**（非 pi 包，`install.sh` 不安装）：
  - `bg-process`、`intercom`、`goal` 等扩展按相对路径引用它。
  - pi 通过 jiti 为每个扩展各自加载一份，**不要在 `tui-kit/` 中存放需要跨扩展共享的模块级状态**。
  - `tui-kit/layout.ts`、`hscroll.ts`、`keys.ts` 保持纯 Node（不 import pi），确保无 pi 环境时也能跑单测。

## UI 约定（使用 `tui-kit` 的扩展）

- 需要浮窗、按钮栏或底部共用按钮行（`dock`）时复用 `tui-kit`（详见 `tui-kit/README.md`）。
- 鼠标为主，按键仅在浮窗内生效；不可撤销操作不绑定快捷键；不绑定 `Ctrl+C` 和 zellij 常用按键；`Esc` 关闭窗口后使用 `guardEscape` 防止误中断会话。
- 来自其他进程或文件的文本在渲染前先经 `clean` / `cleanLabel` 清理控制字符。

## 开发与加载

- 本机 pi 通过 `pi install` 就地加载仓库内各包目录；修改代码后重启 pi 或在会话内执行 `/reload` 即可生效。
- 新增包、调整 MCP 可执行位或检查安装状态时使用：
  ```sh
  ./install.sh --list
  ./install.sh --dry-run
  ./install.sh --only <pkg>
  ```
- 子代理（`agents/`）格式要求：`tools:` 逗号分隔；需要嵌套派发写 `allowNestedSubagents: true`；限定 skill 时同时写 `skills: ...` 与 `inheritSkills: false`；`systemPromptMode: append`。

## 测试

改完代码后运行对应包的测试：

- **TypeScript 扩展与 `tui-kit` 单元测试**：在对应包目录运行 `npm test`
  - 使用 `tui-kit/test/pi-modules.mjs` 的包会自动定位本机 pi 的 `@earendil-works/pi-tui`；找不到时可设 `PI_NODE_MODULES`。
- **扩展集成测试**（若 `package.json` 定义了 `test:integration`）：在对应包目录运行 `npm run test:integration`
- **`dv-tools` 本机测试（不依赖 Verdi）**：
  - `python3 dv-tools/mcp/test_dv_tools_mcp.py`
  - `cd dv-tools && node --experimental-strip-types --no-warnings test/test_extension.mjs`
  - 各子目录 unittest（`fsdb-tool/`、`vcd-tool/`、`fsdb-class-objects/`、`vcs-coverage-tool/`、`fsdb-rc/`、`scripts/`，命令见 `dv-tools/README.md`）
  - 修改 CLI / MCP 参数或 skill 文档后运行：`python3 dv-debug/skills/fsdb-tool/test_skill_docs.py`
- **Verdi 集成测试**：通过 `dv-tools` 各工具目录下的 `run_tests.sh` 同步到 THU 服务器执行。

## 文档同步

- 变更命令、行为或包列表时，同步更新对应包的 `README.md` 以及仓库根目录 `README.md`（若影响包概览表）。
- 部署细节见 `docs/deploy.md`，DV 套件维护记录见 `docs/dv-extensions.md`。
