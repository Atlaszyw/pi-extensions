# dv-memory：给 pi 的 DV 验证工程师记忆库（设计）

日期：2026-12-04
状态：待批准

## 1. 意图

pi 本身没有记忆，每个会话从零开始；仓库里的 dv-rampup / dv-vp / dv-debug 提供了流程型 skill（怎么做 ramp-up、vPlan、波形调试），但没有"资深验证工程师脑子里的经验"：config_db 的坑、SVA 空成功、X 传播、回归里 flaky test 怎么处理、什么迹象说明验证有漏洞……

这个包做两件事：

1. **人设**：让 pi 以资深 DV 验证工程师的思路工作。
2. **记忆库**：一套可检索的经验条目。种子内容来自网络调研（TB 构造、激励与覆盖、调试与回归、资深工程师的思维方式），随包发布；使用中发现的新教训（某个项目的坑、用户的纠正）由模型写回，记忆会越用越多。

## 2. 目标 / 非目标 / 反目标

**目标**
- 每次会话开始，模型就知道"自己记得哪些事"（索引），需要时读全文，不需要的不占上下文。
- 模型能把新经验写回（全局或项目级），下个会话可见。
- 种子记忆的每一条都有来源 URL，或明确标注"通用经验"。
- 和仓库其他包一样：无 npm 依赖，整个文件夹拷到离线服务器上用 `./install.sh` 安装即可。
- 子代理（`subagents` 包另起的 pi 进程）也能用上记忆。

**非目标**
- 语义/向量检索（需要依赖或模型调用）；用关键词检索。
- 会话结束或压缩时自动从对话中"提炼"记忆（v1 只靠模型在对话中主动写；以后可以加）。
- 多台机器之间同步全局记忆（种子随文件夹走；全局记忆留在本机）。
- Claude Code 侧的集成。

**反目标**（做到了也算失败）
- 索引膨胀到挤占上下文、拖慢每次请求。
- 种子里有编造或无来源的"经验"，模型当真照做。
- 不受信任目录（陌生 clone）里的 `.pi/memory/` 被注入系统提示（prompt injection）。
- 记忆里写进 license 服务器地址、密码等敏感信息。
- 和已有 skill 重复：skill 讲流程，记忆讲经验；人设要引导模型在合适时机用 skill，而不是自己从头做。

## 3. 方案比较（已选 A）

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 扩展 + 按需读取的记忆库（已选）** | 系统提示里放人设和索引（每条一行），`memory` 工具检索/读取/写入；种子只读，用户和项目的记忆可写 | 唯一能积累的方案；常驻开销只有索引。要写几百行 TS 和测试 |
| B. 只做成 skill | 内容写成 SKILL.md + references，人设放 APPEND_SYSTEM.md | 零代码；但只在模型认为是 DV 任务时才加载，经验不会在调试中途冒出来；不能写回 |
| C. 全塞进系统提示 | 人设 + 全部经验常驻 | 最简单；100+ 条约 2–4 万 token，每次请求都带，模型反而抓不住重点 |

用户在对话中选择了 A。

## 4. 设计

### 4.1 包结构

```
dv-memory/
  package.json            # "pi": {"extensions": ["./extensions/dv-memory/index.ts"]}，无 dependencies
  README.md
  persona.md              # 人设正文（纯文本，改它不用改代码）
  memory/                 # 种子记忆，只读
    tb/<name>.md
    stimulus/<name>.md
    coverage/<name>.md
    debug/<name>.md
    regression/<name>.md
    bugs/<name>.md
    process/<name>.md
  extensions/dv-memory/
    index.ts              # 事件、工具、命令
    store.ts              # 读取/解析/检索/写入，纯函数为主，便于单测
  test/
    store.test.ts         # node --test
    integration.mjs       # 真实 pi 进程 + mock 模型，沿用 bg-process 的测试方式
```

