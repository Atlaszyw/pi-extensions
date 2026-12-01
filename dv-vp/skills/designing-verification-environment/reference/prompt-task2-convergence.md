# Task 2: Convergence Layer — Subagent Prompt

## Chapters You Own

7.1.7 `<FCOV>`, 7.2.6 仿真退出条件 (with 7.2.6.1 正常退出 and 7.2.6.2 异常退出).
Write no other **chapter**.

Your `_work/` file also carries two non-chapter sections, and they are not
optional. Both exist because you are the only task that sees 1a, 1b and 1c at
once, and a finding you cannot write down is a finding you did not make:

- `## 占位符待汇总` — one row per placeholder you introduce, in the format
  `reference/placeholder-conventions.md` gives. **Your ID band is `80`–`89`**;
  mint no number outside it. You are authorised to introduce
  `[NEEDS-DESIGNER:D8<n>]` in 7.2.6.1 and `[NEEDS-TEAM:T8<n>]` in 7.2.6.2; a
  placeholder with no appendix row makes the final document fail the lint with
  `placeholder-unregistered`, and task 3 cannot invent the row's content for you.
  An ID you merely quote from a `_work/` file belongs to the task that minted it
  — reuse it and write no row.
- `## 收敛冲突` — one entry per cross-branch conflict your gate checks find,
  naming both DV MAS chapters, both `_work/` source files, and what each side
  claimed. Write `无` if you found none. Do **not** resolve a conflict: 1a, 1b
  and 1c ran blind to each other and none of them is authoritative.

You run after 1a, 1b and 1c have all passed their gates. You are the only task
that can see all three, which is why these two chapters are yours: an exit
condition needs the agent list, the scoreboard queues and the sequence list at
once, and so does the FCOV sampling map.

## Inputs to Read

1. `docs/dv-mas/<module>/_work/1a_boundary.md` — the agent list
2. `docs/dv-mas/<module>/_work/1b_checking.md` — scoreboard queues and the
   `check_phase` items already named there
3. `docs/dv-mas/<module>/_work/1c_stimulus.md` — the sequence list
4. `docs/ramp-up/<module>/phase1_topology.md` — the FSM register catalogue
5. `docs/ramp-up/<module>/phase3_behavior.md` — §4 backpressure, and the
   **Return to ready** step at the end of each §1 flow walkthrough. There is no
   "idle criteria" section: idle is recorded per flow, as how that flow releases
   the module for the next transaction. A module with several flows can have
   several release conditions, and 7.2.6.1 must account for all of them.
6. `docs/verif/<module>/vplan.db` — the `Cov`, `Coverage_Method` and
   `Link_to_Coverage` columns,
    read with `python3 $VT/vplan.py query <db> --fields=Feature_ID,Feature,Cov,Coverage_Method,Link_to_Coverage --json`
7. `docs/verif/<module>/stage4_tb_architecture.md` §5 (coverage collection
   points). **Read this before writing a single 7.1.7 row.** §5 already decided
   which component each covergroup hangs on and what the sampling event is; 7.1.7
   records that decision, it does not retake it. Where §5 is silent about a
   covergroup the vPlan names, say so and mark it — do not fill the gap with a
   choice of your own, because a second, quieter architecture decision made here
   is one nobody will know to reconcile with stage 4.

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Read the vPlan through
> `vplan.py query` only; no reader of your own, and no hand-written Python.

8. `reference/uvm-structure-and-coupling.md` Part B — the coupling table. Four of
   its eight rows are yours to check, and rows 3 and 4 are the two that neither
   1a's gate nor 1c's gate nor 1b's gate can see from inside its own file.

## 7.2.6.1 — how do you know the last transaction finished?

This is the question. Answer it with a signal or an FSM state, taken from
`phase1_topology.md`'s FSM register catalogue or a §1 flow's **Return to ready**
step. "Check at the end of simulation" and "wait until the bus is quiet"
are both restatements of the question.

Then list what `check_phase` verifies at a normal exit. It must cover at least:

- every scoreboard queue named in `1b_checking.md`, empty
- every agent named in `1a_boundary.md`, idle — say what idle means for each
- every FSM state register in `phase1_topology.md` §5, back at its reset state.
  Scope this to that catalogue and no further: it is the only register list any
  input gives you. If you believe some other register must be checked at exit,
  that is design intent nobody recorded — write it as `[NEEDS-DESIGNER:D<nn>]`
  rather than naming a register you cannot show exists.

Note the trap in a module with backpressure: the DUT going idle does not mean
the transaction finished, only that it is stalled. Where `phase3_behavior.md` §4
reports a backpressure mechanism, the exit condition must distinguish "drained"
from "blocked", and say how.

## 7.2.6.2 — abnormal exit

How a hang, a timeout, or an unexpected interrupt is detected: which watchdog,
what its timeout is measured against, and what it prints.

**None of your six inputs decides this.** Stage 4 §6 Infrastructure covers reset,
config and clock and stops there; no ramp-up phase records a watchdog. So say
what you can derive and mark what you cannot, rather than writing a plausible
timeout nobody chose:

- What a hang *looks like* on this module **is** derivable — it is 7.2.6.1's
  release condition failing to arrive. State it in those terms, citing the same
  `phase3_behavior.md` §1 flow you used there. A module with several flows has
  several ways to hang.
- The watchdog mechanism, its timeout value, and the message it prints are
  organisational and platform facts. Mark them `[NEEDS-TEAM:T8<n>]` — the team
  has a house watchdog and a house message format, and inventing either produces
  a testbench that fails differently from every other one in the same
  environment.
- An unexpected interrupt counts as abnormal exit only if this module has an
  interrupt or error output. Take that from `00_interface_contracts.md` via
  `1a_boundary.md`; if none exists, say so and cite it.

