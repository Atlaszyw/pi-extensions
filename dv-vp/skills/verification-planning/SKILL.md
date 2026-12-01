---
name: verification-planning
description: End-to-end verification planning for a unit-level RTL module — from spec+RTL to a reviewed, checked-in vPlan, then to coverage closure. Orchestrates subagent dispatches for feature extraction, method assignment, coverage modeling, TB architecture, and review. Use when starting verification of a new module, writing a vPlan from scratch, or driving an existing plan to sign-off.
---

# Verification Planning — Orchestrator

**Your only job: dispatch subagents, run gates, decide next action.**

You do NOT read the RTL. You do NOT read the spec. You do NOT fill vPlan columns. Every unit of deep work is done by a subagent running a doer skill. You keep the checklist, the returned artifacts, and the cross-stage state.

## Role Card

| You do | You don't |
|---|---|
| Dispatch subagents | Read the RTL or spec |
| Run gate commands | Fill vPlan columns |
| Decide pass/fail/re-dispatch | Write modification reports |
| Diff digests across prior reports | Audit transcripts (the auditor does this) |

## Unified Dispatch Principle: Two Patterns, One Rule

Every stage uses one of two dispatch patterns. **What never varies: every `python3 $VT/vplan.py` write is a direct shell command — typed inline in a `bash` tool call, never saved to a file, never run from a script.**

### Pattern A — External dispatch

Stages 1–5: orchestrator runs `dispatch.py` → subagent reads the generated document.

```bash
python3 $VP/dispatch.py --module=<name> --stage=<N> --spec=<path> --rtl=<path>
# subagent: "Read dispatch_stage<N>.md and do everything it says."
```

### Pattern B — Internal fan-out

Stage 1 only: the extraction subagent uses its Task tool for scout → N workers → merge.
Each worker calls `python3 $VT/vplan.py add-feature` as a direct shell command. An inline `for` loop in a single `bash` call is fine — each iteration is an independent `vplan.py` invocation with independent validation, and nothing is written to a file.

Stages 2–5 are linear — single subagent, single pass through the vPlan.

| Pattern | Dispatch trigger | vPlan writes |
|---|---|---|
| A — External | `python3 $VP/dispatch.py` → doc | Subagent's direct `bash` calls |
| B — Internal fan-out | Subagent's `Task` tool (Stage 1 only) | Each worker's direct `bash` calls |
| **Shared rule** | | **Direct inline shell command, never a file wrapper** |

### Path of a vPlan write (the only valid shape)

```
agent reasoning
  → bash tool call: python3 $VT/vplan.py set-field --id=F001 --priority=Low
  → exit code 0 → agent reads output
  → next action: the next shell command
```

The invalid shape: writing commands to `/tmp/stage1_cmds.sh`, piping output to a file, `tee`, heredoc-to-file. If the command text is ever persisted to disk before execution, it is an Iron Law breach — a script file destroys the transcript audit trail.

## ⚠️ Before dispatching anything

Read these reference files — they contain knowledge the subagents depend on:

| File | What it covers |
|---|---|
| `reference/synopsys-toolchain.md` | VCS/Verdi Planner HVP/VC Formal/URG command syntax |
| `reference/coverage-closure.md` | Five progress metrics and diagnostic interactions |
| `reference/worked-example-l2-evict.md` | Complete end-to-end walkthrough (ground truth) |

## Environment

**Shell:** All tools are Python via `python3 $VT/vplan.py`. No separate bash/awk scripts — `scan-rtl` and `gen-cov` are subcommands of `vplan.py`.

**Python forbidden** in any hand-written vPlan manipulation script (no `import csv`, no
pandas, no hand-written `sqlite3`/SQL against the `.db`). The sanctioned `vplan.py` CLI uses
Python internally but is the only allowed writer of the vPlan. awk/sed/grep/jq/bash are the
sanctioned tools for one-off non-vPlan scripting needs. **For vPlan writes, the Iron Law
applies: only `vplan.py`.** The one exception: RTL analysis scripts beyond `scan-rtl`'s
seven grep classes may use any language.

## Tool Constraint Block

**Copy this block verbatim into every dispatch prompt:**

> Every change to the vPlan goes through `vplan.py` (`add-feature` / `set-field` / `delete-feature`). Do not
> edit the `.db` with `Write`/`Edit` tools, and do not read-modify-write it with
> hand-written Python (`import csv`, pandas) / `sqlite3` / `awk` / `sed` / `>>`. A bulk change is not an exception —
> put the loop *outside* `set-field`. **Do NOT collect `vplan.py` commands into a /tmp
> script or any file** — that is still hand-rolling the write path, just through a wrapper.
> **No hand-written Python in any vPlan manipulation script.**
> The sanctioned `vplan.py` CLI is fine — it is the only writer of the `.db`; `validate`'s
> content digest exposes anything else that touched the store (`external-write` ERROR).
>
> **Every `python3 $VT/vplan.py` invocation is a direct inline shell command — typed in a `bash`
> tool call, never saved to a file.** An inline `for` loop in a single `bash` call is fine
> (each iteration is an independent invocation with independent validation). What is never fine:
> writing the commands to a file on disk. The audit trail is in the transcript; a script file
> hides it.
>
> Reading is unrestricted, but read through the CLI: `query --json`,
> `--fields=A,B`, `--group-by=<col>`, `--diff=<other.db>`. If `query` cannot
> answer your question, say so — do not write a reader.

