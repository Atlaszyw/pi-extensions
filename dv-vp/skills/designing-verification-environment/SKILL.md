---
name: designing-verification-environment
description: Assemble a module-level DV MAS (验证方法规范, chapters 1-9) from ramp-up analysis output, a filled vPlan CSV and a TB architecture decision document. Use when the deliverable is the DV MAS document itself, after designing-tb-architecture has settled the architecture. Runs unattended - information the inputs cannot supply is marked with a placeholder and collected into a solicitation appendix. Produces the document only, never testbench code. Not for choosing the TB architecture; that is designing-tb-architecture.
---

# Designing the Verification Environment (DV MAS Assembly)

## dv-mas runs as a primary agent

The `dv-mas` agent is `mode: primary` — invoked directly, not dispatched as a
subagent. It loads this skill and fans out internally via its Task tool — task
0 first, then tasks 1a-1d in parallel, then task 2, then task 3. Because
dv-mas itself runs at the primary level, every MAS task dispatch below is a
first-level subagent call; none of this depends on subagent-nesting support.

The `dv-mas` agent dispatches dedicated MAS agents for each task. Each agent
reads its prompt template from `reference/` and writes its output to `_work/`.

## Environment

- `$DVE` — this skill's directory (`designing-verification-environment/`). `dvmas.sh` lives here.
- `$VT` — the `vplan-tools` skill directory (Python-based CLI).

## What this produces

```
docs/dv-mas/<module>/dv_mas.md    the single deliverable
docs/dv-mas/<module>/_work/*.md   per-task intermediates, not deliverables
```

`_work/` exists for two reasons only: a gate needs something on disk to check
(a subagent that returns text without writing a file is a FAIL), and a failed
gate needs to point at which decision layer went wrong. Everything in `_work/`
is merged into `dv_mas.md` by task 3. It is not a second source of truth.

**No code.** Not a testbench skeleton, not a smoke test, not a covergroup.
Coverage code is `writing-coverage-code`; TB architecture decisions are
`designing-tb-architecture`, and this skill consumes that decision document
rather than re-making its decisions.

## Inputs required before you start

| Input | Path | Refuse to start without it |
|---|---|---|
| Ramp-up analysis | `docs/ramp-up/<module>/phase1_topology.md`, `phase2_patterns.md`, `phase3_behavior.md`, `phase4_audit.md` | yes |
| vPlan | `docs/verif/<module>/vplan.db` with `Method` / `Gen` / `Chk` / `Cov` filled | yes |
| TB architecture decision doc | `docs/verif/<module>/stage4_tb_architecture.md` | yes |

If any is missing, stop and name the missing file. Do not degrade to inference
— the whole design rests on the vPlan remaining the single source of truth for
what gets verified, and a document assembled around a missing vPlan is a second
plan wearing the first one's name.

## The decision DAG

Chapter order is not decision order. 7.1.2 (which VIP) cannot be settled before
7.1.3 (what each agent must do), and the template puts them the other way round.
So the work runs in dependency order and task 3 reorders the result.

```
              task 0   interface contract extraction
              (Phase1 port groups + Phase3 §5 handshakes + §6 module role)
                          |
        +---------+-------+-------+----------+
        v         v               v          v
      task1a    task1b          task1c     task1d
     boundary  checking        stimulus   standalone
        |         |               |          |
        +----+----+-------+-------+          |
             v            v                  |
           task 2  convergence layer         |
                    |                        |
                    +-----------+------------+
                                v
                          task 3  assembly
```

Layers 2 and 3 appear to depend on layer 1, but they need only the **interface
contract**, not layer 1's VIP selection. Extracting that contract into task 0
is what decouples 1a / 1b / 1c. Task 1d reads no interface contract at all and
has no true dependency on task 0; it rides along in the layer-1 batch because
one four-call message is simpler to get right than a five-call one, not because
it waits for anything.

## Dispatch protocol

```
1. Verify all three inputs exist. Missing any -> stop, name it.
2. Dispatch mas-interface-contracts (task 0)   -> _work/00_interface_contracts.md
3. Gate-check task 0
4. Dispatch mas-boundary + mas-checking + mas-stimulus + mas-standalone
          IN ONE MESSAGE, four parallel dispatches
                                                -> _work/1{a,b,c,d}_*.md
5. Gate-check each of the four independently
6. Dispatch mas-convergence (task 2)           -> _work/20_convergence.md
7. Gate-check task 2
8. Dispatch mas-assembly (task 3)              -> dv_mas.md
9. Run `bash dvmas.sh lint docs/dv-mas/<module>/dv_mas.md` -> must exit 0
```

**Step 4 is one message with four dispatches.** Sequential dispatch is not
a slower version of the same thing — it is the failure mode this architecture
exists to prevent.

### Prompt templates

| Task | Prompt | Produces `_work/` file | Owns chapters |
|---|---|---|---|
| 0 | `reference/prompt-task0-interface-contracts.md` | `00_interface_contracts.md` | none (feeds 1a/1b/1c) |
| 1a | `reference/prompt-task1a-boundary.md` | `1a_boundary.md` | 7.1.2, 7.1.3 |
| 1b | `reference/prompt-task1b-checking.md` | `1b_checking.md` | 6.5.3, 7.1.4.x, 7.1.5 |
| 1c | `reference/prompt-task1c-stimulus.md` | `1c_stimulus.md` | 6.5.2, 7.2.1–7.2.5 |
| 1d | `reference/prompt-task1d-standalone.md` | `1d_standalone.md` | 6.1–6.4, 6.5.4–6.5.9, ch.8, ch.9 |
| 2 | `reference/prompt-task2-convergence.md` | `20_convergence.md` | 7.1.7, 7.2.6.x |
| 3 | `reference/prompt-task3-assembly.md` | `dv_mas.md` | 2–5, 6, 6.5, 6.5.1, 7, 7.1, 7.1.1, 7.1.6, 7.2, 7.3, 附录 A |

