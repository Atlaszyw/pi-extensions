# 离线包：在 Mac 上打包，复制到服务器安装

本仓库的 `offline/` 打两个离线包，复制到公司服务器后各自运行安装脚本。服务器端**不需要联网，也不需要 npm**，只要装好 pi：

- **扩展包** `pi-offline-bundle`（`offline/sources.conf`）：第三方的 pi-subagents、pi-goal-x（每次从 GitHub 拉取），加上本仓库的 compaction-model。
- **skill 包** `pi-skills-bundle`（`offline/skills.conf`）：本仓库的 dv-rampup、dv-vp、dv-debug。

两份配置里本仓库的目录都写成相对于配置文件的路径（`../compaction-model`、`../dv-rampup` …），所以仓库 clone 到哪里都能直接打包，Mac 上只需要这一个仓库。

```
offline/sources.conf          扩展包的来源清单
offline/skills.conf           skill 包的来源清单
offline/sync.sh               clone/更新第三方仓库并打包（手动执行，macOS 和 Linux 都能用）
offline/helper.mjs            sync.sh 用的文件处理（复制、依赖检查、指纹），用 Node 实现，保证跨平台行为一致
offline/install-on-server.sh  服务器：安装脚本（打包时会以 install.sh 的名字放进每个包）
```

## 扩展包里的扩展

| name | 来源 | 内容 |
|---|---|---|
| pi-subagents | github.com/nicobailon/pi-subagents | 子代理工具（pi 本身没有），以及 21 个命令和 6 个工作流 prompt；运行时依赖随包一起带走 |
| pi-goal-x | github.com/tmonk/pi-goal-x | `/goal` 目标模式：先规划，确认后自动连续执行，可以让另一个模型做独立验收；目标跨会话保存；零运行时依赖 |
| compaction-model | 本仓库 `compaction-model/` | 用指定的 provider/模型做上下文压缩（打包时排除 `test/`），说明见 `compaction-model/README.md` |

- superpowers 已经从清单里去掉了。
- pi-goal-x 会自动连续执行。在公司服务器上，建议在 `/goal-settings` 里给 `maxAutonomousRuns` 设一个上限。它和 compaction-model 不冲突：它在压缩前后只记录进度，压缩之后会把目标状态重新注入上下文，并不接管生成摘要。
- critic 和 implementer 两个子代理在 `sources.conf` 里是**注释掉**的。要打包它们，先把两个 `.md` 放到 Mac 的 `~/.pi/agent/agents/` 下，再去掉那一行开头的 `#`。
- 增加扩展：在 `sources.conf` 里加一行。第三方的写 `git <名字> <仓库地址> - type=package`，`ref` 写 `-` 表示跟随默认分支，也可以写 tag 或 commit 来固定版本；自己的放进本仓库，写 `local <名字> ../<目录> - type=package`。

## 在 Mac 上：准备和打包

**第一次需要准备：**

1. 安装 git（`xcode-select --install`）和 Node.js/npm（例如 `brew install node`）。系统自带的 bash 3.2 就够用。
2. clone 本仓库：`git clone https://github.com/Atlaszyw/pi-extensions.git ~/Projects/pi-extensions`（公开仓库，https 不需要 SSH key；放在别的目录也可以）。
3. 建议在 Mac 上也装一个和服务器同版本的 pi：打包时会把 pi 的版本记进包里，服务器安装时会拿来比对。不装也能打包，只是版本会记成 `unknown`，安装时会多出一条版本不一致的警告。

**每次更新：**

```bash
cd ~/Projects/pi-extensions && git pull
cd offline
./sync.sh                       # 扩展包：更新第三方仓库并打包；内容和上一个包相同时不会生成新包
./sync.sh --conf skills.conf    # skill 包
./sync.sh list                  # 查看每个扩展当前打包的是哪个 commit
./sync.sh --force               # 内容没变也强制打一个新包
./sync.sh --only pi-subagents   # 只处理某几个扩展
```

