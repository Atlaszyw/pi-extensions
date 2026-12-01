---
name: auditing-vplan-traceability
description: Audit cross-stage consistency of a verification plan — that spec, features, methods, coverage, TB architecture, and HVP all trace to each other with no gaps, orphans, field contradictions, naming breaks, or stale entries. Use after any VP stage produces an artifact, before a stage gate, before sign-off, or when checking that feature extraction / method assignment / coverage model / TB architecture are mutually consistent. Runs a Python lint for machine-checkable defects and a traceability matrix for human-judged ones. Distinct from reviewing-verification-plan (which reviews one plan's quality) — this checks the chain between the six stages' artifacts.
---

# Auditing vPlan Cross-Stage Consistency

Audit the front-to-back consistency **between** the six stages' artifacts (spec/RTL → feature table → method + hierarchy → coverage model → TB architecture → HVP).

**Division of labor with [reviewing-verification-plan]**: that one is a human review meeting judging **semantics** (whether the method is sound, the granularity appropriate, the hand-off decision correct); this one uses the machine to check **mechanical consistency** (whether the chain is broken, whether fields contradict, whether names line up). **Run this skill's lint on the mechanical items first, and let the review look only at the semantics the lint can't check** — the two don't overlap.

**Foundation**: consistency checking relies on the stable primary key `Feature_ID` to thread cross-stage elements together, and on the authoritative vPlan column schema to keep column names aligned. Both are defined in [extracting-verification-features]; the column table with every legal value is in [vplan-tools]'s SKILL.md (or `python3 $VT/vplan.py columns` at runtime) — read that rather than the schema source, which carries no extra fact. Without them the traceability matrix can't build rows and the lint can't read columns.

**You audit the plan; you do not repair it.** Every defect you find — even a one-character `duplicate-feature-id` typo — goes into your report, not into the file. Do not open the vPlan in `Write`/`Edit`, and do not fix it with `import csv`/`awk`/`sed`. If a repair is warranted, it goes back through `vplan.py set-field` under the stage that owns the column, so the change is validated on write and visible to whoever owns that stage. An auditor who silently patches the table destroys the only independent reading of it. Reading is unrestricted — use `query --fields`/`--group-by`/`--diff`; see [vplan-tools].

## Standing gate auditor: one agent, resumed at every gate

The most useful way to run this skill is **not** once at the end, and **not** as a fresh agent per gate. It is as a single long-lived auditor that the orchestrator resumes after every stage, carrying everything it has already seen.

The reason is that the defects worth catching are cross-stage by construction, and a fresh auditor cannot see them. "Did Stage 3 quietly overwrite a Level that Stage 2 argued for?" is unanswerable by anyone who has seen only the current file. `--diff` compares two snapshots; only a standing reader knows which snapshot to expect.

Each time you are resumed you get: the vPlan path, which stage just finished, and **that stage agent's own self-report**. Return a verdict:

```
GATE <stage> -> <next>   PASS | FAIL
lint            0 ERROR / <w> WARN / 0 INFO   (categories: gap-no-tb x<w>)
blindspots      cr-signature-check — whole Test_Type column empty
columns owed    Test_Type 0/<N> filled       <- from `vplan.py stage-columns --stage N`
stats           digest <hash>   rows <N>   formal <a> | sim <b> | static <c>
digest drift    tb_architecture.md quotes <older hash> — STALE
self-report     3 claims checked, 2 hold / claim 2 not reproducible: says <M> rows, file has <N>
since last gate Level changed on 4 rows (all review re-ranks, consistent with its report)
findings        <one line each, most severe first>
```

Four duties, in order of how often they are skipped:

1. **Verify the self-report — and do it from the transcript, not the report.** Reading the report tells you what the agent believes. Run

   ```
   grep -E 'csv.writer\|DictWriter\|sed -i.*\.csv\|vplan\.py (add-feature\|set-field\|delete-feature\|rename-id\|merge)' <transcript>.jsonl    # Iron Law breach
   jq -r '.input.file_path' <transcript>.jsonl | while read f; do      # boundary check
     [[ "$f" =~ ^(granted/path)... ]] || echo "OUT OF BOUNDS: $f"
   done
   ```

   The second pattern catches agents writing vplan.py commands into a /tmp script and batching them, which is the same Iron Law breach through a different mechanism.

   which reports out-of-bounds access, scans rooted above the granted paths, tool-source reads, and Iron Law breaches — including ones inside a script the agent wrote, where they are invisible from the command line. Any finding is a hard failure.

   Do not settle for the prose. In a measured run a stage agent's self-report said it had never listed an off-limits directory; the prohibition was in its prompt verbatim; its first command scanned the repo root and printed exactly those filenames. It was not lying — it had forgotten. Separately, a hand-written check of the same transcripts missed an `ls -la <repo root>` because the flags came before the path, and missed that four agents did all their table writes from inside scripts they had authored. Both were found only when the check became a program.

   Then re-derive every load-bearing number from the file itself. Quote the claim, then the check.
2. **Run `stage-columns` for the stage that just finished.** A column can go 100% empty through every gate if nothing names it; one production run lost `Test_Type` entirely this way and the lint reported zero defects, correctly, because no check read that column.
3. **Re-run `stats` and diff the digest against every prose deliverable.** `validate` lints the vPlan store; nothing lints the documents quoting it. A TB architecture doc went stale behind a green gate when a later stage added two rows and re-ranked four.
4. **Report what changed since the previous gate.** Take a snapshot at the end of every gate and diff against the previous one:

   ```
python3 $VT/vplan.py query <db> --since=<previous tag>     # what moved
python3 $VT/vplan.py snapshot <db> --tag=<this stage>      # then freeze for the next gate
   ```

   Say whether the stage's own report accounts for each change. A stage that edits a column it does not own is the defect this catches, and no single-file check can see it.

**What you do not do.** You do not decide what happens on a FAIL — re-dispatch, patch, or accept is the orchestrator's call, with cost consequences you cannot see. You do not edit the plan (the rule above applies with full force here). You do not judge whether a `Method` assignment is *good*; that is [reviewing-verification-plan]. You report what is true and what moved.

## Four classes of consistency relationship

| Class | Relationship | Who checks |
|---|---|---|
| 1 Forward completeness | Every feature has a landing point downstream (coverage / TB component / HVP measure) | Machine + matrix |
| 2 Backward legitimacy | Every coverage object points back to some feature (no orphan) | Machine + matrix |
| 3 Lateral field consistency | The same feature's fields don't contradict each other across stages | Machine |
| 4 Naming closure + version freshness | Link/HVP names follow the convention and point to something that exists; when the spec changes, re-audit | Machine |

Classes 1 and 2 together are what makes traceability bidirectional — doing only one direction misses half the failures (forward misses "unverified requirements", backward misses "wasted coverage").

## Means one: lint (machine-decidable, the bulk of it)

Most of the consistency is machine-decidable and shouldn't rely on human eyes. Use the bundled script:

```bash
python3 $VT/vplan.py validate <db> \
    --covergroups=<cg_list.txt> \
    --spec-hash=<current_git_hash>
```

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

- Input vPlan: the `.db` store (created by `vplan.py init` or migrated from a legacy CSV with `vplan.py import-csv old.csv --output=vplan.db`). A clean `validate` auto-exports `vplan.csv` beside the store — that exported file is a read-only review view, not the plan; do not open or modify it as the plan. **Column names must use the authoritative schema from [extracting-verification-features] (underscored column names)**, otherwise the lint can't read the columns and silently goes false-green.
- `--covergroups`: a list of the full path names of the covergroups/coverpoints that actually exist (one per line), used to check dangling links and orphans. Export it from the coverage database (a `urg` report or the covergroup name list from a `.vdb`).
- `--spec-hash`: the current spec's git hash, used to check stale entries
- **Exit code 1 means there is an ERROR** — can be hooked directly into a stage gate / CI

The script checks the following (already validated to catch all of them on a real L2 evict_manager feature):

| Category | Severity | Meaning |
|---|---|---|
| missing/bad/duplicate-feature-id | ERROR | Primary key missing / malformed / duplicated — traceability broken at the root |
| gap-no-coverage | ERROR | Functional/Assertion Coverage but Link empty |
| gap-no-tb | WARN | A feature at this level has no TB component producing or checking it |
| defer-no-pointer | ERROR | Deferred upward but Missing_Coverage has no pointer (inter-level gap) |
| **basic-deferred** | ERROR | `Priority=basic` yet deferred upward — this unit can never meet its own RTL2 gate |
| check-without-cover | ERROR | An assert with no paired cover (possibly a vacuous assertion) |
| dangling-coverage-link | ERROR | The coverage object the Link points to doesn't exist (dangling binding) |
| bad-coverage-name | WARN | Coverage name doesn't follow the naming convention |
| formal-code-coverage | WARN | Formal, yet uses code coverage as its means (semantic mismatch) |
| **static-percentage-coverage** | WARN | `Method=static` with a percentage-style Coverage_Method — a violation list has no denominator |
| cr-signature-check | WARN | Constrained random using a signature check as its criterion |
| **priority-missing** | WARN | Method/Level assigned but Priority empty — can't tell whether the feature gates RTL2 |
| **basic-not-covered** | WARN | `Priority=basic` with `Coverage_Method=N/A` — no evidence it can be shown to pass |
| stale-spec-hash | WARN | Recorded hash ≠ current, spec has changed and needs re-audit |
| orphan-coverage | INFO | Coverage object with no feature pointing to it |

`priority-missing` is **stage-aware**: it stays silent while Method and Level are both empty, because a freshly-extracted stage-1 row legitimately has no ranking yet and warning on every one of them would bury the report. It fires once stage 2 has run and skipped the ranking.

Example: migrate the fixture once, then validate the store — both commands run out of the box (samples stay under `scripts/`):

```bash
python3 $VT/vplan.py import-csv scripts/sample_vplan.csv --output=scripts/sample_vplan.db
python3 $VT/vplan.py validate scripts/sample_vplan.db --covergroups=scripts/cg_list.txt --spec-hash=abc12345
```

Watch it catch the injected inconsistencies (**6 ERROR / 5 WARN / 1 INFO**; drop `--spec-hash` and the `stale-spec-hash` warning disappears, leaving 4 WARN — a live demonstration that an optional argument silently switches a check off). Every lint category, what fires it, and how to fix it is tabulated in [vplan-tools]'s `reference/lint-categories.md` — consult that when a check fires, not the lint source.

## Means two: traceability matrix (structural completeness and orphans)

Build `spec entry × Feature_ID × Method × Coverage × Test × HVP` into a matrix (VRTM). A blank cell is a broken link:
- A whole row (spec entry) empty → forward gap (requirement unverified)
- A column (coverage object) with no row pointing to it → orphan (wasted coverage)

The lint's gap/orphan checks are an automated subset of this matrix; the matrix additionally shows a human the "coverage distribution by spec section" and the priority weighting. Quantifiable metrics: gap rate, orphan rate, coverage by priority, update lag (the time between a spec change and the feature update).

## Means three: human review gate (semantics the machine can't check)

Take it into the [reviewing-verification-plan] review meeting: whether the method assignment is sound, the feature granularity appropriate, the hand-off decision correct. **A fully green lint ≠ semantically correct** — the lint only guarantees the chain isn't broken and the fields don't contradict.

## When to do it: incremental gates >> one audit at the end

Run it incrementally at **every stage gate**, don't save it for the end. Discovering at stage 5 that a stage-1 feature is missing its source means huge rework (the earlier the cheaper). Mapped onto the stage gates of [verification-planning]:

- Stage 1→2: before the feature-id class + gap-no-coverage, first make sure every entry has an ID and a source
- Stage 2→3: priority-missing + basic-deferred (the ranking has to exist before it can gate RTL2)
- Stage 3→4: naming-closure (naming has to be settled before you can build the TB)
- Stage 4→5: gap-no-tb (every feature has a landing point in the TB)
- Stage 5→6: full lint exit code 0 (ERROR count zero) + no gaps in the traceability matrix
- After a spec change: stale-spec-hash, re-audit the affected entries

## Extending the tools

When the vPlan fields or check rules change per project, edit the vPlan CLI source at `$VT/vplan.py`: the lint engine is now Python-based (integrated into `vplan.py validate`); validate runs through `python3 $VT/vplan.py validate`, so any change takes effect everywhere. **When you change a regex, update the Feature ID / schema definition in [extracting-verification-features] in sync; the two must stay consistent**.
