# E-PEER：对端行为模型（有状态，跨多个接口）

控制类 DUT 的周边往往是"有自己状态机的模块"，例如引擎、加速器、下游通道。DUT 与它们的交互跨多个接口和信号，比如 req/ready、done、idle、busy、credit。**为每个对端建一个模型，用同一个状态机驱动它的全部接口**，这样对端行为天然一致；违例只能故意打开。

## 模型状态机（典型）

```
IDLE --(观测到 req && 接受)--> BUSY --(处理完毕)--> DONE --(释放)--> IDLE
 idle=1                         idle=0               done 脉冲          idle 在 release_delay 拍后回到 1
```

每个转移的时延都是策略 knob。是否接受请求（ready）取决于状态和背压策略。

## 策略 knob

| knob | 含义 | 重点 dist |
|---|---|---|
| `accept_delay` / `ready_delay` | 接受请求前的等待 | 0、最大值 |
| `proc_delay` / `done_delay` | 处理时长 | 0、超过 DUT 超时门限 |
| `idle_release_delay` | done 之后多久把 idle 拉回 1 | 0、最大值 |
| `done_order` | 多个在途请求的完成顺序 {IN, OOO, REVERSE} | IN |
| `max_inflight` | 对端能同时接受的请求数 | 1、最大值 |
| `no_done` | 不产生 done（用于超时） | 关 |
| `idle_glitch` | idle 短暂拉高后又回落（伪空闲） | 关 |
| `early_done` / `idle_early` | 违反一致性规则 | 关，只在错误 profile 中打开 |

多实例时，按实例区分的取值用预设表达，例如 `acc_peer_skew` 里各实例取不同的 done_delay。POLICY 的绑定只接受 Policies 中登记过的 knob 名。

## 一致性规则（Consistency_Rules 必填）

把对端在真实系统中保证的事情写下来，例如：

- 从接受请求到 done 之前，idle 保持为 0；
- done 只在 BUSY 状态下产生，每个请求只产生一次；
- idle 在 done 之后 `idle_release_delay` 拍内回到 1；
- 未完成的请求数不超过 `max_inflight`。

只有违例 knob 打开时，模型才故意违反某一条规则；这一条同时作为注入通道登记。

## 静止判定相关

DUT 的"全部空闲时上报"依赖各对端的 idle。对端模型要能产生以下几种情形：

- 所有实例同时空闲，以及按不同顺序逐个空闲（idle_release_delay 偏斜）；
- 一个实例空闲后立即接到新请求（静止被打断）；
- idle 抖动（伪空闲）。

这些都是策略，场景通过 POLICY 选择。

## 示例

```
Infra_ID=acc_peer Kind=peer Entry=E-PEER Interfaces=acc[0]|acc[1]
Policies=ready_delay:[0:32]:0 and 32;done_delay:[0:300]:0 and >TIMEOUT;idle_release_delay:[0:32]:0 and 32;done_order:{IN,OOO}:IN;no_done:{0,1}:0;idle_glitch:{0,1}:0
Injection_Channels=item:acc_item.err_kind
Consistency_Rules=idle=0 from accept to done;one done per request;idle returns within idle_release_delay after done;inflight<=max_inflight
Uses_L1=acc_rsp_seq
```