产物在 `~/pi-offline-bundles/`：`pi-offline-bundle-<时间>.tar.gz`、`pi-skills-bundle-<时间>.tar.gz` 和各自同名的 `.sha256`，`*-latest.tar.gz` 是指向最新包的软链接。**复制到服务器时，请复制带时间戳的文件和它的 `.sha256`**，因为 `.sha256` 里记录的是带时间戳的文件名。每种包默认只保留最近 5 个（`PI_OFFLINE_KEEP` 可调）。第三方仓库的 git 镜像放在 `~/.cache/pi-offline/repos/`，脚本每次都会把它对齐到远程版本，不要在里面手动修改。

本仓库的包打的是**工作区当前状态**，包括还没提交的改动（manifest 里的 commit 会带 `-dirty`）；Mac 上 `git pull` 之后直接打包，打进去的就是仓库里的版本。

### 针对 macOS 做的处理

- **依赖在打包时装好**：遇到有运行时依赖的扩展（目前只有 pi-subagents），会执行 `npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --ignore-scripts`。参数和 pi 安装 git 包时一致，只是多了 `--ignore-scripts`，不运行第三方包的安装钩子。
- **检查跨平台风险**：Mac 上装的依赖如果含有原生二进制（`.node` 文件），或者是限定了操作系统/CPU 的包（比如只能在 darwin 上用的），就可能在 Linux 服务器上跑不起来。脚本会列出这些依赖并给出警告，同时在 `BUNDLE_INFO` 里记下 `native_deps=yes`。目前的两个扩展都没有这类依赖。
- **不把 macOS 元数据打进包里**：打包时用 `COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs`，不会生成 `._*` 文件，也不会带上扩展属性，服务器上用 GNU tar 解压时不会刷一堆警告。复制文件时也会跳过 `.DS_Store`。
- **兼容 macOS 自带的命令**：脚本只用 bash 3.2 支持的语法；没有 `flock`，改用 mkdir 加锁，并记录持有者的 pid，进程崩溃后留下的旧锁会被自动清理；没有 `sha256sum` 时自动改用 `shasum -a 256`；`date` 只用 POSIX 格式。

## 在服务器上：安装

前提：已装好 pi，最好和打包时的版本一致；另外需要 bash 4 以上、tar、coreutils（Linux 发行版默认都有）。

```bash
sha256sum -c pi-offline-bundle-XXXX.tar.gz.sha256
sha256sum -c pi-skills-bundle-XXXX.tar.gz.sha256
tar xzf pi-offline-bundle-XXXX.tar.gz && ./pi-offline-bundle/install.sh
tar xzf pi-skills-bundle-XXXX.tar.gz  && ./pi-skills-bundle/install.sh
```

- 每个扩展会被整体复制到 `~/.pi/offline-packages/<name>`（先复制到临时目录，再整体替换），然后执行 `pi install` 登记到 `~/.pi/agent/settings.json`。
- **为什么放在 `~/.pi/agent/` 外面**：包放在 agent 目录里面时，pi 会把路径写成不带前缀的相对路径（如 `offline-packages/x`）。pi 自己能解析这种写法，但 pi-subagents 只认 `./`、`../`、`~/` 开头或绝对路径，遇到这种写法会**悄悄跳过包里的子代理**。放在外面，pi 写出来的就是 `../offline-packages/x`，两边都能认。如果用 `--prefix` 指定到 agent 目录里面，`install.sh` 会在安装后把这些路径改写成 `./` 开头并给出警告；但之后手动执行 `pi install` 时，pi 可能又改回去。
- 脚本里调用 `pi -p` 时要加 `</dev/null`：如果某个 provider 没配置凭据，pi 会等你从 stdin 输入 key，在脚本里看起来就像卡住了。
- **更新**：解压新包后再运行一次 `install.sh` 即可。可以重复运行，settings 里不会出现重复条目。
- 常用选项：`--dry-run`、`--only a,b`、`--skip a,b`、`--agent-dir DIR`、`--prefix DIR`、`--uninstall`。子代理相关的 `--agent-models auto|keep|drop` 只在包里带了 agents 时才有用。
- 包里不带任何 key：服务器上要自己配好公司能用的 provider，再用 `/compaction-model` 为压缩选一个服务器上可用的模型。
- dv-debug 的 MCP 需要 Verdi：环境变量或 `~/.bashrc` 里有 `VERDI_HOME`（或 `NOVAS_HOME`）。启动 pi 后 `/mcp` 应显示 `dv-debug: connected, 28 tools (deferred)`。在服务器上跑行为检查器流程时，再执行 `~/.pi/offline-packages/dv-debug/scripts/install-tools.sh`，把工具装到它默认用的 `~/Tools/fsdb_tool`。

