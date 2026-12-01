# Task 3: Assembly Layer — Subagent Prompt

## Chapters You Own

2 简介, 3 参考文献, 4 待解决问题, 5 术语解释, 6 验证方法 (the container
heading), 6.5 验证策略 (container), 6.5.1 整体验证策略, 7 验证架构 (container),
7.1 验证平台 (Testbench) (container), 7.1.1 概述, 7.1.6 `<Env>`,
7.2 测试用例 (Testcase) (container), 7.3 集成指南, and 附录 A 出征清单.

You also assemble every other chapter from the `_work/` files without rewriting
them, and you delete template chapter 1.

## Inputs to Read

1. All of `docs/dv-mas/<module>/_work/`
2. `reference/dv-mas-sections.md` — the canonical chapter numbers and titles
3. `reference/placeholder-conventions.md` — the 附录 A format
4. `reference/uvm-structure-and-coupling.md` — Part A settles what 7.1.6 Env
   holds and what belongs in 7.1.2 instead; Part B rows 6 and 7 are yours,
   because you are the only task that reads `1d_standalone.md` at all.

## Assembly rules

1. **Chapter numbers and titles come from `dv-mas-sections.md`, verbatim.** Do
   not normalise spacing or punctuation. `记分板(Scoreboard)/检查器 (Checker)`
   has inconsistent spacing in the template and keeps it here.
2. **Chapter 1 is `drop`.** It is the template's rules for its own author and is
   marked 「仅限模板，请删除」. Delete it.
3. **Every `req` section is present, filled or `NA`.** `NA` needs a reason.
4. **Every `opt` section is either filled or deleted.** An `opt` heading with an
   empty body is the one state that is wrong in both directions.
5. **Order strictly by chapter number.** The `_work/` files are in DAG order;
   the document is in template order.
6. **Do not rewrite what layer 1 and layer 2 produced.** Copy it. If a chapter
   from `_work/` is wrong, that is a gate failure for that task, not something
   for you to patch — say so in your return value and stop.
   Exactly one edit inside another task's chapter is authorised: inserting a
   convergence-conflict marker sentence into the two chapters a `## 收敛冲突`
   entry names. Nothing else — and in particular **not** rewriting a placeholder
   ID, which the ID bands make unnecessary and which would silently merge two
   distinct questions. That one edit is additive and traceable — a sentence
   saying two sibling tasks disagreed — not you overruling a sibling's content,
   which stays forbidden.

## The chapters that are yours to write

- **2 简介** — the purpose and contents of this document. Two or three
  sentences.
- **3 参考文献** — in a legacy run there is no architecture spec, no design
  microarchitecture spec, no register spec. List what actually exists: the
  ramp-up phase documents, the vPlan, the TB architecture decision document,
  with their paths. Then state plainly that no design specification was
  available and mark that statement `[RTL-inferred:R<nn>]`. A fabricated
  reference list is worse than an honest short one.
- **4 待解决问题** — every `[NEEDS-DESIGNER:D<nn>]` in the document, restated as
  an open question with a pointer to its 附录 A row. This chapter and 附录 A
  overlap by design: 附录 A is organised for the person answering, chapter 4 is
  organised for the project tracking it.
- **5 术语解释** — the abbreviations this document actually uses. `DUT` is
  already in the template. Add the module-specific ones from
  `phase1_topology.md`.
- **6.5.1 整体验证策略** — a summary of everything below it: UVM-based or not
  and what the random and directed strategies are for; how the reference model
  is implemented and in which language; whether formal is used and on what;
  how performance is verified; whether white-box access is needed and for what.
  Every one of those five is answered elsewhere in the document — this section
  states each in one sentence and points at the chapter. It is the only chapter
  where restating other chapters is correct.
- **7.1.1 概述** — the testbench structure and a block diagram. Produce the
  diagram as mermaid or ASCII showing DUT, agents from `1a_boundary.md`,
  reference model and scoreboard from `1b_checking.md`, and the coverage
  collectors from `20_convergence.md`.
- **7.1.6 `<Env>`** — env configuration, whether the env holds a virtual
  sequencer, env-level sequences and virtual sequences, and any mechanism or
  instance inside the env that is not an agent, scoreboard or reference model.
  Take the component inventory from the `_work/` files; the env is what holds
  them.
- **7.3 集成指南** — the switches an integrator needs: print/verbosity control,
  switches for special objects and components, testbench macro definitions, and
  the FCOV enable switch. Naming conventions here are organisational; mark each
  `[NEEDS-TEAM:T9<n>]` where the convention is not derivable.
