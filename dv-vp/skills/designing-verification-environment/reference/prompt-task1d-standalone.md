# Task 1d: Standalone Chapters — Subagent Prompt

## Chapters You Own

6.1 设计概述, 6.2 功能列表, 6.3 假设, 6.4 可扩展性, 6.5.4 `<Formal>`,
6.5.5 性能测试, 6.5.6 功耗测试, 6.5.7 寄存器访问测试, 6.5.8 `<特殊验证方法>`,
6.5.9 `<其他验证方法/平台>`, 8 `<Formal>`, 8.1 `<模块A>`, 8.2 `<模块 B>`,
9 顶层验证建议, 9.1 `<功能 A>`. Write nothing else.

You depend on no other layer-1 task. Start immediately.

## Inputs to Read

1. `docs/verif/<module>/vplan.db` — read with
    `python3 $VT/vplan.py query <db> --json` and
    `python3 $VT/vplan.py stats <db>`
2. `docs/ramp-up/<module>/phase1_topology.md` — parameter inventory, clock and
   reset domains, block hierarchy, and the **FSM state** register catalogue.
   Note what that catalogue is: internal FSM state registers, with encoding and
   width. It is **not** a software-visible CSR map, and Phase 1 records no
   power-gating information at all.
3. `docs/ramp-up/<module>/phase2_patterns.md` — the parameter degeneracy
   findings, for 6.4, and any low-power pattern it classified, for 6.5.6.
4. `docs/ramp-up/<module>/phase4_audit.md` — the Synthesis section, subsections
   Preliminary Feature List and Known Unknowns, **and** Pass 2 (uncovered
   blocks), Pass 4 (missed patterns) and Pass 5 (surprise discoveries), which
   are where RTL-level negative evidence lives. That document is structured
   `Pass 1`..`Pass 5` then `Synthesis`, so the first two are inside Synthesis,
   not top-level sections — find them by name, not by number.
5. `docs/ramp-up/<module>/phase3_behavior.md` — §1 flow latency/throughput and
   §3 pipeline analysis. You need these for 性能测试; without them that chapter
   has no measured numbers to cite.
6. `docs/verif/<module>/stage4_tb_architecture.md` §7 (reuse boundary)

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Read the vPlan through
> `vplan.py query` / `stats` only; no reader of your own, and no hand-written Python.
> Paste the `stats` output verbatim at the top of your `_work` file so the gate
> can diff its digest.

## 6.1 — what the design is, before any verification opinion

The reader of this chapter has not seen the RTL. Give them, in a few paragraphs:
what the module does; where it sits in the block hierarchy
(`phase1_topology.md`); its clock and reset domains, naming any crossing
`phase1_topology.md` §3 records; its parameters and which of them change the
structure rather than a width (`phase2_patterns.md` parameter degeneracy); and
its principal data flows (`phase3_behavior.md` §1, one sentence each).

Two things this chapter is not. It is not a verification plan — no strategy, no
testbench, no coverage; those are 6.5 and chapter 7, and stating them here means
saying them twice and letting the two copies drift. And it is not a place to
resolve uncertainty: where the ramp-up documents disagree or a Phase 4 pass
flagged something unknown, say so and mark it, rather than picking the reading
that makes a cleaner overview.

## 6.2 — regroup, do not transcribe

The template is explicit: do not copy a feature list out of the design spec;
understand the features and **regroup them from a verification point of view**.
The vPlan is grouped by `Feature` / `Sub_Feature`, which is an extraction axis.
6.2 needs a verification axis — data path, dedicated function, arbitration,
cross-function, performance, power, testability are the categories the template
names.

So the entry count in 6.2 will not equal the vPlan row count, and it should not.
What must hold is coverage: every vPlan row belongs to exactly one 6.2 group,
and no group is empty. State the mapping explicitly as a table
`| 6.2 group | vPlan Feature_IDs |` so the gate can check both directions.