## Workflow Checklist

```
VP workflow progress:
- [ ] 0. Prerequisites: confirm inputs (spec / RTL / register description / previous-gen vPlan)
- [ ] 1. Extract features → vPlan `.db` (Stage 1 cols) + stage1_extraction_report.md
- [ ] 2. Assign method and hierarchy → vPlan `.db` (Stage 2 cols) + stage2_method_report.md
- [ ] 3. Plan coverage model → vPlan `.db` (Stage 3 cols) + stage3_coverage_report.md
- [ ] 4. Design TB architecture → vPlan `.db` (Stage 4 cols) + stage4_tb_architecture.md
- [ ] 5. Review → stage5_review_report.md
- [ ] 5d. Feature-group split → `export-groups` 按 feature group 拆分为中文 markdown（docs/verif/<module>/export/ + index.md）
- [ ] 6. Implement HVP + check in
- [ ] 7. Drive to closure — five metrics against project checkpoint
```

Stages 1–6: dispatch a subagent running the doer skill. Stage 1: the subagent handles internal fan-out (scout → per-group workers → merge) using its Task tool. Stages 2–5: linear — single subagent reads prior reports, processes all rows, writes columns. Stages 0, 5d, 7: you run yourself.

## Stage Dispatch — Script, Then Subagent Reads the Doc

**Generate the dispatch document, then tell the subagent to read it.** Two-step flow:

```bash
# Step 1: generate the dispatch document
python3 $VP/dispatch.py --module=<name> --stage=<N> \
    [--spec=<path>] [--rtl=<path>] [--rampup=<path>]

# Step 2: dispatch the subagent with a one-line instruction
# "Read docs/verif/<module>/dispatch_stage<N>.md and do everything it says.
#  Your return value is the result of that document."
```

The script writes the document at `docs/verif/<module>/dispatch_stage<N>.md`. Use `--output=<path>` to override.

The script auto-detects:
- Column fill status from the current vPlan (`stage-columns`)
- Prior report paths for the downstream reading rule
- Stage-specific extra instructions

**The subagent is not told what to do in the dispatch message.** It is told to read the document. This prevents paraphrasing, omission, and the "telephone game" where each retelling loses one constraint.

| Stage | Doer Skill | What it fills |
|---|---|---|
| 0 | *(you)* | Input inventory, degradation rules |
| 1 | `extracting-verification-features` (fan-out: scout→group workers) | Feature_ID … Pass_Fail (8 cols) |
| 2 | `assigning-verification-method` | Test_Type … Missing_Coverage (6 cols) |
| 3 | `planning-coverage-model` | Link_to_Coverage, Cov, FV_Type |
| 4 | `designing-tb-architecture` | Gen, Chk, TB_Component |
| 5 | `reviewing-verification-plan` | Review findings |
| 5d | *(you)* | `export-groups` 中文分组导出（最终 vPlan → 每 feature group 一个 markdown） |

**Every subagent produces two artifacts:** the vPlan columns it owns + a modification report (see `reference/report-format.md`). A downstream stage that ignores the prior report is a bug.

### Stage 1: Extract Features (single subagent with internal fan-out)

Stage 1 is ONE subagent running `extracting-verification-features`. Subagents in this environment retain the Task tool — the extraction subagent internally dispatches: scout → per-group agents × N (parallel) → merge.

**Dispatch flow:**

```bash
python3 $VP/dispatch.py --module=<m> --stage=1 --spec=<s> --rtl=<r>
# → dispatch subagent per generated doc
# The subagent reads dispatch_stage1.md and handles fan-out internally.
```

**Why fan-out:** a single agent reading the full spec+RTL burns its context window and produces shallow results. N agents each reading ~500 RTL lines produce deep subfeatures. The subagent orchestrates this internally — the main conversation dispatches once and the subagent returns with the merged vPlan.

Stage 1 在 merge 之后还有三步：**Pass 10 层级审计（第一次）**（对合并后的每一行应用
`feature-summary.md` 判定测试）、**接缝扫描**（独立 agent 枚举全部 C(N,2) 组对，
产出 `seam_scan_report.md`，可能新增交互 feature 行）、**Pass 10 层级审计（第二次）**
（对接缝扫描新增的行同样应用判定测试）。自由文本列（Feature/Sub_Feature/Description/
Verification_Goal）直接用中文撰写——vPlan 就是最终交付语言，不再有 Stage 5c 翻译。

### Stage 2: Assign Method (linear)

Stage 2 is ONE subagent running `assigning-verification-method`. No fan-out — it reads the vPlan, the Stage 1 extraction report, the reference decision tables, and assigns method/level/priority to every feature in one pass.

**Dispatch flow**