## skill 包：dv-rampup、dv-vp、dv-debug

skill 按流程分成 3 个 extension：本仓库的 `dv-rampup/`、`dv-vp/`、`dv-debug/`。每个目录本身就是一个完整的 pi 包：`package.json`、`skills/`、`agents/`（pi-subagents 子代理）、`prompts/`（编排命令），dv-debug 还有 `extensions/` 和 `mcp/`。`skills.conf` 只是列出这 3 个目录：

| extension | skill | 子代理 | 编排命令 | 依赖 |
|---|---|---|---|---|
| **dv-rampup** | ramping-up-on-legacy-rtl 及其 4 个阶段 skill（共 5 个） | structural-topology、pattern-classification、behavior-analysis、flow-tracer、completeness-audit | `/ramp-up` | dv-vp（子代理都用到 vplan-tools） |
| **dv-vp** | verification-planning、vplan-tools、特征提取、方法分配、覆盖率模型、TB 架构、计划评审、追溯审计、writing-coverage-code、designing-verification-environment，以及 stimulus 规划的 7 个（共 17 个） | feature-extraction、extraction-scout/worker、method-assignment、coverage-planning/worker/implementation/fill、tb-architecture、plan-review、traceability-audit、mas-*（7 个），共 18 个 | `/vp-orchestrator`、`/dv-mas` | dv-rampup（流程里会引用） |
| **dv-debug** | debugging-with-waveforms、fsdb-tool、fsdb-rc、fsdb-class-objects、vcs-coverage-tool，以及 behavior-checkers 的 5 个（共 10 个） | – | – | – |

- **本机直接改仓库就行**：本机 pi 已经用 `pi install` 把 `~/Projects/pi-extensions` 下的 compaction-model、dv-rampup、dv-vp、dv-debug、thu-eda 作为本地包装上了，pi 直接从这些目录加载，改完重启 pi 或执行 `/reload` 就生效。改完提交并推送，Mac 上 `git pull` 后再打包。
- **仓库的来历**：2026-12-01 新建，原名 dv-extensions，同日改名为 pi-extensions，并把 compaction-model、`offline/` 和本文档从 `~/Projects/pi` 移了进来（那个目录不是 git 仓库，现在只留一个说明；GitHub 会把旧仓库地址重定向过来）。各个 skill 原来的开发历史没有推到 GitHub，因为旧历史里有清华 license 服务器的地址。这些历史（main、stimulus-skills、feat/behavior-checker-skills 三个分支，共 95 个提交）归档在本机的裸仓库 `~/Projects/dv-skills-history.git`，例如可以用 `git -C ~/Projects/dv-skills-history.git log feat/behavior-checker-skills` 查看。
- `thu-eda/`、`.superpowers/`、`.removed/`、`__pycache__/` 都写进了 `.gitignore`，不进仓库。
- **新加 skill**：放进对应 extension 的 `skills/<名字>/` 下，同组内仍按同级目录互相引用。新子代理按 pi-subagents 的格式放进 `agents/`，新编排命令放进 `prompts/`。
- **子代理的格式**（从 opencode 一次性转换过来，以后直接维护这个格式）：
  - `tools:` 用逗号分隔，例如 `read, grep, find, ls, bash, edit, write`
  - 需要再派发子代理的，写 `allowNestedSubagents: true`
  - skill 白名单写 `skills: a, b`，同时写 `inheritSkills: false`
  - `systemPromptMode: append`，保留 pi 自带的工具说明
  - 转换时 `plan-review` 原来的 shell="ask" 改成了允许（pi 的子代理不能交互），edit 仍然禁止。
