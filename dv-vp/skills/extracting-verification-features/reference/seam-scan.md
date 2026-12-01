# 接缝扫描（Seam Scan）

> merge 之后、Stage 1 报告之前执行的独立步骤。fan-out 按 archetype 分片后，每个
> worker 只看到自己的组；组与组之间的交互（握手跨组、状态机联动、数据通路跨模块、
> 竞争条件）没有任何 agent 的视野包含两个组——接缝扫描补上这个盲区。

## 执行者

独立派发的接缝扫描 agent（fresh，不持有任何单组偏见），与 merge 独立派发同理。
输入：合并后的完整 vPlan + feature_groups.md + RTL。

## 流程

1. 从 `feature_groups.md` 枚举所有组对 (G_i, G_j)，N 组 = C(N,2) 对。
2. 对每组对列出「两组的共享面」——决策表风格，逐个问「这个共享面会不会产生新行为」：
   - **跨组信号 / 共享状态**：信号 fan-out、跨组 wire、共享的计数器/标志
   - **握手 / 协议跨组**：A 的请求语义被 B 消费，back-to-back / 非法序列
   - **状态联动**：A 的状态转换触发 B 的行为，A 的复位影响 B 的运行态
   - **数据通路跨模块**：A 输出 → B 输入，中间有变换（位宽、协议转换、时序）
   - **竞争 / 死锁 / 背压**：上游永不 ready、下游永久 backpressure、同时事件
3. 判定每对：`HAS_INTERACTION` 或 `NO_INTERACTION`。
4. HAS 且无 feature 覆盖 → **提取缺陷**，必须新增 feature（走 `vplan.py
   add-feature`，遵守三条 Tooth 纪律，自由文本列用中文）。
   HAS 且已有覆盖 → 在报告中交叉标记。
5. 输出 `seam_scan_report.md`。

## seam_scan_report.md 格式（每对一行，NO 必须给理由）

| Group A | Group B | Verdict | Interaction description | Feature_ID |
|---|---|---|---|---|
| RESET | ARB | HAS | reset 期间的仲裁行为 | ARB.SEAM_RESET.01 |
| ARB | DATA | NO | 两域独立，无共享信号/状态 | — |

规则：
- 每对一行，`Verdict` 必须填 `HAS` 或 `NO`。
- **NO 必须给理由**（如"两域独立，无共享状态/信号"）——空着无法区分"审过说没有"
  和"没看"。
- `validate --seams=<seam_scan_report.md>` 机械校验所有 C(N,2) 组对都有 verdict 行。
