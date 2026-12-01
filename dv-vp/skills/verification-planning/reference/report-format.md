# Modification Reports

Every subagent stage (1–5) produces **two artifacts**: the vPlan update (or prose doc for Stage 4/5) AND a modification report.

The vPlan records *what was decided*. The report records *why*, *what alternatives were considered*, and *what the agent was uncertain about*. Downstream stages need all three to:
- Judge whether a prior decision still holds when new information arrives
- Know which features need extra scrutiny during review
- Understand corner cases that influenced the choices

## Storage

```
docs/verif/<module_name>/
├── vplan.db
├── vplan.csv                (review view, exported by a clean validate / export-csv)
├── stage1_extraction_report.md    (Pass 10 audit + seam pair coverage)
├── seam_scan_report.md
├── stage2_method_report.md
├── stage3_coverage_report.md
├── stage4_tb_architecture.md    (the TB decision doc itself)
└── stage5_review_report.md
```

Stages 4 and 5 **are** their own reports — their deliverable is prose, not a separate report file. Stages 1, 2, 3 write separate report files.

## Format (Stages 1–3)

Five sections, in this order:

| Section | Stage 1 | Stage 2 | Stage 3 |
|---|---|---|---|
| **Decisions made** | Archetypes classified, GROUP axis chosen, merge deduplications, `[RTL-only]` count | Engine choices with rationale per group, `defer` decisions, Priority ranking rationale | Coverage naming convention, `Coverage_Method` choices per group, cross-coverage decisions, `N/A` justifications |
| **Alternatives considered** | Different GROUP axes rejected; features nearly extracted but dismissed | Features considered for formal but assigned sim (why), features considered for unit but deferred (why) | Coverage_Method alternatives rejected per group; cross products not added |
| **Corner cases identified** | Edge cases from Pass 2/6 extracted as distinct features | Edge cases that drove method choice | Corner cases that influenced bin design or assertion shape |
| **Open questions** | Behaviors the agent could not classify; spec ambiguities | Features with borderline engine choice; features where the agent disagreed with its own RTL reading | Coverage elements with ambiguous sampling signals; known gaps needing designer input |
| **Stats block** | `vplan.py stats` output verbatim | Same | Same |
| **Extraction quality stats** | Stage 1 | Pass 10 audit counts (kept/demoted, both passes), seam pair coverage (covered/total C(N,2)) | Same |

Run `python3 $VT/vplan.py stats <db>` at report write time and **paste the output verbatim**, digest included. The gate diffs the digest against the live table.

## Consumption Rules

| Downstream stage | Reads from prior report | What it uses it for |
|---|---|---|
| Stage 2 | Stage 1: Open questions, corner cases, `[RTL-only]` count | Formal candidates identified by extractor, features needing designer clarification |
| Stage 3 | Stage 2: Engine choices rationale, corner cases | Formal rows needing `FV_Type`, corner cases driving bin design, deferred features |
| Stage 4 | Stage 3: Naming convention, coverage method choices, open questions | Agent partitioning, stimulus strategy |
| Stage 5 | All prior reports: decisions, alternatives, open questions | Cross-reference agent reasoning against RTL |
| Auditor (every gate) | All prior reports since last gate | Reads the reasoning chain for red flags |

**A downstream stage that ignores the prior report is a bug.** The whole point of writing the report is that the next agent reads it. "I did not read the prior report" means the previous stage's decisions were made blind.