## 6.3 — assumptions with no spec behind them

6.3 lists input scenarios the design does not support and for which verification
promises nothing. The template says these come from architecture / design /
interface / programming specs. In a legacy run there are none.

The two legitimate sources are both in `phase4_audit.md`, and you may not go
looking for either in the RTL yourself:

1. **RTL-level negative evidence already recorded by Phase 4** — a `case` with
   no `default`, an unguarded pointer wrap, a state the FSM cannot leave. This
   lives in Pass 2 (uncovered blocks), Pass 4 (missed patterns) and Pass 5
   (surprise discoveries), which is why your input list grants them. Cite the
   pass you took each entry from.
2. **Synthesis / Known Unknowns** — questions Phase 4 recorded as unanswerable
   by static analysis.

An assumption you cannot trace to one of those two is not an assumption, it is
a guess about design intent — mark it `[NEEDS-DESIGNER:D<nn>]`.

Mark every entry. `[RTL-inferred:R<nn>]` when a Phase 4 pass reports the RTL
showing it — never from your own reading, which you are not doing;
`[NEEDS-DESIGNER:D<nn>]` when Phase 4 flagged it as unknown. An unmarked
assumption in 6.3 is a claim of spec authority this document does not have.

## 6.4 — the variant table

Cross `phase1_topology.md`'s parameter inventory with `phase2_patterns.md`'s
degeneracy findings. A parameter whose degenerate value changes the RTL's
structure (a FIFO depth of 1 that removes the full/empty distinction, a port
count of 1 that removes arbitration entirely) is a variant that needs its own
column. A parameter that only scales a width is a row, not a variant.

Produce the table `| 参数 | <Variant0> | <Variant1> | 注释 |` with real parameter
names from Phase 1 and the actual project variants where known; where the set of
shipped variants is an organisational fact, mark it `[NEEDS-TEAM:T<nn>]`.

## 6.5.4 and chapter 8 — formal

Both come from the vPlan's `Method` column. Query it:

```
python3 $VT/vplan.py query <db> --fields=Feature_ID,Feature,Method,FV_Type --json
```

6.5.4 states the approach (FPV / DPV, where the model comes from) for the
features assigned `formal`. Chapter 8 lists the submodules with a link to each
one's FPV/DPV MAS. If no feature is assigned `formal`, both sections are `NA`
with that reason stated — do not delete them silently, and do not invent formal
targets the plan does not have.

## 6.5.5, 6.5.6, 6.5.7 — required, so answer them

These three have no `<>`, so they must be present, filled or `NA`.

- **性能测试**: is there a performance model, or is it cycle counting? Which
  scenarios — stress, no-bubble transfer, throughput, cycle consumption? Take
  the throughput and latency figures from `phase3_behavior.md` where it measured
  them.
- **功耗测试**: how power scenarios are built, and whether they are separate
  tests or a configuration of the general tests. An input being *silent* about
  clock or power gating never justifies `NA` — silence is a placeholder.
  `phase1_topology.md` records clock and reset domains and has no power-gating
  field at all, so "Phase 1 shows no power gating" is not a finding, it is the
  absence of a field. The two honest answers are "no low-power pattern was
  classified in `phase2_patterns.md`" — `phase2` classifies every pattern it
  finds, so classifying none is a positive statement about the inventory — or
  `[NEEDS-DESIGNER:D<nn>]`.
- **寄存器访问测试**: UVM RAL or AREG; how the basic access test is organised;
  how registers with special access modes (indirect, broadcast) are tested.
  **No input you have carries a software-visible register map.**
  `phase1_topology.md`'s register catalogue is internal FSM state registers, not
  CSRs, so do not read a CSR list out of it. Your only evidence is whether a
  vPlan feature describes register access. If none does, that is
  `[NEEDS-DESIGNER:D<nn>]` — "the inputs do not say whether this module has a
  register interface" — **not** `NA`. Reserve `NA` for the case where an input
  positively establishes there are no registers.
  Do **not** describe the register bus agent or its adapter. That is an agent
  structure decision, it belongs to 7.1.3, and task 1a is deciding it right now
  without seeing you. Write the test strategy and cross-reference 7.1.3 for the
  agent; naming a driver, adapter or sequencer here is the same overstep this
  prompt forbids everywhere else.

