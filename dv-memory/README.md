# dv-memory：资深 DV 工程师人设和会增长的验证经验记忆（单扩展、零依赖）

让 pi 按资深数字验证（DV）工程师的标准工作，并带着一份可检索的验证经验：包里自带 143 条种子经验（TB 构造、激励与约束、覆盖/断言/形式、调试、常见 RTL bug、回归管理、流程与思维），agent 在工作中学到的新教训和用户的纠正可以写成全局或项目记忆，下一轮就生效。

扩展往系统提示里放两段：`dv_persona`（人设，来自 `persona.md`）和 `dv_memory`（记忆索引，一条记忆一行：名称和 60 字以内的摘要）。全文要用时，agent 用 `memory` 工具读。

整个扩展只有 `extensions/dv-memory/` 下的两个文件（`index.ts`、记忆读写和检索 `store.ts`），`package.json` 没有 `dependencies`：只用 node 内置模块和 pi 自带的 `@earendil-works/pi-ai`、`@earendil-works/pi-tui`、`typebox`，不需要 `npm install`，`./install.sh` 会直接识别为自有包。

## 安装

```sh
pi install ~/Projects/pi-extensions/dv-memory
```

服务器上随整个 pi-extensions 文件夹用 `./install.sh` 安装。装好后重启 pi 或 `/reload`。

## 三个作用域

记忆是带 frontmatter 的 markdown 文件，按作用域放在三处：

| 作用域 | 目录 | 谁写 | 用途 |
|---|---|---|---|
| 种子（seed） | `<包>/memory/<类别>/<name>.md` | 随包发布，只读 | 通用的验证经验 |
| 全局（global） | `<agentDir>/memory/global/<name>.md` | agent 或用户 | 你自己积累的通用经验 |
| 项目（project） | `<agentDir>/memory/projects/<key>/<name>.md` | agent 或用户 | 只和当前项目有关的约定、陷阱 |

`<agentDir>` 是 pi 的配置目录（`PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`）。种子类别固定 7 个：`tb`、`stimulus`、`coverage`、`debug`、`bugs`、`regression`、`process`；自己写的记忆类别可以是别的小写词。

文件名必须是 `<name>.md`，和 frontmatter 里的 `name` 一致，手写或手改的文件也一样：`write`、`delete` 都按 `<name>.md` 找文件，所以文件名对不上的文件算解析错误，不会加载，`/memory` 概况里会列出来。

