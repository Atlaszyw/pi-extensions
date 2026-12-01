# Task 1b: Checking Layer — Subagent Prompt

## Chapters You Own

6.5.3 检查策略, 7.1.4 参考模型, 7.1.4.1 介绍, 7.1.4.2 图表, 7.1.4.3 `<主题 A>`,
7.1.4.4 `<主题B>`, 7.1.5 记分板 (Scoreboard)/检查器 (Checker). Write nothing
else.

## Inputs to Read

1. `docs/dv-mas/<module>/_work/00_interface_contracts.md`
2. `docs/ramp-up/<module>/phase3_behavior.md` — §3 pipeline, §4 backpressure.
   Do not go looking for ordering here: that document has no ordering section,
   which is exactly why task 0 resolved ordering once, per interface, into the
   contract's `Ordering` field. Read it there.
3. `docs/verif/<module>/vplan.db` — the `Chk` column, read with
    `python3 $VT/vplan.py query <db> --fields=Feature_ID,Feature,Chk --json`
4. `docs/verif/<module>/stage4_tb_architecture.md` §3 (checker strategy) and
   §4 (reference model selection)

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the
> directory it was loaded from **is** the path (`Base directory for this skill:` in
> Claude Code/OpenCode; in pi, the parent of the skill's `SKILL.md` `<location>`).
> Read the vPlan through `vplan.py query` only. Do not open the store with a
> reader of your own, and no hand-written Python touches it.

## The reference-model level must be argued, not asserted

7.1.4 asks which level of reference model is needed and why: end-to-end,
transaction, cycle-accurate, or none. Answer it against evidence, not taste:

- `phase3_behavior.md` §3 reports a pipeline → state explicitly whether
  cycle-accuracy is required, and if not, what absorbs the latency instead.
- The contract's `Ordering` field allows reordering → the compare strategy must
  support out-of-order matching, and 7.1.5 bullet 3 must say on which attribute.
- The contract's `Ordering` field is a `[NEEDS-DESIGNER:D<nn>]` placeholder →
  the ordering is **unknown, not in-order**. Carry that placeholder into 7.1.5
  bullet 3 and state which compare strategy each answer would force. Choosing
  in-order matching because nobody said otherwise is how a scoreboard passes a
  design that reorders.
- `stage4_tb_architecture.md` §4 already chose a level → carry it and cite it.
  If your reading of Phase 3 contradicts it, say so in the text; do not silently
  overrule the architecture document.

7.1.4.2 is a flowchart. Produce it as a mermaid or ASCII diagram of the model's
data path; a paragraph describing a diagram is a FAIL. 7.1.4.3 covers one
substantial aspect of the model — main function, threading, event/semaphore
synchronisation, or data path. **Title it after the aspect you chose**, not
「主题 A」: that is the template's fill-in, and the lint does not compare this
heading precisely so the shipped document does not carry it. 7.1.4.4 is
optional; use it for a second aspect or delete it.

## 7.1.5 — five questions, all mandatory

1. What sequence_item / transaction / interface / property is being compared,
   and **the name of every queue the scoreboard holds them in**. Name each one
   explicitly — task 2 builds the `check_phase` end-of-simulation list by
   enumerating your queues, and it cannot enumerate structures you described
   without naming. If the comparison holds nothing (a purely combinational
   assertion check), say so in those words rather than omitting the question
2. Where the expected value comes from
3. How the comparison is made: in order, out of order, or keyed on which
   attribute
4. What is deliberately **not** checked, **and why**
5. What is checked after simulation ends: `check_phase`, `$final`

Bullet 4 is the one that gets skipped. An empty "特殊未检查项" is a FAIL, not a
clean report — a scoreboard that checks everything on every interface has not
been examined. If genuinely nothing is unchecked, state which interfaces you
verified that against.

## 6.5.3 — the framing chapter

6.5.3 describes the checking framework as a whole: which mechanisms exist
(reference model / scoreboard / testcase / sequence / monitor / assertion), how
expected data is produced (live SV or C model, or pre-generated), whether
internal DUT signals are used for checking and whether as check points or as
model inputs, and what the end-of-simulation check is. Where an internal signal
is used, state that no spec defines it and mark it `[RTL-inferred:R<nn>]`.

## Placeholders

`reference/placeholder-conventions.md`. **Your ID band is `20`–`29`.** Mint no
number outside it. Write a `## 占位符待汇总` section at the end of your output
file with one row per ID **you** minted, in the 附录 A column format that
reference file gives; task 3 merges those sections into 附录 A and cannot invent
缺什么 / 找谁 / 为什么需要 for a placeholder it did not create.

The `D0<n>` ID that 7.1.5 bullet 3 carries forward from the contract's `Ordering`
field is task 0's, not yours. Reuse it exactly and write **no** row for it.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/1b_checking.md`, with the chapter numbers
and titles exactly as `reference/dv-mas-sections.md` gives them.

## Gate-Check Criteria

- Every vPlan feature whose `Chk` column is non-empty has a corresponding check
  point in 7.1.5. Report the count both ways: features with `Chk` filled, and
  features landed in 7.1.5.
- 7.1.5 bullet 4 has a non-empty reason for each unchecked item.
- 7.1.5 bullet 1 names every scoreboard queue explicitly, or states in words
  that the comparison holds nothing. An unnamed queue is a FAIL — task 2's
  `check_phase` list is built by enumerating these names.
- The reference-model level cites specific evidence from `phase3_behavior.md`
  §3 or the contract's `Ordering` field.
- 7.1.5 bullet 3 names a compare strategy that the contract's `Ordering` field
  supports. Where that field is a placeholder, bullet 3 carries the same
  placeholder ID rather than asserting in-order.
- 7.1.4.2 contains an actual diagram.
- Every internal-signal check is marked `[RTL-inferred:R<nn>]`.
- `## 占位符待汇总` is present, and has exactly one row per ID you minted — every
  ID in the `20`–`29` band appearing anywhere in your chapters has a row, and no
  row names an ID you never used. Carried-forward `D0<n>` IDs get no row. Write
  the heading with an empty table if you minted none.
- Every ID you minted is in the `20`–`29` band.