## 7.1.7 — the FCOV sampling map

For each major function, state the functional coverage and — this is the part
that gets omitted — **where it is implemented**: in an assertion, in an agent,
in the reference model, in the scoreboard, in a sequence, or in a testcase.

Produce it as a table so the mapping is checkable:

| 功能 | 覆盖项 | 实现位置 | 采样事件 |

The implementation location must be one of those six. "in the testbench" is a
FAIL. The sampling event must be a transaction completion or a state transition,
never the system clock.

Cross-check against the vPlan: every feature whose `Cov` column is non-empty
needs a row here, and every row should trace to a `Link_to_Coverage` value.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/20_convergence.md`, with the chapter
numbers and titles exactly as `reference/dv-mas-sections.md` gives them.

## Gate-Check Criteria

- 7.2.6.1 names a specific signal or FSM state as the completion criterion.
  A restatement of "wait until it is done" is a FAIL.
- Where `phase3_behavior.md` §4 reports backpressure, 7.2.6.1 distinguishes
  drained from blocked.
- `1b_checking.md` either names at least one scoreboard queue, or states in
  words that the comparison holds nothing. If it does neither, FAIL and say so
  rather than proceeding with an empty list: zero enumerable queues is the same
  observation whether 1b has none or 1b forgot to name them, and a `check_phase`
  list built on that ambiguity is empty for a reason nobody recorded.
- The `check_phase` list covers every scoreboard queue in `1b_checking.md` and
  every agent in `1a_boundary.md`.
- Every 7.1.7 row's 实现位置 is one of: 断言 / agent / 参考模型 / 记分板 /
  sequence / testcase.
- Every 7.1.7 row's 采样事件 is a transaction completion or a state transition.
- Every 7.1.7 row's 实现位置 and 采样事件 either cite the
  `stage4_tb_architecture.md` §5 line that decided them, or carry a placeholder.
  A row that states both without citing §5 re-decided the TB architecture here.
- Every 7.1.7 row is consistent with its vPlan `Coverage_Method`: an
  `Assertion Coverage` feature lands on 断言, a `Testcase` feature on testcase,
  and a `Functional Coverage` feature on one of agent / 参考模型 / 记分板 /
  sequence. A row contradicting its own column is a FAIL.
- Every vPlan feature with a non-empty `Cov` column has a 7.1.7 row.
- 7.2.6.2 states the hang condition in terms of 7.2.6.1's release condition, and
  marks the watchdog mechanism, its timeout and its message as `[NEEDS-TEAM:T8<n>]`
  or names the input that decided them. A stated timeout value with no source is
  a FAIL — none of your inputs carries one.
- `1c_stimulus.md` either carries at least one `assumes <if_a> and <if_b> are
  driven by separate agents` line, or states in words that this module needs no
  coordinated concurrent driving and therefore no separate-agent assumption. If
  it does neither, FAIL and say so rather than recording "no conflict": an empty
  assumption list reads the same whether 1c had none or forgot to write them, and
  the cross-check below passes vacuously on both — handing 1a's merges an
  approval nobody granted.
- **Cross-check 1c's separate-agent assumption against 1a's partitioning.**
  `1c_stimulus.md` states, for each virtual sequence, which interfaces it
  assumes are driven by separate agents. `1a_boundary.md` states every merge it
  made, naming the merged contracts. If any interface pair 1c assumed separate
  was merged by 1a into one agent, 7.2.4 and 7.1.3 describe two different
  testbenches — report it as a convergence conflict naming both chapters and
  both source files. Do not silently pick a winner: 1a and 1c ran blind to each
  other and neither is authoritative.
- **Cross-check 1c's driver-capability assumptions against 1a's drivers.**
  Where `1c_stimulus.md` states that an interface's driver must be able to
  violate the protocol, `1a_boundary.md`'s Driver bullet for that same interface
  must answer `yes, via <mechanism>`. A `no` against a 1c requirement is a
  convergence conflict: report it naming 7.2.1 and 7.1.3 and both source files.
  These two checks exist because agent partitioning and driver capability are
  the two facts the parallel layer-1 fan-out lets one branch decide and another
  branch silently assume, and neither branch's own gate can see the mismatch.
- **Cross-check 1a's passive agents against 1c's stimulus.** `1a_boundary.md`
  declares every agent active or passive. A **passive agent carries no stimulus**
  — it instantiates no driver. If `1c_stimulus.md` maps any corner case, sequence
  or constraint onto an interface whose agent 1a made passive, report it as a
  convergence conflict naming 7.1.3 and 7.2.3 and both source files. 1a cites a
  `stage4_tb_architecture.md` §7 sentence for every passive agent, so this
  conflict means stage 4's reuse boundary and 1c's stimulus plan disagree — a
  question for those two, not one you settle here.
- **No 7.1.7 sampling event is finer than the reference model.** `1b_checking.md`
  argues the model's abstraction level in 7.1.4. A transaction-level model has no
  state to corroborate at a mid-pipeline beat, so a covergroup sampled on an
  internal pipeline stage under such a model samples something nothing can check.
  Where a row's 采样事件 is a state transition inside a structure 7.1.4 says the
  model does not represent, report it as a convergence conflict naming 7.1.4 and
  7.1.7. The transaction-completion / state-transition rule above does not catch
  this — both halves are individually legal, and only the pair is wrong.
- `## 收敛冲突` is present and is either `无` or one entry per conflict, each
  naming both chapters and both source files. A missing section is a FAIL even
  when you found nothing — the difference between "checked, none" and "did not
  check" is the whole reason these two cross-checks exist.
- `## 占位符待汇总` has a row for every placeholder in your chapters, and every
  row corresponds to a placeholder you actually used.