项目的判定：从当前目录往上找第一个含 `.git` 的目录，找不到就用当前目录。`<key>` 是这个项目根路径的编码，规则和 pi 的会话目录一样：去掉开头的 `/`，路径里的 `/`、`\`、`:` 换成 `-`，前后各加 `--`。例如 `/home/me/chips/uart` 对应 `--home-me-chips-uart--`。项目目录里还有一个 `PROJECT` 文件，记着这个项目的根路径，方便人找。

**项目仓库里的 `.pi/memory/` 不读也不写。** 原因有两个：

- pi 的信任检查（`isProjectTrusted()`）对只有 `memory/` 的 `.pi` 目录直接放行，陌生 clone 里的文件会不经确认进到系统提示，是 prompt injection 的入口；
- 写进项目仓库的话，agent 学到的经验会被提交进芯片项目的仓库，而这些经验里可能带着项目细节。

所以项目记忆放在 agent 目录下，按项目路径分开。

### 覆盖顺序

同名（`name` 相同）的记忆，项目覆盖全局，全局覆盖种子。想改一条种子，在全局或项目里写一条同名记忆即可，种子文件本身不动。`/memory` 概况里会列出被覆盖的条目。同一作用域里重名算错误，只保留第一个。

## 系统提示里放什么

### 记忆索引（`dv_memory`）

每一轮开始前重建，所以刚写的记忆下一轮就能在索引里看到。索引按类别分组，每行 `- <name>：<摘要>`，自己写的记忆带 `〔全局〕` 或 `〔项目〕` 标记。总长受预算限制（`PI_DV_MEMORY_INDEX_CHARS`，默认 16000 个字符），装不下时依次降级：

| 级别 | 内容 |
|---|---|
| 1 | 所有记忆都带摘要 |
| 2 | 种子只留名称（逗号分隔），全局和项目记忆仍带摘要 |
| 3 | 种子只给每个类别的条数，并提示用 `memory search` 检索（只开了 `read` 时提示用 `ls`）；全局和项目记忆仍带摘要 |

种子、全局、项目记忆共用这一份预算。现在 143 条种子在级别 1 下是 11397 个字符，种子最多只能占 12000（`seed.test.ts` 检查），默认预算 16000 里剩下的约 4600 个字符留给自己的记忆：一条摘要写满 60 字、名称 35 个字符左右（种子名称的平均长度）的记忆在索引里占 103 个字符，大约还能放 44 条（名称 20 个字符时约 52 条），再多种子就会降到级别 2（只剩名称，agent 要靠 `memory search` 和名称猜）。记忆写多了，可以调大 `PI_DV_MEMORY_INDEX_CHARS`，或者清理不再有用的记忆。`/memory` 会显示当前级别和字符数。

索引怎么告诉模型读全文，取决于当前开着的工具：有 `memory` 就用 `memory` 工具；没有 `memory` 但有 `read`，就给出三个作用域的目录，让模型用 `read` 读文件；两个都没有，就不注入索引。

### 人设（`dv_persona`）

内容是 `persona.md`：验证的是 spec 的意图而不是 RTL 的实现、独立解读 spec、检查器要证明自己会失败等工作准则。只在主会话里注入。子代理（环境变量 `PI_SUBAGENT_DEPTH` 大于 0，由 `subagents` 包设置）不注入人设，只拿到索引，读取方式同上：有 `memory` 工具用 `memory`，否则有 `read` 就用 `read` 读目录，都没有就什么也没有。

## agent 用的 `memory` 工具

| action | 作用 | 主要参数 |
|---|---|---|
| `search` | 按关键词检索，返回 `<name>〔作用域〕[<类别>] <摘要>`，每行一条；空 `query` 列出全部 | `query`（空格分隔），可选 `category`、`limit`（默认 10） |
| `read` | 读全文（带作用域标题和文件原文），可一次读多条；没有时提示相近的名称 | `names`（和 `write` 一样规整，`AXI Bridge` 即 `axi-bridge`） |
| `write` | 新建或覆盖全局/项目记忆，同名即覆盖 | `scope`（`global` 或 `project`）、`name`、`description`、`category`、`body`，可选 `tags`、`source` |
| `delete` | 删除全局/项目记忆 | `scope`、`name`（同样规整） |

检索按词打分：name 命中 +3，摘要或标签命中 +2，正文命中 +1；英文按单词（2 个字符以上），中文按相邻两字。种子只读，不能 `write` 或 `delete`，要改就在全局或项目里写同名记忆。

`write` 的要求：

- `name` 只能是小写字母、数字和连字符（最长 64，会把空格等规整成连字符，不能用中文）；
- `description` 一行，最多 60 个字符，会进索引；`category` 小写字母、数字、连字符；
- `description`、`source`、`tags` 首尾是同一种引号时，中间不能再有另一种引号（这种值存进 frontmatter 后读不回原样）；
- `body` 不能为空，建议写成 `**规则**`、`**原因**`、`**怎么用**` 三段；
- 工具说明里要求 agent 只写经过验证、不显而易见的教训和用户的纠正，写之前先 `search`，已有相近条目就用同名覆盖；一条只写一件事。

### 敏感信息检查

`write` 会拒绝带这些内容的记忆，并在错误里列出命中的片段，要求去掉具体值后重写：

- license 服务器，`端口@主机` 的写法（例如 `27000@host`）；
- IPv4 地址（`§16.12.1.2` 这样的 LRM 章节号不算）；
- `LM_LICENSE_FILE`、`SNPSLMD_LICENSE_FILE` 这类 `*LICENSE_FILE` 赋值（`=`、`:`，或 csh 的 `setenv`）；
- `password`、`passwd`、`pwd`、`token`、`secret`、`api_key`、`密码`、`口令` 后面跟 `:`、`：` 或 `=` 和一个值。

这是正则检查，只拦明显的写法。检查的是 `write` 的字段（name、description、category、tags、source、body）；用户自己手写的文件不检查。

## `/memory` 命令

```
/memory                概况：三个目录、每个作用域的条数（种子按类别）、被覆盖的条目、解析出错的文件、索引的级别和字符数
/memory search <词>    检索，同 search 工具
/memory show <name>    显示全文
/memory rm <name>      删除全局或项目记忆（要在交互界面里确认；种子只读，会提示在全局写同名记忆覆盖）
```

## 环境变量

| 变量 | 作用 |
|---|---|
| `PI_DV_MEMORY=0` | 扩展什么也不注册：没有人设、索引、`memory` 工具和 `/memory` |
| `PI_DV_PERSONA=0` | 不注入人设，索引和工具照常 |
| `PI_DV_MEMORY_INDEX_CHARS` | 索引的字符预算，默认 16000；不是正整数时用默认值 |

## 改人设、加种子

**人设**：直接编辑 `persona.md`，整个文件作为 `dv_persona` 放进系统提示；每轮开始前重新读取，所以下一轮生效（文件删掉或读不了就不注入人设）。它每轮都占上下文，写短、写准则不写百科。

**种子**：在 `memory/<类别>/` 下新建 `<name>.md`，类别是上面的 7 个之一，文件名要和 `name` 一致：

```markdown
---
name: coverage-lies-audit-the-hits
description: 覆盖会说谎：100% 加全绿也要审计命中是否真实
category: coverage
tags: [coverage, audit]
source: 出处（书、文章、文档，不能为空）
---

**规则**：……

**原因**：……

**怎么用**：……
```

然后运行 `node --test test/seed.test.ts`，它检查所有种子：能解析、`source` 不空、类别和路径对得上、摘要不超过 60 个字符且单行、正文有 `**规则**`/`**原因**`/`**怎么用**`、不含敏感信息、目录里只有 `.md`，以及种子索引在 12000 个字符的种子上限内仍是级别 1（默认预算 16000，多出的部分留给自己写的记忆）。加得多了最后一条会失败，这时要合并或删掉不重要的种子，而不是放宽这个上限。

种子的来源和取舍记在 `docs/dv-memory-research/`（`tb-construction.md`、`stimulus-coverage.md`、`debug-regression.md`、`senior-mindset.md`）：每条种子的 `source` 对应这里的调研。

## 测试

```sh
npm test                    # store.test.ts（解析、读写、检索、索引分级、敏感信息、文件名校验）和 seed.test.ts（种子校验），不需要 pi
npm run test:integration    # 真实 pi（RPC 模式）+ 本地模拟模型：人设和索引进系统提示、memory 工具（含名称规整、未命中时的相近名称）、写入后下一轮索引更新、改 persona.md 下一轮生效、项目仓库的 .pi/memory/ 不被读取、子代理没有人设、只开 read 时索引改用目录说明、PI_DV_MEMORY=0、索引预算的环境变量、/memory 列出文件名不对的文件
```

集成测试需要 PATH 里有 `pi`，不联网。