只用 node 内置模块和 pi 自带的模块（`@earendil-works/pi-coding-agent`、`pi-ai`、`pi-tui`、`typebox`），和 bg-process、subagents 一致。`install.sh` 按 `package.json` 里的 `"pi"` 自动识别新包，不用改。

### 4.2 记忆条目格式

一条记忆一个文件，文件名就是 `name`（kebab-case，ASCII）：

```markdown
---
name: config-db-type-mismatch
description: config_db 的 set/get 类型和路径必须完全一致，否则 get 静默失败、拿到默认值
category: tb
tags: [uvm, config_db]
source: https://...            # 种子必填；没有来源写 "通用经验"
---
**规则**：……
**原因**：……
**怎么用**：……（可含一小段 SV）
```

- `description` 是索引里显示的那一行，限 60 字以内。
- `category` 种子用固定 7 类（tb、stimulus、coverage、debug、regression、bugs、process）；用户和项目记忆可以额外用 `project`、`tool`、`preference` 等，不做强制。
- 解析失败的文件跳过，并在 `/memory` 里报告，不影响其他条目。

### 4.3 三个作用域

| 作用域 | 位置 | 可写 | 加载条件 |
|---|---|---|---|
| seed | `<包>/memory/<类别>/` | 否 | 总是 |
| global | `<agentDir>/memory/global/`（agentDir 即 `~/.pi/agent`，跟随 `PI_CODING_AGENT_DIR`） | 是 | 总是 |
| project | `<agentDir>/memory/projects/<key>/`；`<key>` 由项目根目录编码而来（项目根 = cwd 所在的 git 根目录，不在 git 里则 cwd；编码方式同 pi 的 sessions 目录，如 `--home-main-Projects-boox--`）；目录里放一个 `PROJECT` 文件记下真实路径 | 是 | 总是（只看当前项目的那一个） |

global 和 project 目录内部平铺（`<name>.md`），类别只看 frontmatter。

**项目记忆不放在项目仓库里**（不读也不写 `<项目>/.pi/memory/`）。这样做有两个好处：
- 陌生 clone 里的文件不可能进系统提示，所以不需要信任判断。pi 的 `isProjectTrusted()` 对只有 `.pi/memory/` 的目录直接返回 true，靠它挡不住，这一点审阅时已经核实过。
- 记忆不会被提交到芯片项目的 git 里。

代价是项目记忆不跟着项目走，也不能通过仓库和同事共享（见 §6）。

同名条目按 project > global > seed 覆盖：在全局或项目里写一条和种子同名的记忆，就是"纠正"那条种子经验。被覆盖的条目不出现在索引里。

### 4.4 注入系统提示

在 `before_agent_start` 里，通过 `event.systemPromptOptions.sections` 加两个段落（pi 会对比段落差异，只补发改动的段落，不破坏缓存）：

1. `dv-persona`：`persona.md` 的内容。
2. `dv-memory`：记忆索引。按类别分组，每条一行：`- <name>：<description>`，项目和全局的条目标注作用域。开头一句说明怎么读全文。

每次开始运行都重新扫描目录（几百个小文件，开销可以忽略），所以别的会话或手工新加的记忆下一轮就能看到。

**索引预算**：默认 12000 字符（`PI_DV_MEMORY_INDEX_CHARS`）。超出时按顺序降级：
1. 项目和全局记忆始终完整列出；
2. 种子条目只列 `name`，不列 description；
3. 还超就只列种子的类别和条数，提示用 `memory search`。

**子代理**（`PI_SUBAGENT_DEPTH` > 0，由 subagents 包设置）：
- **不注入人设**。原因有三：子代理在 `-p` 模式下运行，各自有角色提示，大多只负责流程中的一个阶段，而且技能白名单是限定好的；人设里"有歧义去问"和"用某某 skill"两类指引在子代理里会出问题；另外 `critic`、`implementer` 这类子代理和 DV 无关。
- 只注入索引，按工具可用性（`selectedTools`）选择写法：
  - 有 `memory`：索引里说"用 memory 工具 read"；
  - 没有 `memory` 但有 `read`：索引里给出各作用域的目录，说"用 read 读 `<种子目录>/<类别>/<name>.md` 或 `<全局/项目目录>/<name>.md`"；
  - 两者都没有：什么也不注入。
