# Gate 判据

`lint --stage=N` 会运行 1..N 阶段注册的全部检查。ERROR 必须清零，每条 WARN 要在报告中逐条书面说明。

**禁止的修法（对所有代码都适用）**：为消除 WARN 或 ERROR 而新增凑数的场景、seq、字段或预设引用；改变字段归组、入口取值或 Rand；把 Status 改成 needs-input 或 out-of-scope 来躲避检查。只有当理由本身成立时，这类改动才是正确的设计。

## 阶段 1

| 代码 | 含义 | 正确修法 |
|---|---|---|
| s1/missing-row、orphan-row | vPlan 的 sim 行与 stim_plan 不一一对应 | 补行或删除多余行 |
| s1/missing-axis | 缺少三轴中的某一轴 | 补齐；确实无法判定的，改 Status=needs-input 并写明缺什么信息 |
| s1/nosim-mismatch | C-NOSIM 与 Status=nosim 不同时出现 | 两者同时设置 |
| W s1/resp-side | 文本像是响应侧行为，但 Entry 里没有 E-PEER/E-RESP | 逐行复核：如果确实是响应侧，补 `E-RESP@<agent>`；如果不是，书面说明 |
| W s1/quiesce-hint | 文本涉及排空、空闲判定，但 Structure 里没有 S-QUIESCE | 绝大多数情况应补 S-QUIESCE |
| W s1/preload-fsm | FSM 行用了 C-PRELOAD | 改为 C-TRIG 或 C-RAND |
| W s1/ops-empty | Ops 为空 | 填写原始动作短语 |
| W s1/cov-inactive | 行被置为 out-of-scope 或 needs-input，但 vPlan 链接了覆盖 | 阶段 6 会要求映射：确有激励需求就分类；vPlan 自相矛盾就写入开放问题 |

## 阶段 2

| 代码 | 含义 | 正确修法 |
|---|---|---|
| s2/agent-no-items | 用到的 agent 没有 item 盘点 | 补充盘点 |
| s2/scan-missing、W scan-extra | 盘点与扫描结果不一致 | 以源码为准，补齐或确认 |
| s2/rand-mismatch | 已有字段的 Rand 与源码不一致 | **以源码为准**；扩展子类无法改变父类字段是否 rand |
| s2/ext-dup | 扩展字段与已有字段重名 | 改名，或直接使用已有字段 |
| s2/timing-no-zero | TIMING 字段的范围不含 0 | 改成"在协议最小值之上的额外延迟"，范围从 0 开始；**不要为躲避这条规则把字段改归 RSP** |
| s2/inject-no-none、paired-legal-* | INJECT 字段设计不完整 | 见 designing-transaction-layer 的 inject-fields.md |
| s2/obs-rand | OBS 字段被标为 rand | 改为 n |
| s2/driver-req-empty | 有运行语义的字段没有写 Driver_Req | 已实现的写 existing，否则写明需求 |
| s2/no-txn-id | 响应侧或乱序 agent 没有 txn_id | 补一个由引擎分配的 CTRL 字段，RTL 没有 tag 时也一样 |
| s2/role-no-l1、l1-* | 原子 seq 缺失或 knob 非法 | 每种事务类型 × 每种角色补一个 L1 |

## 阶段 3

| 代码 | 含义 | 正确修法 |
|---|---|---|
| s3/entry-uncovered | 某个（入口, agent）没有基础设施覆盖 | 补引擎、服务或对端模型；行内只有个别 agent 用到该入口时，阶段 1 应写成 `E-X@agent` |
| s3/err-no-channel、inject-field-unknown | 错误行没有可用的注入通道 | 补通道 |
| s3/peer-no-rules | 对端模型没有一致性规则 | 写出一致性规则 |
| s3/trig-no-probe | 有 C-TRIG 行但没有探针 | 补 probe |
| s3/eng-missing、eng-orphan | infra 与 ENG seqlib 行不对应 | 两边同名 |
| W s3/probe-not-in-rtl | 探针路径在 RTL 中找不到 | 核对层次路径 |

## 阶段 4

| 代码 | 含义 | 正确修法 |
|---|---|---|
| s4/op-unmapped、opsmap-* | 有动作没有 seq 承接 | 映射到 L1 或 L2 |
| s4/l2-no-contract | L2 缺少契约 | 补齐五个布尔字段以及 Pre/Post |
| s4/calls-layer、calls-unknown | 调用关系违反层级规则 | 按层级规则调整 |
| s4/calls-slave-l1 | L2 直接调用 slave L1 | 响应 seq 只在服务内部运行；L2 不调用，场景通过 POLICY 操纵服务 |
| W s4/dup-suspect | 疑似重复 | 能用 knob 区分的就合并；不能合并的写明契约差异 |

## 阶段 5

| 代码 | 含义 | 正确修法 |
|---|---|---|
| s5/slave-l1-direct | 场景直接运行 slave L1 | 改为 `POLICY <service> preset=…` 或写具体 knob；服务由 base vseq 启动，并一直运行 |
| s5/l3-no-contract | L3 缺少契约或 Pre/Post | 补齐；这决定了 L4 能否调度它 |
| s5/l4-composed | L4 行带有组合步骤 | 把步骤移进一个 L3，并给该 L3 设置 L4_Role |
| s5/race-no-align | S-RACE 行的场景中没有 ALIGN | 用 ALIGN 加锚点和偏移构造竞争 |
| s5/race-offset | S-RACE 的 ALIGN 偏移不含 0 | 偏移写成集合 `{0,±1,±2}`；`±2` 只表示 {2,-2} |
| s5/meta-misuse | repeat、weight、preset、profile 用在了错误的算子上 | 只在 REPEAT、CHOOSE、POLICY 和 scn: 引用上使用 |
| s5/policy-empty | POLICY 步骤没有绑定 | 写 preset=… 或具体 knob |
| s5/anon-seq、op-layer、binding-* | 组合引用非法 | 只引用库中已有的单元和 knob；缺少单元时提交回边请求 |
| s5/row-unmapped、l4-role-missing、pair-* | 映射不完整 | 补齐 |
| s5/claim-*、unreachable-pre、nesting | 契约冲突或状态不可达 | 修正契约或调整组合 |
| W s5/l2-single-use、unused-seq、preset-unused | 复用不足 | 书面说明；**不要为提高复用率造场景** |

## 阶段 6

| 代码 | 含义 |
|---|---|
| s6/cov-unmapped | vPlan 中有 coverage 链接的行没有映射到激励 |
| W s6/cov-declared-na | vPlan 声明 Coverage_Method=N/A，却仍链接了覆盖；不强制映射，悬空链接移交上游 |
