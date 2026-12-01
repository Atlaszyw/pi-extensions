# Task 1c: Stimulus Layer — Subagent Prompt

## Chapters You Own

6.5.2 激励随机策略, 7.2.1 配置, 7.2.2 `<Virtual Sequencer>`, 7.2.3 Sequence
(with 7.2.3.1, 7.2.3.2), 7.2.4 `<Virtual Sequence>` (with 7.2.4.1),
7.2.5 测试用例层级结构. Write nothing else.

## Inputs to Read

1. `docs/dv-mas/<module>/_work/00_interface_contracts.md`
2. `docs/ramp-up/<module>/phase2_patterns.md` — the per-pattern corner case
   lists and the parameter-degeneracy findings
3. `docs/ramp-up/<module>/phase1_topology.md` — the parameter inventory
4. `docs/verif/<module>/vplan.db` — the `Gen` and `Test_Type` columns, read
   with `python3 $VT/vplan.py query <db> --fields=Feature_ID,Feature,Gen,Test_Type --json`
5. `docs/verif/<module>/stage4_tb_architecture.md` §2 (stimulus strategy) and
   §6 (reset / config / clock infrastructure)

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Read the vPlan through
> `vplan.py query` only; no reader of your own, and no Python.

## Every corner case must land somewhere

Produce a table mapping **every corner case `phase2_patterns.md` records** to
the sequence or the random constraint that produces it. They live in the Feature
Candidates column of that document's per-pattern tables, labelled with one of
eight kinds: boundary, concurrency, starvation, reset-in-flight, parameter
degeneracy, protocol violation, illegal state, timing extreme.

Those eight are labels, **not a checklist to fill**. A kind with no instance in
this module gets no row, and that is not a gap — inventing a "timing extreme"
because the word appears in a taxonomy produces a sequence for a corner case
nobody found in this RTL. The enumerable set is what Phase 2 wrote down.

The categories are not equally reachable. Reset-in-flight and starvation are
usually not producible by widening a constraint — they need a directed sequence
or a dedicated injection hook, and saying "constrained random covers it" for
those two is the standard way this table gets falsified. Protocol violation
needs a driver that can be told to violate the contract, which is a 7.2.1
configuration knob, not a constraint.

## 6.5.2 — the randomisation strategy

Answer all of: whether randomisation is dynamic (SV `randomize`) or static
(pre-generated); which DUT configurations are randomised and how constrained,
and whether that randomisation is static or dynamic; which stimulus attributes
are randomised and at which level (transaction / sequence / virtual sequence /
test); how stress and boundary scenarios are weighted in; how a directed
scenario is created and reproduced during the coverage-closure phase; and
whether any special feature needs a randomisation strategy of its own.

The reproduction question is the one that gets waved through. State the
mechanism concretely — seed capture, a plusarg that pins the scenario, a
dedicated directed test — because "rerun with the same seed" is only true if
nothing in the environment reads the wall clock.

## 7.2.2 and 7.2.4 — optional, and say which

Both are `<>` sections. v0.2 of the template explicitly demoted Virtual Sequence
to optional. "Not needed" is a legitimate answer, and it is an answer you must
give rather than an omission: if any contract's interfaces must be driven
concurrently in a coordinated way, state whether a virtual sequence coordinates
them or what does instead. Deleting the section without addressing concurrency
is a FAIL.

**Name the assumption you are making about agents.** A virtual sequence
coordinates *separate* sequencers. Task 1a decides agent partitioning in
parallel with you, and it is allowed to merge several interfaces into one agent
— in which case their coordination is internal and no virtual sequence spans
them. You cannot see 1a's answer, so do not guess it: write the interfaces you
assume are separately sequenced as an explicit list, phrased as an assumption
(`assumes <if_a> and <if_b> are driven by separate agents`). **Name each
interface exactly as `00_interface_contracts.md` names it, verbatim.** Task 2
compares your list against 1a's merge decisions by matching those names, and 1a
is anchored to the same verbatim contract names; a paraphrase on your side
breaks a comparison that would otherwise catch a real conflict. An unstated assumption here is the one way
7.2.4 and 7.1.3 can end up describing two different testbenches.

**If you have no virtual sequences at all, say so in that same place, in those
words**: this module needs no coordinated concurrent driving, so it carries no
separate-agent assumption. Do not simply leave the list out. Task 2 checks your
assumptions against 1a's merges by enumerating what you wrote, and an empty
enumeration reads identically whether you had nothing to say or forgot to say
it — so silence here buys 1a's merges a free pass they were never given.

## Placeholders

`reference/placeholder-conventions.md`. **Your ID band is `30`–`39`.** Mint no
number outside it. Write a `## 占位符待汇总` section at the end of your output
file with one row per ID you minted, in the 附录 A column format that reference
file gives; write the heading with an empty table if you minted none. IDs you
quote from `00_interface_contracts.md` are task 0's — reuse them exactly and
write no row for them.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/1c_stimulus.md`, with the chapter numbers
and titles exactly as `reference/dv-mas-sections.md` gives them.

## Gate-Check Criteria

- Every corner case in `phase2_patterns.md` appears in the mapping table with a
  named sequence or a named constraint. An unmapped corner case is a FAIL.
- Reset-in-flight and starvation, where present, map to a directed sequence or
  a named injection hook, not to a random constraint.
- Multi-interface concurrency is addressed: either a virtual sequence is
  described in 7.2.4, or 7.2.4 is deleted and 7.2.3 states what coordinates the
  interfaces instead.
- Wherever a virtual sequence is described, the interfaces it spans are listed
  explicitly, named verbatim as `00_interface_contracts.md` names them, and
  marked as an assumption about separate agents. A virtual sequence that names
  no interfaces, names them in paraphrase, or names them without flagging the
  assumption, is a FAIL — task 2 cannot check an assumption that was not
  written down in a form it can match.
- Wherever 7.2.1 calls for a driver capability the standard protocol does not
  need — protocol-violation injection above all — that requirement is stated as
  an explicit assumption naming the interface verbatim, in the same form as the
  separate-agent list. Task 1a builds the drivers without seeing you; a
  configuration knob whose driver capability was never requested is a knob
  wired to nothing.
- Your file carries **either** at least one `assumes <if_a> and <if_b> are driven
  by separate agents` line, **or** the explicit statement that this module needs
  no coordinated concurrent driving and therefore no separate-agent assumption.
  Neither one present is a FAIL — task 2 cannot distinguish an empty list from a
  forgotten one, and both let a merged-agent conflict through unreported.
- `## 占位符待汇总` is present, with one row per ID you minted and no row for an
  ID you never used; every ID you minted is in the `30`–`39` band.
- 6.5.2 answers the directed-scenario reproduction question with a mechanism.
- 7.2.5 shows the testcase hierarchy: which is the base test and what derives
  from it.
