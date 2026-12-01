# dv-extensions

数字验证（DV）用的 pi coding agent 扩展：接手陌生 RTL、写验证计划、看波形定位问题。每个目录是一个独立的 pi 包。

| 包 | 内容 | 命令 |
|---|---|---|
| `dv-rampup` | 陌生 RTL 模块的 ramp-up 分析：结构拓扑、设计模式、行为、完整性审计（5 个 skill、5 个子代理） | `/ramp-up` |
| `dv-vp` | 验证计划全流程：特性提取、方法分配、覆盖模型、TB 架构、计划评审、追溯审计、覆盖代码、激励架构、DV MAS（17 个 skill、18 个子代理） | `/vp-orchestrator`、`/dv-mas` |
| `dv-debug` | 波形调试（FSDB）与 DUT 行为检查器的生成、映射、分诊（7 个 skill） | – |

`dv-rampup` 和 `dv-vp` 互相引用对方的 skill，要一起装。

## 安装

```sh
git clone git@github.com:Atlaszyw/dv-extensions.git ~/Projects/dv-extensions
cd ~/Projects/dv-extensions
pi install ./dv-rampup
pi install ./dv-vp
pi install ./dv-debug
```

pi 直接从这个目录加载，`git pull` 之后重启 pi 或 `/reload` 即可生效。

子代理（`agents/`）和编排命令需要 [pi-subagents](https://github.com/nicobailon/pi-subagents)：

```sh
pi install git:github.com/nicobailon/pi-subagents
```

## 依赖

- Python 3：各 skill 的脚本只用标准库
- `fsdb-tool` / `debugging-with-waveforms`：Verdi（通过 Verdi 自带的 Python NPI 读 FSDB）
- `generating-behavior-checkers` 一组：slang，以及 VCS + UVM 跑 smoke
- `dv-rampup`：可选 `pyslang`（`pip install pyslang`），有它结构和数据流分析更准

## 目录约定

```
dv-xxx/
  package.json   # "pi": {skills, prompts}；"pi-subagents": {agents}
  skills/        # 每个子目录一个 skill（SKILL.md）
  agents/        # pi-subagents 子代理定义
  prompts/       # 编排命令（prompt 模板）
```

skill 之间按同级目录互相定位（`<skill>/../<other-skill>`），同一个包里的 skill 不要拆开放。

## 在 Claude Code 里用

把各个 skill 目录链接到 `~/.claude/skills/`：

```sh
for d in ~/Projects/dv-extensions/dv-*/skills/*/; do ln -sfn "$d" ~/.claude/skills/; done
```
