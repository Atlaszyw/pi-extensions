# 三轴分类法

## 入口 Entry（可多值；`E-X@agent` 用于标明行内某个 agent 的归属）

| 值 | 判定信号 | 反例 |
|---|---|---|
| E-INIT | TB 主动发起事务：host 命令、门铃、写请求、配置包 | DUT 发出请求、TB 回应的接口 → E-RESP |
| E-RESP | DUT 是 master，TB 回应：存储器读响应、状态汇的 ready、总线 slave；**无状态**或只有队列状态 | 对端有 busy/idle/done 语义 → E-PEER |
| E-PEER | 对端是一个有状态的模块，跨多个接口或信号：请求-就绪-完成-idle，需要维持一致性（例如 idle 在 busy 期间必须为低） | 单个 valid/ready 汇 → E-RESP |
| E-STREAM | 流式源/汇，关注速率、包长、背压 | 带事务 ID 的请求响应 → E-INIT/E-RESP |
| E-LAYER | 上层事务被拆分到下层协议（包到 flit、命令到多拍） | — |
| E-REG | 通过寄存器或存储配置 | 寄存器属性本身（复位值、读写属性）→ S-CSR |
| E-SIG | 边带、准静态信号：中断输入、模式脚、使能 | 有握手的信号组 → 对应的事务入口 |
| E-CLKRST | 时钟、复位、电源 | — |
| E-BACKDOOR | 后门预置、force | 不能用于控制类 FSM（见 C-PRELOAD） |

多实例同构接口用 `Multi` 列表示（实例数或 `N`），不重复写入口。

## 结构 Structure（可多值）

| 值 | 判定信号 | 实现位置（供下游参考） |
|---|---|---|
| S-BASIC | 单一意图，单一路径 | L3 内核 |
| S-CORNER | 边界、极值、满/空 | L3 profile，dist 对边界加权 |
| S-CAUSAL | A 接口的事件导致 B 接口的行为 | L3，同步点等待可观测状态 |
| S-CONC | 多源同时争用同一资源 | L3，PAR 加约束让各源瞄准同一资源 |
| S-INTERLEAVE | 多条事务链处于不同阶段 | L3 profile，**响应侧时延偏斜** |
| S-RACE | 同拍或相邻拍、"同时"、"与……竞争" | L3 的 ALIGN 算子：锚点 + 偏移 {0,±1,±2} |
| S-EVENT | 脉冲、电平、边沿事件，重复与合并 | 扰动层或 L3 |
| S-ERR | 错误输入 + 检测 + **恢复** | L3 profile，恢复段必选 |
| S-RECONF | 流量进行中重配置 | L3 |
| S-LIFE | 复位、掉电、门控打断运行 | L4 生命周期注入器 |
| S-QUIESCE | 排空、静止判定、idle 上报、伪静止 | L4 静止点加 L3 的 wait_quiesce |
| S-INTERACT | 两个特性相互影响 | L4 配对 |
| S-STRESS | 长时间运行、回绕、累积 | L4 长跑 |
| S-PERF | 吞吐、饱和、突发 | L3 profile，不叠加 L4 打断 |
| S-CSR | 寄存器属性 | 内建 RAL seq |

## 可控性 Control（单值，取主导手段）

| 值 | 用于 | 不能用于 |
|---|---|---|
| C-RAND | 调整分布或 profile 就能到达 | — |
| C-TRIG | 必须在 DUT 处于某个状态或某个瞬间时施加（需要探针） | — |
| C-PRELOAD | 数据量：计数器、存储内容 | **控制类 FSM**：多个 FSM 之间的隐含一致性会被破坏，造成假失败 |
| C-NOSIM | 仿真不可达，例如形式验证专属的不变量 | 只是"很难"到达的情况 → C-TRIG |

## 示例（通用命令调度器：host 命令队列、DMA 读通道、若干加速器对端、功耗管理）

| 行意图 | Entry | Structure | Control |
|---|---|---|---|
| host 命令入队后被调度 | E-INIT@cmdq | S-BASIC | C-RAND |
| DMA 读响应乱序返回 | E-RESP@dma | S-INTERLEAVE | C-RAND |
| 加速器 busy 期间新命令必须排队 | E-PEER@acc | S-CAUSAL | C-RAND |
| 取消命令与加速器 done 同拍到达 | E-INIT@cmdq\|E-PEER@acc | S-RACE | C-TRIG |
| 全部通道空闲后 N 拍内发出 power-down 请求 | E-PEER@acc | S-QUIESCE | C-RAND |
| 加速器 idle 抖动时不得发出 power-down 请求 | E-PEER@acc | S-QUIESCE\|S-EVENT | C-RAND |
| 调度中途掉电或复位 | E-CLKRST | S-LIFE | C-RAND |
