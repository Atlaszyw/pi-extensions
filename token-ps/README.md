# token-ps：实时与每轮 Token/s 速率统计（单扩展、零依赖）

计算并展示每次模型回复的生成速度（tokens/s）和首字延迟（TTFT）：

- **流式实时显示**：请求等待期间在底部状态栏显示等待耗时，首个增量到达后实时刷新当前 `tok/s`、累计输出 tokens 与 `ttft`；若 provider 在流式期间未返回 `usage.output`，先按中英文启发式字符估算并加 `~` 前缀，结束时自动切换为精确值。
- **双口径精确结算**：回复结束后结合 `usage.output`（已包含 reasoning/thinking tokens）与单调时钟耗时，分别计算**纯解码速率（decode tok/s，扣除 TTFT）**与**端到端速率（e2e tok/s，含 TTFT）**；对单 chunk 非流式响应自动跳过 decode 速率，避免除以极短间隔产生失真峰值。
- **会话聚合与历史恢复**：按总输出 tokens / 总耗时做加权平均统计，支持多模型分组汇总；`/resume`、`/fork` 或 `/tree` 切换分支时自动从会话记录的 `usage.output` 与 `durationMs` 重建速度统计。
- **状态栏兼容**：使用标准 `ctx.ui.setStatus("token-ps", ...)`，与 `personalize` 的 git 状态栏、`bg-process` / `intercom` 的共用按钮行互不冲突。

`package.json` 没有 `dependencies`，只用 node 内置模块和 pi 自带的 `@earendil-works/pi-coding-agent`。`./install.sh` 会直接识别。

## 安装

```sh
pi install ~/Projects/pi-extensions/token-ps
```

服务器上随整个 pi-extensions 文件夹用 `./install.sh` 安装，或 `./install.sh --only token-ps`。

## 状态栏展示

- 等待首字：`tps: waiting 650ms`
- 流式生成中（估算）：`~61.2 tok/s · ~48 tok · ttft 420ms`
- 流式生成中（provider 已报 usage）：`61.2 tok/s · 48 tok · ttft 420ms`
- 响应完成（默认 `both` 模式）：`66.7 tok/s · e2e 50.0 · ttft 500ms · avg 62.5`

## 命令和设置

设置保存在 `~/.pi/agent/token-ps.json`（遵循 `PI_CODING_AGENT_DIR`）：

```json
{
  "enabled": true,
  "metric": "both"
}
```

| 命令 | 作用 |
|---|---|
| `/tps` 或 `/tps stats` | 查看本会话详细统计：最近一轮、会话累计加权均值与区间、按模型分组统计、最近 5 轮明细 |
| `/tps on` / `/tps off` | 开启或隐藏底部状态栏（隐藏后仍在后台记录，随时可用 `/tps` 查看） |
| `/tps metric [both \| decode \| e2e]` | 切换状态栏主指标口径（不带参数时弹出交互选择） |
| `/tps reset` | 清空当前内存中的速度统计与状态栏显示（不修改会话文件） |

## 测试

```sh
cd token-ps
npm test                  # 单元测试：估算、计时、TTFT/decode/e2e 计算、会话聚合、格式化、设置读写
npm run test:integration  # 真实 pi RPC 进程 + 本地 mock SSE provider 端到端测试
```

## 文件

```
package.json                             pi 包清单和 npm 脚本
extensions/token-ps/index.ts             入口：定位设置文件并注册扩展
extensions/token-ps/extension.ts         生命周期事件接线、实时刷新定时器、setStatus、/tps 命令
extensions/token-ps/tracker.ts           纯逻辑：计时、TTFT、流式估算、精确结算、会话聚合与历史重建
extensions/token-ps/format.ts            纯逻辑：状态栏文案与 /tps 多行报告格式化
extensions/token-ps/settings.ts          token-ps.json 原子读写和校验
test/tracker.test.ts                     单元测试：计时与统计逻辑
test/format.test.ts                      单元测试：格式化输出
test/settings.test.ts                    单元测试：设置文件读写校验
test/harness.mjs                         以 RPC 模式驱动 pi 的测试工具
test/integration.mjs                     真实 pi + mock SSE 端到端测试
```
