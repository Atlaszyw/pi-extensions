# Gate Criteria

> Read together with [auditing-vplan-traceability]'s lint checks. This file defines *when* a gate passes and *what you do* about it.

## Auditor Protocol

Dispatch **one** auditor agent under [auditing-vplan-traceability] at the start of the run. **Resume it** after every stage (`SendMessage` in the same session — do not re-dispatch). A re-dispatched auditor has no memory of the prior gate and cannot diff.

Hand the auditor:
- The vPlan `.db` path
- Which stage just finished
- That stage agent's self-report (if any)

It returns:
- `validate` results (ERROR/WARN/INFO counts)
- `stage-columns` for the finished stage
- Fresh `stats` digest, diffed against every prior prose deliverable
- Verification of the self-report's load-bearing numbers
- What moved since the last gate (`query --since=<prior-tag>`)

**The decision on a FAIL is yours.** The auditor reports facts. Re-dispatch, patch, or override — that calculation carries cost the auditor cannot see.

## Six-Command Gate Check

Every gate runs these six, in this order. Silence must mean "ran and clean" — never "skipped".

```
python3 $VT/vplan.py validate <db>
python3 $VT/vplan.py stage-columns <db> --stage=N
python3 $VT/vplan.py query <db> --since=<previous tag>
python3 $VT/vplan.py stats <db>
digest-diff against every prior report
python3 $VT/vplan.py snapshot <db> --tag=stage<N>
```

| Step | Pass criteria |
|---|---|
| `validate` | 0 ERROR. WARN is advisory — the auditor flags what matters |
| `stage-columns --stage=N` | The columns owned by this stage are filled in every row |
| `query --since` | Auditor reviews the diff for unexpected changes outside this stage's scope |
| `stats` | Records the digest for this gate |
| Digest diff | Every prior report's embedded digest matches current `stats` output |
| `snapshot --tag` | Freezes the table so the next gate can diff |

If a command is genuinely inapplicable (no previous tag at the first gate), say so in the auditor's verdict.

`stage-columns` only defines columns for stages 1-4. Stage 5 may touch any
column, 5d writes the group export, 6 emits coverage code, and 7 reads metrics
— none of them own columns; the check is inapplicable, not passing. For stage
5d substitute the export gate: `index.md` lists every group and its counts sum
to `query --count`.

## Stage 1 seam gate

The Stage 1 gate runs `validate <db> --seams=<seam_scan_report.md>`. Two WARNs
from this flow need the auditor's verdict, not just a pass/fail:

- `impl-detail-lang` — flag each one as a real defect (re-dispatch Pass 10) or a
  false positive (an RTL identifier that names a genuinely observable behaviour,
  e.g. an assertion on `state_d`). The auditor decides per row; a WARN alone does
  not fail the gate.
- `seam-missing` — missing pairs are defects, not advisory. If the report does
  not cover every C(N,2) pair, the extraction is incomplete: re-dispatch the seam
  scan before moving on.

The seam report itself is a Stage 1 deliverable: it must exist, and every `NO`
verdict must state why.

## The Digest Diff Rule

Every stage report (Stages 1-3) and every prose deliverable (Stage 4 TB doc, Stage 5 review) **pastes `vplan.py stats` output verbatim**, digest included.

At every gate, re-run `stats` and compare its digest against the one embedded in each prior report:

- **Equal** → the document's numbers are still true
- **Different** → read the document before it moves on — something in the plan changed and the prose may be stale

This rule exists because it failed. A Stage 4 architecture document stated feature counts correctly at time of writing. Stage 5 added two rows and re-ranked four. `validate` returned `0 ERROR / 0 WARN`. The gate was green and the document's six stale numbers were never caught — because nothing in the flow ever diffed the prose.

## Report Gate Check (for auditor)

In addition to the six commands:

1. Report file exists at the expected path (Stages 1-3)
2. All five sections present: Decisions, Alternatives, Corner cases, Open questions, Stats block
3. Stats digest matches current `stats` output
4. Open questions are actually questions — not "the spec is ambiguous about X" but "does the spec intend X or Y in §3.2?"
5. For Stage 2+: report explicitly references the prior-stage report (proof the agent read it)

Report missing or incomplete → FAIL. Re-dispatch. The vPlan can be correct while the reasoning is absent.

## Boundary Check (transcript audit)

After every stage, audit the subagent transcript:

```
grep 'csv.writer\|DictWriter\|import csv\|pandas\|\.read_csv\|sqlite3' <transcript>.jsonl

grep -E 'vplan\.py (add-feature|set-field|delete-feature|rename-id|merge)' <transcript>.jsonl

grep -E '(bash|sh)\s+.*\bvplan\.py\b' <transcript>.jsonl
```

The first and third patterns are hard gates — a match on either is an Iron Law breach (hand-written vPlan manipulation — CSV or `sqlite3` on the `.db` — or a wrapper script calling vplan.py). The second pattern screens for all vplan.py write commands in the transcript. Direct `bash` tool invocations are expected — the auditor must review matches and flag only those in `Write`/`Edit` content or inside a heredoc/string variable that was written to disk. The Tooth 1 check from [extracting-verification-features] is the precise version: `jq 'select(.tool == "Write" or .tool == "Edit") | select(.input.content | contains("vplan.py"))' transcript.jsonl`.

## Hypotheses Go in the Gate, Not the Prompt

You will form opinions while scoping. Record them as gate criteria, not dispatch instructions:

| Instead of this in the prompt | Record this as a gate check |
|---|---|
| "the one-hot grant invariant should be formal" | "what engine did the invariants get, and does the reasoning hold?" |
| "consider marking those static" | "did anything get static? if not, how are the compile-time parameter guards accounted for?" |
| "treat request/grant/update as three units" | "what scoping did it choose, and did it justify the boundary?" |

In the prompt, a hypothesis is an anchor — the subagent transcribes it instead of testing it. In the gate, it is cross-validation on work done by someone who read the source more carefully than you did.