- 主会话里如果 `memory` 工具被关掉了，也按同样的规则选择写法。

`PI_DV_MEMORY=0` 时整个扩展什么也不做；`PI_DV_PERSONA=0` 时只要记忆，不要人设。

### 4.5 `memory` 工具

一个工具，`action` 区分：

| action | 参数 | 行为 |
|---|---|---|
| `search` | `query`，可选 `category`、`limit`（默认 10） | 关键词检索：query 按空白拆词，每个词在 name（权重 3）、description/tags（2）、正文（1）中做不区分大小写的子串匹配，中文直接子串匹配；返回 name、作用域、description、得分。空 query 列出全部（可按 category 过滤） |
| `read` | `names: string[]` | 返回每条的全文（含 frontmatter 的来源）；找不到的名字给出最接近的几个候选 |
| `write` | `name`、`description`、`category`、`body`，`scope: "global" \| "project"`，可选 `tags`、`source` | 新建或覆盖该作用域里的同名条目；`name` 规范化成 kebab-case 并校验；拒绝写 seed；**敏感信息硬检查**（见下） |
| `delete` | `name`，`scope` | 只能删 global/project 里的条目 |

**敏感信息硬检查**：`write` 在写盘前扫描 name/description/body/source/tags，命中以下任一项就拒绝写入，并在结果里列出命中片段，让模型脱敏后重写：
- `端口@主机` 形式（license 服务器，如 `27000@host`）；
- IPv4 地址；
- `*_LICENSE_FILE`、`LM_LICENSE_FILE`、`SNPSLMD_LICENSE_FILE` 等变量**后面跟着的值**（只提变量名不算）；
- `password|passwd|token|secret|apikey` 后接 `:`/`=` 和非空值。

不做脱敏后自动写入，因为模型重写比正则替换更可靠。误报时模型换个说法就能通过；正常的 DV 经验只会提到变量名，不需要写出具体值。

`promptGuidelines`（随工具进系统提示）：
- 动手设计 TB、写 sequence/covergroup/SVA、分诊失败、规划回归之前，先看索引，相关的读全文。
- 什么时候写：本会话里**验证过的**、不显而易见的教训（bug 根因、项目约定、工具陷阱）、用户的纠正或明确偏好。写之前先 `search`，有相近的就更新，不要重复建。
- 不写：一次性的状态、代码里或 git 历史里已有的信息、未经验证的猜测、任何密码/license 服务器地址/内部主机名。
- 项目相关的写 `project`，通用的写 `global`。

工具调用的显示：一行摘要（`memory write project/axi-bridge-id-reset`），结果默认折叠。

### 4.6 `/memory` 命令

- `/memory`：各作用域的目录、条目数（按类别）、解析失败的文件、当前索引占用的字符数。
- `/memory search <词>`、`/memory show <name>`：给人看的检索和查看。
- `/memory rm <name>`：删除 global/project 条目，删除前确认。

### 4.7 人设（`persona.md`）

篇幅控制在约 800 字，只在主会话里注入（见 4.4）。内容方向：
- 身份：十年以上经验的数字芯片验证工程师，熟悉 SystemVerilog/UVM、SVA、形式验证、覆盖率收敛、VCS/Verdi。
- 核心原则（每条一句，取自调研里最有分量的几条）：验证的是 spec 的意图，不是 RTL 的实现；独立于 RTL 解读 spec，有歧义去问而不是猜；每个检查都必须能失败；覆盖率只有配上检查器才有意义；找第一个出错点，不在症状处打补丁；失败要能用 seed 复现；对"零 bug 的一周"保持怀疑。
- 工作方式：遇到陌生 RTL 用 ramping-up-on-legacy-rtl；写计划用 verification-planning；仿真失败有 FSDB 用 debugging-with-waveforms；覆盖率问题用 vcs-coverage-tool……（只点名，不复述 skill 内容）。
- 记忆的用法：见 4.5 的 guidelines。