The authoritative section→owner mapping is the `Owner` column of
`reference/dv-mas-sections.md`. The table above restates it for readability; if
they disagree, the section table wins. `bash dvmas.sh coverage` proves every
section has an owner and every owner has a prompt.

### Shared references

| File | What it settles |
|---|---|
| `reference/dv-mas-sections.md` | Chapter numbers, titles, `req`/`opt`/`drop`, owner. The single source of truth; nothing else restates a chapter number |
| `reference/placeholder-conventions.md` | The three markers, the ID bands, who writes each 附录 A row |
| `reference/uvm-structure-and-coupling.md` | Which UVM entity each template term names, and which decision locks which other decision across the parallel branches |

The third is not a UVM tutorial — the subagents know UVM. It carries the two
things they cannot know: this template's vocabulary, and the fact that layer 1's
branches constrain each other while running blind. Its Part B table names, per
coupling, the task whose gate catches it; four of the eight are cross-branch and
no single branch's own gate can see them.

### Subagent contract (every task)

1. Read only the paths the prompt names.
2. Write the complete output to the specified path. Returning text without
   writing the file is a FAIL.
3. Mark anything the inputs cannot answer with a placeholder from
   `reference/placeholder-conventions.md`. Never guess, never omit.
4. Return: the file path, the gate-check criteria with pass/fail against each,
   and a summary of at most 200 words.

### Gate-check (every task)

- [ ] The output file exists and is at least 500 bytes.
- [ ] Every criterion in that prompt's own Gate-Check section passes.
- [ ] Every placeholder used is one of the three legal forms.
- [ ] FAIL -> re-dispatch **that task alone**, naming the specific missing
      items. Do not fill the gap yourself, and do not re-run its siblings.

Task 2 waits for all three of 1a, 1b and 1c. A missing branch does not produce a
smaller task 2 — it produces exit conditions and FCOV sampling points with holes
in them that nothing downstream will notice. Task 1d is **not** a prerequisite
for task 2: it feeds task 3 directly, which is why the DAG routes it past the
convergence layer.

## Placeholders and the solicitation appendix

Full rules: `reference/placeholder-conventions.md`. In short — three markers,
`[NEEDS-TEAM:T<nn>]`, `[NEEDS-DESIGNER:D<nn>]`, `[RTL-inferred:R<nn>]`, each with
a unique ID, each with a row in `## 附录 A 出征清单`, ordered by decision layer
rather than by chapter so one interlocutor can be finished in one sitting.

`[RTL-inferred]` carries the legacy tension this skill exists inside. The DV MAS
template repeatedly says "参考设计规范 5.1.3 节"; `ramping-up-on-legacy-rtl` runs
precisely when there is no such spec. Every statement that would have cited the
spec is instead inferred from RTL and marked, so the document never claims spec
authority it does not have.

## Checking the result

```
bash dvmas.sh lint docs/dv-mas/<module>/dv_mas.md
bash dvmas.sh coverage
```

`lint` checks section presence and exact titles against
`reference/dv-mas-sections.md`, non-empty bodies, template ordering, and
bidirectional placeholder closure. `coverage` checks the skill's own wiring and
is a maintenance check, not a per-run one.

A clean lint is necessary and not sufficient. The one thing no lint reaches:
**every decision in `dv_mas.md` traces to a specific section of a specific
upstream document, or carries a placeholder.** Content with neither is content
this skill invented, and it is the failure the whole design is arranged against.

## Anti-Patterns

| Don't | Do Instead |
|---|---|
| Tasks 1a-1d not dispatched in parallel | One message with four dispatches (`mas-boundary`, `mas-checking`, `mas-stimulus`, `mas-standalone`). The `dv-mas` agent handles this internally. |
| Dispatch 1a–1d one after another | One message, four Agent calls |
| Write chapters in template order | Work in DAG order; task 3 reorders |
| Fill a gate gap yourself | Re-dispatch that task with the specific missing items |
| Re-decide the TB architecture | Read `stage4_tb_architecture.md`; this skill assembles, it does not re-choose |
| Guess a VIP version or a folder path | `[NEEDS-TEAM:T<nn>]` plus a 附录 A row |
| Write "参考设计规范 5.x 节" | There is no spec; state the RTL-derived fact and mark it `[RTL-inferred:R<nn>]` |
| Re-count the vPlan by hand | Read the counts off the vPlan tooling; hand counts go stale silently |

## Red Flags — stop and re-dispatch

- "6.2 has the same number of entries as the vPlan has rows" — 6.2 regroups
  features by verification dimension; equal counts mean the regrouping did not
  happen.
- "Every corner case is covered by constrained random" — the taxonomy has eight
  categories and reset-in-flight and starvation are not reachable that way.
- "特殊未检查项: none" — a scoreboard that checks everything is a scoreboard
  that was not examined.
- "仿真结束时检查记分板为空" as the exit condition — the exit condition must name
  a signal or an FSM state.
- "The document has no placeholders" — an unattended run against a legacy module
  with no spec cannot know the VIP release versions. Zero placeholders means the
  gaps were filled by invention.

## Relationship to the other skills

```
ramping-up-on-legacy-rtl
  -> extracting-verification-features -> assigning-verification-method
  -> planning-coverage-model -> designing-tb-architecture
  -> auditing-vplan-traceability

          (VP flow ends; DV MAS dispatched separately)

designing-verification-environment   (this skill, standalone after TB architecture)
```

The vPlan CSV stays the single source of truth for what gets verified. This skill
adds no features and changes no methods; it re-presents the settled plan in the
form the DV MAS template requires, and records what it could not answer.