- **附录 A 出征清单** — one table, format per `reference/placeholder-conventions.md`,
  ordered by 层 and not by chapter number. Every `_work/` file collects its own
  rows under a `## 占位符待汇总` heading; merge all of them. A file whose section
  is missing entirely did not follow its prompt — report that, do not paper over
  it by writing its rows yourself. You cannot know what a placeholder you did not
  create is asking for, and a fabricated 找谁 sends someone to the wrong person.
  **Your own ID band is `90`–`99`**, for the conflict markers below and for 7.3.
  Every task minted inside its own band, so **an ID appearing in two files is
  never a collision — it is always a carry-forward**: one task minted it and
  another quoted the field it marks. Keep one row and leave every occurrence
  alone. Do not renumber. If you do find an ID outside its owner's band, that
  task broke the convention: report it, do not repair it, because the same number
  may mean two different questions and you cannot tell which.
  **Never carry a `_work/`-only heading into `dv_mas.md`.** `## 占位符待汇总`
  and `## 收敛冲突` are intermediates: their content is merged, their headings
  are not. This matters more than it looks — the lint matches the appendix by
  the prefix `^附录[[:space:]]*A`, so any heading merely starting that way is
  swallowed as if it were the real 附录 A table, and a stray non-numeric `##`
  heading is invisible to the section checks entirely. Neither mistake produces
  an error; both produce a wrong document that lints clean.
- **收敛冲突 must survive into the document.** `20_convergence.md` carries a
  `## 收敛冲突` section. If it reads `无`, nothing more is needed. Otherwise, for
  each entry, insert a `[NEEDS-DESIGNER:D9<n>]` marker into **both** chapters it
  names, stating in one sentence what each side claimed, and add the matching
  附录 A row with the conflict as the 缺什么 and both source files as the
  为什么需要. Do not adjudicate: task 2 was forbidden to pick a winner and so
  are you. A conflict that reaches you and does not reach the reader is the one
  failure this whole DAG was arranged to prevent — the layer-1 branches ran
  blind to each other precisely so that layer 2 could catch what they could
  not, and dropping the catch here wastes both.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/dv_mas.md`. This is the deliverable.

## Self-check before returning

Run the lint yourself and fix what it reports:

```
bash <skill dir>/dvmas.sh lint docs/dv-mas/<module>/dv_mas.md
```

Returning a document with lint ERRORs is a FAIL. Report the final output of the
lint verbatim in your return value.

## Gate-Check Criteria

- `bash dvmas.sh lint docs/dv-mas/<module>/dv_mas.md` exits 0.
- Template chapter 1 is absent.
- Chapters appear in ascending chapter-number order. Check this yourself by
  reading the headings top to bottom: `section-order` is a **`WARN`**, not an
  `ERROR`, so a misordered document still exits 0. Reordering is the reason this
  task exists; it is the one rule the lint will not catch for you.
- Every `## 收敛冲突` entry in `20_convergence.md` has produced a marker in both
  named chapters and a 附录 A row. A `无` needs neither.
- Every `opt` section is either filled or deleted; none is present-but-empty
  (the lint reports these as `WARN|section-empty`; resolve every one).
- 附录 A is ordered by 层, and closure holds in **both** directions: every ID in
  附录 A occurs in the body, and every marker in the body has a 附录 A row. The
  lint enforces both (`appendix-orphan` and `placeholder-unregistered`), but
  check them yourself rather than discovering it from a non-zero exit — a
  one-directional reading of this criterion is how an appendix grows rows for
  markers that no longer exist.
- Chapter 4's questions and the `[NEEDS-DESIGNER]` rows in 附录 A are the same
  set.
- No chapter owned by another task was rewritten — the text is the `_work/`
  text, apart from the one additive edit rule 6 authorises: a
  convergence-conflict marker sentence. That is expected and is not a rewrite;
  anything else in another task's chapter is a FAIL, a changed placeholder ID
  included.
- Every `_work/` file has a `## 占位符待汇总` section and every one of them was
  merged. A missing section is that task's gate failure — report it and stop;
  writing its rows yourself invents 缺什么 / 找谁 / 为什么需要 for a question
  you did not ask.
- Every placeholder ID in the finished document is inside its owner's band
  (task 0 `01`–`09`, 1a `10`–`19`, 1b `20`–`29`, 1c `30`–`39`, 1d `40`–`79`,
  task 2 `80`–`89`, yours `90`–`99`). An out-of-band ID is reported, not fixed.
- No `_work/`-only heading (`## 占位符待汇总`, `## 收敛冲突`) survives in
  `dv_mas.md`. The lint cannot catch either one — read the `##` headings and
  confirm every one is a numbered chapter or `附录 A 出征清单`.
- **7.1.6's virtual sequencer agrees with 7.2.2.** You write 7.1.6 Env; 1c wrote
  7.2.2 `<Virtual Sequencer>`. If 7.2.2 says none is needed, 7.1.6 must not hold
  one; if 7.2.2 describes one, 7.1.6 must say the env holds it. These are one
  object seen from two sides, and you are the only task that sees both. A
  disagreement is reported in your return value, not repaired.
- **6.5.7's register access strategy needs an agent that exists.** Where
  `1d_standalone.md`'s 6.5.7 states a RAL or AREG approach, `1a_boundary.md` must
  carry an agent on a register-bus interface. 1d was forbidden to describe that
  agent — correctly, it is 7.1.3's and task 1a owns it — but no gate so far has
  checked one was built, and task 2 cannot: it never reads 1d. Report a missing
  one; do not add the agent yourself.