```bash
python3 $VP/dispatch.py --module=<m> --stage=2
# → dispatch subagent per generated doc
# The subagent reads dispatch_stage2.md and works linearly through all features.
```

**Why linear**: method assignment is a comparative judgment — deciding whether one feature gets `formal` while a similar one gets `sim` requires seeing the whole plan. Fanning out by group creates inconsistency thresholds that each worker applies differently; correcting them at merge costs more than reading the full plan once.

### Stage 3: Coverage Model (linear)

Stage 3 is ONE subagent running `planning-coverage-model`. No fan-out — it reads the vPlan, the Stage 1+2 reports, and fills `Link_to_Coverage`, `Cov`, `FV_Type` for all features in one pass.

**Dispatch flow**

```bash
python3 $VP/dispatch.py --module=<m> --stage=3
# → dispatch subagent per generated doc
# The subagent reads dispatch_stage3.md and works linearly through all features.
```

**Why linear**: `Link_to_Coverage` names must form a globally consistent namespace. Fanning out by group produces prefix collisions that `validate` catches — but also produces style drift (inconsistent bin granularity, sampling events) that no lint detects. One agent writing all names in one pass keeps style uniform.

### Stage 7: Drive to Closure

You run this one, like Stage 0 — `dispatch.py --stage=7` writes you a working document, not a subagent brief. Everything before it produced a plan; this is the loop that closes it: run regressions, read the metrics, classify what is still uncovered, repeat against the project checkpoint.

**Classify every hole before writing a test against it.** A hole is one of three things:
- A bin that can never fill (an exclusion — and an exclusion is a claim that owes a reachability argument)
- A bin that was never defined (invisible to hole analysis — no report ever mentions it)
- A reachable bin that has not been stimulated (a test-writing task, and usually the smallest of the three)

Full protocol and the five progress metrics: `reference/coverage-closure.md`.

## Gates

After every stage, **resume** the auditor agent (dispatched once at the start under `auditing-vplan-traceability`). The auditor runs the six gate commands and reports. You decide pass/fail/re-dispatch.

Full protocol: `reference/gate-criteria.md`. Quick reference:

```
python3 $VT/vplan.py validate <db>
python3 $VT/vplan.py stage-columns <db> --stage=N
python3 $VT/vplan.py query <db> --since=<previous tag>
python3 $VT/vplan.py stats <db>
# digest-diff against every prior report
python3 $VT/vplan.py snapshot <db> --tag=stage<N>
```

Plus transcript audit: three grep patterns (see `reference/gate-criteria.md`). The first (`csv.writer\|import csv\|pandas\|sqlite3`) and third (`bash\|sh.*vplan\.py`) are hard gates; the second (`vplan\.py add-feature\|set-field\|...`) is a screening pass — direct `bash` invocations are expected, the auditor flags only matches in `Write`/`Edit` content.

**Cross-stage column contract — a stage that sets a column must reconcile the dependent columns it inherits.** A column's fill stage and its *correctness stage* are not always the same. `Pass_Fail` is filled at Stage 1 as an inference, but its correct value depends on Stage 2's `Method` — so **Stage 2 must revisit `Pass_Fail` on every row whose `Method` it sets** (`formal` → `Assertion Check`). The gate after Stage 2 must include this check: `query --diff` for rows where `Method` changed, then verify their `Pass_Fail` is consistent. The real failure mode this closes: a plan where 49% of formal rows still say `Self-Checking`/`Check against RM` because Stage 1 wrote "Stage 2 may revisit" and no gate forced it. A downstream stage that owns a column's *meaning* owns its reconciliation.

## Sub-skill Index

| Need | Skill / Reference |
|---|---|
| Dispatch mechanics | `superpowers:subagent-driven-development` |
| Shared vPlan tooling (`.db` store, CSV exported at gates) | `vplan-tools` (`vplan.py` — Python/SQLite engine, includes `scan-rtl` and `gen-cov` subcommands) |
| Tool syntax | `reference/synopsys-toolchain.md` |
| Closure & metrics | `reference/coverage-closure.md` |
| Worked example | `reference/worked-example-l2-evict.md` |
| Coverage implementation | `writing-coverage-code` |
| Legacy RTL ramp-up | `ramping-up-on-legacy-rtl` (pre-VP when spec is missing) |
| Cross-stage consistency | `auditing-vplan-traceability` |
| DV MAS assembly | `designing-verification-environment` (standalone, dispatched separately) |

## Common Mistakes

| Mistake | Consequence |
|---|---|
| Skipping reference files | #1 cause of rework — every output without the reference framework fails downstream validation |
| Dispatching without the tool constraint block | Subagent hand-edits the vPlan — silent false green at the gate (a hand-written `.db` is caught by the content digest, a hand-written CSV import is not) |
| Hand-typing column lists instead of `stage-columns` | Prompt names columns by memory, subagent fills exactly what it's told — omits others |
| Pre-reading references and summarizing to the subagent | Subagent guesses from summaries instead of reading the checklist directly |
| Putting hypotheses in the prompt instead of the gate | Subagent transcribes rather than tests them |