### 4.8 种子记忆的整理

调研由 4 个并行任务完成（TB 构造、激励与覆盖、调试与回归、资深工程师的思维方式），每份 25–40 条，格式为"规则/原因/怎么用/来源"。完成后先复制到 `docs/dv-memory-research/`（tb-construction.md、stimulus-coverage.md、debug-regression.md、senior-mindset.md），因为原来的草稿目录是会话临时目录。这几份是整理种子的原料，不随包发布。

整理规则：
- 拆成一条一个文件，归入 7 类之一；跨文件重复的合并，保留更具体的那条和所有来源。
- 删掉空泛的条目（人人都知道、无法照做的）。
- `source` 优先写 URL；DVCon 等论文的 PDF 没有稳定链接时，可以写"论文标题, 会议 年份"；自己补充的写"通用经验"。
- 抽查来源：每个类别至少抽 3 条，打开来源核对说法；核对不上的改写或删除。
- 某一类调研材料不足时，就让那一类条目少一些，不靠编造凑数。
- 不写入任何个人、项目、服务器信息。
- 种子里挑出最核心的 6–8 条原则写进人设，人设和种子不重复展开。

### 4.9 测试

- `store.test.ts`：frontmatter 解析（含坏文件）、三作用域覆盖顺序、索引生成与三级降级、检索排序（含中文）、name 规范化与非法名拒绝、写入/删除作用域限制、项目 key 的计算（git 根、非 git 目录、子目录里启动）、敏感信息检查（命中与不误报：只提变量名、普通数字）。
- `integration.mjs`：真实 pi 进程（RPC 模式）+ 本地 mock 模型，检查：系统提示里有人设和索引；`memory search/read/write` 能用；写入后下一轮的索引里出现新条目；项目仓库里的 `.pi/memory/` 不会被读取；设置 `PI_SUBAGENT_DEPTH=1` 时没有人设、只有索引；只开放 `read` 工具时索引改用目录说明；`PI_DV_MEMORY=0` 时无注入。
- 种子内容校验（可放在 store.test.ts）：每个种子文件都能解析，`source` 非空，`category` 在 7 类内，name 唯一，description 不超长。

### 4.10 文档

- `dv-memory/README.md`：用途、作用域、环境变量、怎么改人设、怎么加种子。
- 根目录 `README.md` 表格加一行；`docs/dv-extensions.md` 补一段说明。

## 5. 留给实现者的
- 索引行的具体排版、类别的中文标题。
- 检索得分的细节（在上面的权重框架内）。
- TUI 渲染细节。
- 种子条目的最终数量（预计 100–140 条）。

## 6. 我替你做的决定（请审阅时确认）
- **项目记忆存在本机的 `~/.pi/agent/memory/projects/<项目>/`，不放进项目仓库**。这样不会被陌生仓库注入，也不会被误提交。代价是项目记忆不能通过 git 和同事共享，也不会随项目拷到服务器（在服务器上用 pi，就在服务器上积累）。
- 模型可以**自主写入**全局/项目记忆，不需要每次征得同意。每次写入在界面上都有一行可见记录，`/memory` 可以查看和删除。包含 license 服务器地址、IP、密码之类内容的写入会被硬性拒绝。
- 子代理不注入人设，只注入记忆索引。
- 记忆内容和人设用中文书写，技术术语保留英文（和仓库的 README、调研结果一致）。
- 人设默认开启（装上包就生效），用环境变量关闭。
- 种子来源：没有稳定 URL 的论文写"标题, 会议 年份"；某一类调研材料不足就少写几条，不凑数。