- **编排命令**：`/ramp-up`、`/vp-orchestrator`、`/dv-mas` 在主会话里运行，用 pi-subagents 派发子代理。命令后面跟的文字会放到提示末尾作为任务，例如 `/ramp-up 分析 rtl/foo.sv`。**本机还没装 pi-subagents**（需要你手动装，见下），装上之前这些编排命令派发不出子代理。
- **同级目录在组内依然成立**：`verification-planning/dispatch.py`、`generating-behavior-checkers/dispatch.py` 以及文档里 `../<skill>` 这类路径照常可用。组与组之间只按名字引用。搬迁前后各跑了一遍全部测试，结果完全一致。
- **dv-debug 带一个 MCP server**（2026-12-01 起；fsdbq/covq 原来在 `~/Projects/fsdb-waveform-skills` 单独开发，已经合并进来，那个仓库只留作历史）：fsdbq、covq、fsdbrc 的 28 个子命令都是工具（`fsdb_value`、`cov_items`、`fsdb_rc` 等），装上 dv-debug 后 pi 自动注册，调试时由 tool_search 按需加载。服务器上需要 Verdi（fsdbq/covq 自己加载 Verdi 环境），以及 3.6 以上的 python3；没有的话会自动改用 Verdi 自带的 Python。用法、ssh 远程配置、Claude Code 配置见仓库根目录的 README。
  - 已验证：本机 pi 能连上 server，28 个工具全部注册；断网安装 skill 包后同样能连上；在清华服务器上用真实的 Verdi（Python 3.14 和 Verdi 自带的 3.6）跑通了单元测试和波形/覆盖率查询；DeepSeek 在 pi 里自己通过 tool_search 找到工具，答对了一个失败用例的错误、取值和驱动语句。
  - 行为检查器流程在远程机器上调用 `~/Tools/fsdb_tool/fsdbq`，要更新那份工具，在那台机器上运行 `dv-debug/scripts/install-tools.sh`。
  - covq 也在 fsdbq 的后台进程里运行（2026-12-01 起），两个工具共用一个 Verdi license：只有第一次调用要签出（清华服务器上约 10 秒），之后每次调用都在 1 秒内。参数里带 `/dev/fd/N`（bash 的 `<(...)`）的调用会改为直接运行，因为后台打不开调用方的文件描述符。
- **依赖提示**：打包时会记录每个包提到了哪些其他包的 skill（manifest 的 `refs` 列），安装时缺了会提醒。dv-rampup 和 dv-vp 互相引用，**应该一起装**；dv-debug 可以单独装。`thu-eda` 只在本机用，不进 skill 包。
- **Claude Code 照常可用**：`~/.claude/skills` 是一个普通目录，里面是指向 `~/Projects/pi-extensions/*/skills/*` 的软链接，Claude Code 自己的 `synced/` 也在里面。以后新加 skill，要在这里补一个软链接，Claude Code 才能看到。
- 重复安装、更新、`--uninstall`、`--dry-run` 都和扩展包一样，也可以用 `--only dv-debug` 只装其中一个。
- analyse-tool 已经删除，其他 skill 里对它的引用也清理掉了。备份在 `~/Projects/pi-extensions/.removed/analyse-tool-20261201.tar.gz`（已加入 `.gitignore`）。
- opencode 已经从本机删除（2026-12-01）：配置、数据（包括会话记录和 `auth.json`）、state 目录，以及 `config.fish` 里的 PATH 设置。

## 包的结构

```
pi-offline-bundle/
├── install.sh          服务器安装脚本
├── manifest.tsv        每个扩展的 name / type / 来源 / ref / commit
├── BUNDLE_INFO         打包时间、pi/node 版本、打包平台、是否含原生依赖、内容指纹
├── packages/<name>/    各个扩展（pi-subagents 带有 node_modules）
└── agents/             子代理定义（启用 my-agents 时才有内容）
```

## 验证记录（2026-12-01）

