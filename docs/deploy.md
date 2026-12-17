# 部署：clone、整个文件夹拷到服务器

这个仓库就是一个可以整体拷走的文件夹：

- 所有扩展（personalize、subagents、bg-process、intercom、dv-rampup、dv-vp、dv-debug、dv-tools）都在仓库里，`git clone` / `git pull` 就是最新的。它们都没有 npm 依赖。
- 仓库不再下载第三方扩展（原来的 `sync.sh` / `third-party.conf` 已删除）。需要第三方扩展时自己装，见下面的“注意”。
- 整个文件夹拷到服务器后，`./install.sh` 对每个包执行一次 `pi install <目录>`。pi 直接从这个文件夹加载，以后只需要更新文件夹的内容。

服务器上只需要 pi（单文件版即可），不需要联网，也不需要 node 和 npm。

## 在 Mac 上

第一次：

1. `xcode-select --install`（git）。系统自带的 bash 3.2 就够用，不需要 node。
2. `git clone https://github.com/Atlaszyw/pi-extensions.git ~/Projects/pi-extensions`

每次更新：

```bash
cd ~/Projects/pi-extensions
git pull
```

## 拷到服务器

把整个 `pi-extensions` 文件夹拷过去，可以放在 `~/.pi/agent` 以外的任何位置，例如 `~/pi-extensions`。在 Mac 上用 tar 打包时加 `COPYFILE_DISABLE=1`，免得带上 `._*` 文件：

```bash
COPYFILE_DISABLE=1 tar czf pi-extensions.tgz -C ~/Projects pi-extensions
```

## 在服务器上

第一次：

```bash
cd ~/pi-extensions
./install.sh          # 对每个包执行 pi install（就地加载，不复制），并给 MCP 启动脚本加可执行权限
```

然后：

- 配好服务器上能用的模型 provider（仓库里不带任何 key），再用 `/compaction-model` 选一个压缩用的模型（personalize 包提供）。
- dv-tools 的 MCP 需要 Verdi：环境变量或 `~/.bashrc` 里要有 `VERDI_HOME`（或 `NOVAS_HOME`）。启动 pi 后，`/mcp` 应显示 `dv-tools: connected, 43 tools (deferred)`。
- 从旧版本升级：MCP server 从 dv-debug 搬到了 dv-tools，名字改成 `dv-tools`。`mcp.json` 里如果有名为 `dv-debug` 的条目，要改名，路径改为 `dv-tools/mcp/dv-tools-mcp`。服务器上要装上 dv-tools 包（`./install.sh` 会装；单独装就是 `pi install <仓库>/dv-tools`）。没装时，dv 系列 skill 调用的命令会报 `command not found`，MCP 工具也不会出现。
- 需要一个平铺的工具目录时（`DV_TOOLS_TOOL_DIR`），执行 `dv-tools/scripts/install-tools.sh [目录]`，默认装到 `~/Tools/fsdb_tool`。

**以后更新**：用新文件夹替换旧的，保持路径不变，再运行一次 `./install.sh`，然后重启 pi，或在会话里执行 `/reload`。`pi list` 里已经有的包会跳过，只装新增的（`--uninstall` 也只卸掉确实装着的）；已装的包也会检查 MCP 用到的文件有没有可执行权限，缺了就补上。拷贝文件夹（zip、不带 `-p` 的 scp、有的共享盘）可能丢掉可执行位，这时 MCP server 起不来，或者调用工具时报 Permission denied。

**compaction-model 改名为 personalize（2026-12-11）**：之前装过 `compaction-model` 的服务器，更新文件夹后先执行 `pi remove <文件夹>/compaction-model`（写 `pi list` 里显示的那个路径），再运行 `./install.sh` 装上 `personalize`。否则 pi 的设置里会留下一个指向已不存在目录的包。原来 `~/.pi/agent/compaction-model.json` 里的压缩模型会照常生效，第一次用 `/compaction-model` 保存时会并入 `personalize.json`。

install.sh 的选项：`--list`（同时显示哪些已经装了）、`--only a,b`、`--skip a,b`、`--dry-run`、`--uninstall`、`--pi /path/to/pi`。pi 的配置目录取 `PI_CODING_AGENT_DIR`，默认是 `~/.pi/agent`。

## 注意

- **文件夹不能放在 `~/.pi/agent` 里面**：那样 pi 会把包路径记成不带前缀的相对路径，有的扩展不认这种写法（pi-subagents 会悄悄跳过包里的子代理）。install.sh 发现这种情况会拒绝安装。
- pi 记下的是这个文件夹的路径。要换位置，先在旧位置运行 `./install.sh --uninstall`，再在新位置运行 `./install.sh`。
- 脚本调用 pi 时都带 `</dev/null`：某个 provider 没配凭据时，pi 会停下来等终端输入 key，不加的话在脚本里看起来就像卡住了。
- MCP 的可执行权限：install.sh 给每个包 `mcp/` 目录下带 `#!` 的文件（`test_*` 除外）加 `chmod +x`，再加上 `mcp/executables` 里列出的文件（MCP server 直接执行的程序，每行一个相对包目录的路径，`#` 后是注释）。dv-tools 列的是 `fsdbq`、`covq`、`fsdbrc`、`objq` 和 `bin/` 下的命令。只补缺的，`--dry-run` 时只打印。新加的包如果带 MCP server，照这个约定放即可。
- `tui-kit/` 是 bg-process 和 intercom 共用的界面库，不是 pi 包，install.sh 不装它（它的 `package.json` 没有 `"pi"` 清单），但两个插件运行时按相对路径引用它：它必须和各包一起留在文件夹里，不能只拷某个插件目录。服务器用单文件版 pi 时，第一次部署后点一次 `[Processes]` 或 `[Group chat]`，确认窗口能打开（本机的 npm 安装版 1.9.1、1.10.0 已验证能加载仓库里插件目录以外的文件）。
- 增加自己的扩展：在仓库根目录新建一个目录，放一个带 `"pi"` 清单的 `package.json`，install.sh 会自动找到它。要画界面时用 `tui-kit/`，见 `tui-kit/README.md`。不要加 npm 依赖：服务器上没有 npm，install.sh 发现声明了依赖却没有 `node_modules` 的包会给出警告。
- 本机（开发机）：pi 已经用本地路径装上了仓库里的包，改完代码重启 pi 就生效。
- dv-rampup / dv-vp 派发子代理用的是仓库里的 `subagents` 包（原来要第三方的 pi-subagents，它有 npm 依赖，已不再需要）。
- 其他第三方扩展不归这个仓库管：能联网的机器上用 `pi install git:…` 安装；不能联网的服务器上要自己把它和它的 `node_modules` 拷过去，再 `pi install <目录>`。
