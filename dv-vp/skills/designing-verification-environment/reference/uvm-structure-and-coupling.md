# UVM Structure and Cross-Task Coupling

## What this file is not

It is not a UVM tutorial. What a driver, a monitor, a sequencer, a scoreboard,
`check_phase` or the RAL *is* — you already know, and restating it here would
create a second copy of common knowledge that drifts from the first.

This file carries the two things that knowledge cannot supply:

- **Part A** — which UVM entity each term of this Chinese template names. The
  template's vocabulary is not UVM's, and two of its chapters split a boundary
  UVM usually blurs.
- **Part B** — which decision locks which other decision. That is a property of
  **this parallel DAG**, not of UVM. Layer 1 runs four branches blind to each
  other; knowing how to build each component tells you nothing about the
  component another branch can no longer build once you are done.

## Part A — template term → UVM entity

| Template term (chapter) | UVM entity | The disambiguation that matters |
|---|---|---|
| 通用组件 (7.1.2) | Externally sourced VIP | Bought or company-wide, **not** a component this project writes. A shared component written here lives in the env, 7.1.6. That is why every one of 发布版本 / 文件夹路径 / 通用组件来源 is an organisational fact and never derivable. |
| 接口 Agent (7.1.3) | `uvm_agent` | One per interface contract, unless 1a states a merge and names the contracts merged. |
| 参考模型 (7.1.4) | The expected-value producer | It **computes**. It does not compare. |
| 记分板/检查器 (7.1.5) | The comparator | It **compares**. Its inputs are the reference model's output and the monitor's observation. |
| 激励随机策略 (6.5.2) | Constraint and randomisation policy | The policy and its level (transaction / sequence / virtual sequence / test) — not an inventory of sequences, which is 7.2.3. |
| 配置 (7.2.1) | The testbench config object(s) in `uvm_config_db` | Including knobs whose *capability* a driver must implement — see coupling 1. |
| Virtual Sequencer (7.2.2) | `uvm_sequencer` holding handles to other sequencers | Its existence is a decision, and 7.1.6 has to agree with it. |
| Sequence (7.2.3) | `uvm_sequence` on one sequencer | |
| Virtual Sequence (7.2.4) | Sequence running on the virtual sequencer | Coordinates **separate** sequencers. Merged agents have no separate sequencers to coordinate. |
| 测试用例层级结构 (7.2.5) | Base test and its derivation tree | |
| Env (7.1.6) | `uvm_env` | Whatever holds the agents, scoreboard and reference model, plus anything that is none of those three. |
| FCOV (7.1.7) | Covergroups and their host component | 实现位置 is the host; 采样事件 is what triggers `sample()`. |

**The boundary the template splits and UVM usually blurs is 7.1.4 / 7.1.5.**
They are separate chapters because they are separately decidable: a
transaction-level reference model paired with an out-of-order scoreboard is a
legal, common combination. Writing them as one chapter binds the model's
abstraction level to the compare strategy, and then neither can be argued on its
own evidence.

## Part B — which decision locks which

Layer 1's four branches decide in parallel and cannot read each other. Each
branch's own gate sees only its own file, so a conflict here is invisible to
both sides and surfaces only where two files meet.

The 检查点 column names the task whose gate catches it, and 锚点 is the phrase
that gate is written around. A row with no gate is a coupling nobody checks.

| # | Decision | Decided in | What it locks | Surfaces in | 检查点 | 锚点 |
|---|---|---|---|---|---|---|
| 1 | Whether a driver can be told to violate the protocol | 1a, 7.1.3 | Every protocol-violation stimulus | 1c, 7.2.1 | task2 | driver-capability assumptions |
| 2 | Merging two interfaces into one agent | 1a, 7.1.3 | A virtual sequence can no longer span them | 1c, 7.2.4 | task2 | separate-agent assumption |
| 3 | Declaring an agent passive | 1a, 7.1.3 | That interface can carry no stimulus at all | 1c, 7.2.3 | task2 | passive agent carries no stimulus |
| 4 | The reference model's abstraction level | 1b, 7.1.4 | The finest event the model can be sampled against | task2, 7.1.7 | task2 | finer than the reference model |
| 5 | The scoreboard's compare strategy | 1b, 7.1.5 | Nothing downstream — but an unknown `Ordering` forbids in-order | 1b itself | task1b | compare strategy that the contract |
| 6 | Whether a virtual sequencer exists | 1c, 7.2.2 | Whether the env holds one | task3, 7.1.6 | task3 | virtual sequencer agrees with 7.2.2 |
| 7 | Using the RAL / AREG | 1d, 6.5.7 | A register-bus agent must exist | 1a, 7.1.3 | task3 | register access strategy needs an agent |
| 8 | Which component hosts each covergroup | stage4 §5 | The sampling event and what is visible at it | task2, 7.1.7 | task2 | §5 line that decided them |

Rows 1, 2, 5 and 8 were already gated before this file existed; 3, 4, 6 and 7
were found by reading the prompts against each other and are gated now.

**Why 7 is checked in task 3 and not task 2.** Task 2 reads 1a, 1b and 1c —
not 1d, which routes past the convergence layer straight to assembly. Task 3 is
the only task that sees 1d's 6.5.7 and 1a's 7.1.3 at once, so it is the only
place this pair can be compared.

## The three regularities behind the table

**Capability must be requested.** A configuration knob one branch writes needs a
capability another branch builds. Rows 1 and 7. The failure is silent in both
directions: the knob is wired to nothing, and the builder never knew to build it.

**Existence must agree in both directions.** One branch saying "there is none"
and another saying "there is one" are each legal in isolation. Rows 2, 3 and 6.
Neither branch is authoritative — they ran blind — so the finder reports the
conflict and does not adjudicate it.

**Granularity is monotone downward.** A sampling point, a compare, or a check
cannot be finer than the model it observes. Row 4: a transaction-level reference
model has no visible state at a mid-pipeline beat, so a covergroup sampled there
is sampling something the model cannot corroborate. This one is easy to miss
because both halves are individually reasonable.

## What this file does not authorise

Reading this file does not license a task to write outside its own chapters. If
a coupling tells you another branch got something wrong, that is a conflict to
**report** — into `## 收敛冲突` if you are task 2, into your return value if you
are task 3 — never a chapter to go fix. The branches ran blind on purpose, and
neither side of a conflict is authoritative.