- **skill 改为分组 extension 之后**：
  - 断网环境里，扩展包和 skill 包装进全新的 agent 目录：6 个包，pi 启动没有报错；加载 30 个 skill（29 个是你的，1 个是 pi-subagents 自带的）；`/ramp-up`、`/vp-orchestrator`、`/dv-mas` 三个命令都在。
  - **用 DeepSeek 实际跑了一次**（deepseek-flash）：
    - pi-subagents 列出了包里的子代理：`behavior-analysis` 来自 dv-rampup，`plan-review` 和 `coverage-fill` 来自 dv-vp。
    - 派发 `plan-review` 后，它报告自己只有 `read, grep, find, ls, bash` 这几个工具，没有 edit/write，和 opencode 里"禁止编辑"的设定一致；可用 skill 只有 `reviewing-verification-plan, vplan-tools`，白名单生效。
  - 这次测试发现了一个问题：包装在 `~/.pi/agent/` 里面时，pi-subagents 找不到包里的子代理（原因见"在服务器上：安装"一节）。默认安装位置已经改到 `~/.pi/offline-packages`。
  - 删掉 analyse-tool 之后，`generating-behavior-checkers` 的 257 个测试全部通过。`ramping-up-on-legacy-rtl/test_rampup.sh` 的失败与这次改动无关：一是本机没有 tcsh，二是它测试的 `rampup.csh` 在已提交的 HEAD 里就已经不存在了。

- **两个包分开打、一起装**：扩展包（pi-subagents、pi-goal-x、compaction-model，约 9.4 MB）和 skill 包（30 个 skill，约 950 KB），在**断网**环境里装进一个全新的 agent 目录：
  - settings 里登记了 33 个包；启动 pi 后 stderr 没有任何报错。
  - 14 个 `/goal*` 命令和 `/compaction-model` 都在。共加载 31 个 skill：你的 30 个，加上 pi-subagents 自带的 1 个。
  - 装好的 `vplan.py` 能正常运行。在安装后的副本里跑 `generating-behavior-checkers` 的 `test_dispatch`，全部通过；这组测试会检查拼出来的 `analyse-tool` 同级路径确实存在，说明同级目录布局在安装后依然成立。
  - 只装一部分时：`fsdb-tool` 加 `debugging-with-waveforms` 不会有提示；单独装 `generating-behavior-checkers` 会准确列出缺少的 5 个 skill。

- **去掉 superpowers 之后**：包里只剩 pi-subagents 和 compaction-model 两个扩展，约 6.5 MB。在断网环境里装到全新的 agent 目录后，两个扩展都能正常加载，stderr 没有报错。唯一的 skill 是 pi-subagents 自带的 `council-mode`。下面几条记录是去掉之前（3 个扩展时）测的，脚本本身没有改动。

- **在 Linux 上打包**：包里正好是这 3 个扩展，约 7.0 MB，没有任何被排除的路径；pi-subagents 的 `node_modules` 完整；没有残留的临时目录。
- **在模拟的 macOS 环境里打包**：PATH 里只放 macOS 也有的命令，没有 `sha256sum` 和 `flock`；`tar` 换成 bsdtar（和 macOS 自带的是同一个 libarchive 实现）；`uname` 返回 `Darwin/arm64`，确保走的是 macOS 分支。用 `bash -x` 确认实际执行了带 `--no-mac-metadata --no-xattrs` 的打包命令。产物用 GNU tar 解压没有任何警告，也没有 `._*` 文件；`shasum` 生成的校验文件能通过 Linux 上的 `sha256sum -c`。
- **锁**：有进程持有锁时，第二个运行会被拒绝；持有者的 pid 已经不存在时，旧锁会被清理掉，然后正常继续。
- **原生依赖检查**：用一个限定 `os=darwin` 的包和一个 `.node` 文件做测试，两个都被检出；正常的扩展不会报。
- **服务器端**：把模拟 macOS 环境打出的包，安装到一个全新的空 agent 目录里，全程在**断网**的命名空间里进行（用 curl 确认过连不上外网）。安装成功；启动 pi 后 stderr 没有任何报错。pi-subagents 的 21 个命令和 6 个 prompt 都注册了，`/compaction-model` 也在。共加载 16 个 skill，全部来自扩展包自身；你自己的 skill 一个都没有。
- **没有验证到的**：没能在真正的 bash 3.2 上运行。本机编译 bash 3.2 被权限拦下了，所以只是逐行检查过脚本里没有 bash 4 才有的写法，也没有"`set -u` 下展开空数组"这个 bash 3.2 下的常见问题。**第一次在 Mac 上运行 `./sync.sh` 才是真正的验证**，如果报错，把输出发给我。