## Chapter 9 — top-level recommendations

From `stage4_tb_architecture.md` §7 (reuse boundary) plus every vPlan feature
verified above this module — `Level` of `defer`, `soc` **or** `subsystem`. All
three mean the same thing here: not covered by this testbench. Keying on `defer`
alone leaves an `soc` feature with no entry anywhere, which is exactly the
feature that quietly became nobody's job. Each such row also carries
`Missing_Coverage` naming where it is verified instead; use it, and say so when
it is empty. For each, name the check point the upper level must cover.

## Placeholders

`reference/placeholder-conventions.md`. **Your ID band is `40`–`79`** — the
widest of any task, because 6.3 marks every assumption it records. Mint no
number outside it. Write a `## 占位符待汇总` section at the end of your output
file with one row per ID you minted, in the 附录 A column format that reference
file gives. You own more marked chapters than anyone — 6.3, 6.4, 6.5.6, 6.5.7 —
and task 3 merges those sections into 附录 A without being able to invent
缺什么 / 找谁 / 为什么需要 for a placeholder it did not create.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/1d_standalone.md`, with the chapter
numbers and titles exactly as `reference/dv-mas-sections.md` gives them, and
the verbatim `vplan.py stats` block at the top.

## Gate-Check Criteria

- The `vplan.py stats` block is present verbatim, digest line included.
- Every vPlan row appears in exactly one 6.2 group in the mapping table, and no
  6.2 group is empty. **Do not check that the counts are equal — they must not
  be.** Requiring equality forces the writer to pad the list back to one entry
  per row, which destroys the regrouping the chapter exists for.
- Every 6.3 entry carries `[RTL-inferred:R<nn>]` or `[NEEDS-DESIGNER:D<nn>]`.
- 6.4's parameter names all exist in `phase1_topology.md`.
- The submodules listed in chapter 8 match the vPlan rows with `Method=formal`;
  if there are none, both 6.5.4 and chapter 8 read `NA` with the reason stated.
- Every vPlan row whose `Level` is `defer`, `soc` or `subsystem` has a chapter-9
  entry. Checking `defer` alone is a FAIL of this criterion, not a pass.
- 6.5.5, 6.5.6 and 6.5.7 are each filled, or `NA` with a stated reason, or a
  `[NEEDS-DESIGNER:D<nn>]` placeholder. All three outcomes are legal; a
  placeholder is an answer, not an omission.
- Every `NA` in 6.5.6 and 6.5.7 names the input that positively established the
  absence. An `NA` justified by an input being silent is a FAIL — that case is a
  placeholder.
- 6.5.7 names no driver, adapter, agent or sequencer. Agent structure is 7.1.3,
  which task 1a owns.
- Every 6.3 entry citing RTL-level negative evidence names the `phase4_audit.md`
  pass it came from (Pass 2, Pass 4 or Pass 5). An entry citing RTL behaviour
  with no pass named was inferred by you and is a FAIL.
- 6.1 names the module's position in the block hierarchy, its clock and reset
  domains, and at least one data flow, each citing the ramp-up document it came
  from. 6.1 names no testbench component, no coverage and no test — those belong
  to 6.5 and chapter 7, and repeating them here creates a second copy that drifts.
- `## 占位符待汇总` is present, and has exactly one row per ID you minted — every
  ID in the `40`–`79` band appearing anywhere in your chapters has a row, and no
  row names an ID you never used. Write the heading with an empty table if you
  minted none.
- Every ID you minted is in the `40`–`79` band.
