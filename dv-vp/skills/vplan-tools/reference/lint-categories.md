# Lint categories — every check, what fires it, how to fix it
Complete reference for `python3 $VT/vplan.py validate`. The categories below are mirrored in

`vplanlib/explain.py`, which is what `explain` prints at runtime — where the two differ, the
runtime output is the authority.

**When you need the exact predicate, not the prose, run it:**

```
python3 $VT/vplan.py explain <category> [<category> ...]
python3 $VT/vplan.py explain          # all of them
```

It prints the firing condition as implemented — including the literal regex — and the fix.
Reach for that before you write a batch of values that has to survive a check: the tables
below say a coverage name follows `<pkg>.<x>_cg.<point>`, but if you are about to invent
sixty of them what you actually want is `^\w+\.\w+_cg\.\w+$`, and `explain` is where it
lives. Reading `$VT/vplanlib/lint.py` for this costs an order of magnitude more context and tells
you nothing extra.

**Exit code is 1 if and only if there is at least one ERROR.** WARN and INFO never fail a
gate on their own — they are for you to read and either fix or consciously accept.

## Store integrity — checked before every content rule

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `external-write` | ERROR | The `.db`'s content differs from the `_meta` content digest, which every `vplan.py` write refreshes | Something other than `vplan.py` touched the store — a hand-rolled `sqlite3`/SQL session, a `Write`/`Edit` on the file, a buggy migration. The plan's provenance is broken; rebuild from a clean source or re-import from the last exported CSV. This is the Iron Law enforced at the content level: the CSV-era structural categories (`bad-header`, `malformed-csv`) are gone — a `.db` has no header to mistype, so their duty moved to `import-csv`, which refuses a header that is not exactly the schema. |

This check runs first, before any content rule: a tampered store fails with only this
finding and exit 1, and the lint never runs. It is not one of the `explain` categories — it
is a gate in `validate` itself.

Output format, one line per issue, most severe first:

```
[ERROR] basic-deferred         ARB.REQ.GRANT_ONEHOT.01     (row 7) Priority=basic but Level=defer ...

Scanned 69 features: 2 ERROR / 5 WARN / 0 INFO
```

## Primary key

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `missing-feature-id` | ERROR | `Feature_ID` is empty | Every row needs the traceability primary key. Re-add the row with `add-feature --id`. |
| `bad-feature-id` | ERROR | ID does not match `<MOD>.<GROUP>.<ITEM>[.<NN>]` | Uppercase letters, digits, underscores; 2–4 dot-separated segments. `ARB.REQ.GRANT_ONEHOT.01`, not `arb.req.grant_onehot`. |
| `duplicate-feature-id` | ERROR | Two rows share an ID | The ID is the key the whole chain hangs off. If the two rows are variants of one feature, suffix them `.01`/`.02` off a shared base; if they are different features, they need different `ITEM` segments, not a serial number. |
| `missing-sub-feature` | WARN | `Feature` is set but `Sub_Feature` is empty, on a row whose `Feature_ID` has ≥3 segments | The `Feature` column should name the GROUP (e.g. "Read Operations (RD)"), and `Sub_Feature` should name the ITEM with its description (e.g. "READ_FULL_ITERATION - multi-cycle row iteration"). Fill both so the vPlan reflects the same hierarchy the Feature_ID already encodes. |
| `mixed-module-prefix` | WARN | The plan's IDs do not all share one first segment | A unit vPlan carries one `MOD` prefix: the unit under verification. A second prefix means either two units are being planned in one table, or extraction drifted outside the unit boundary. Put submodules in the `GROUP` segment, or split the plan. |

## Forward completeness — does every feature land somewhere?

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `gap-no-coverage` | ERROR | `Coverage_Method` is `Functional Coverage` or `Assertion Coverage`, but `Link_to_Coverage` is empty | You promised measurable coverage and named no object. Either fill the link (Stage 3) or change the method. |
| `gap-no-tb` | WARN | `Level` is `unit`/`block`/empty, `Coverage_Method` is not `N/A`, and `TB_Component` is empty | Nothing in the testbench produces or checks this feature. Normal before Stage 4; must be clean after it. |

## Lateral consistency — do a row's own fields contradict each other?

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `defer-no-pointer` | ERROR | `Level` is `defer`/`soc`/`subsystem` and `Missing_Coverage` is empty | Deferring upward without saying where it goes is how features get lost between levels. Name the receiving level/plan. |
| `formal-code-coverage` | WARN | `Method=formal` and `Coverage_Method=Code Coverage` | Formal has no conventional code-coverage semantics. Use `Assertion Coverage`, or `Testcase` for the proof itself. |
| `static-percentage-coverage` | WARN | `Method=static` and `Coverage_Method` is `Code Coverage` or `Functional Coverage` | A static engine (CDC/RDC/lint) emits a violation list, not a percentage. Use `Testcase` or `N/A`. |
| `cr-signature-check` | WARN | `Test_Type=Constrained-Random` and `Pass_Fail=Signature Check` | A signature is the criterion for a directed compliance test. Random stimulus usually needs `Check against RM`. |
| `test-type-missing` | WARN | `Test_Type` is empty and `Method` is `sim`/`formal`/`emulation` | Stage 2 picked an engine that consumes stimulus and left the stimulus kind blank. Formal rows take `Other` — no `Test_Type` value describes a proof. (Stage-aware: silent on rows with no `Method`, and on `static`/`env`, which run no test.) |

## Priority — the RTL2 gate

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `basic-deferred` | ERROR | `Priority=basic` and `Level` is `defer`/`soc`/`subsystem` | A basic feature verified somewhere else means this unit can never meet its own RTL2 gate. Re-rank it, or verify it here. |
| `priority-missing` | WARN | `Method` or `Level` is set but `Priority` is empty | Stage 2 reached this row and skipped the ranking, so you cannot tell whether it gates RTL2. (Stage-aware: silent on rows Stage 2 has not reached.) |
| `basic-not-covered` | WARN | `Priority=basic` and `Coverage_Method=N/A` | A basic feature with no coverage evidence cannot be *shown* to pass. |

## Formal pairing

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `check-without-cover` | ERROR | A feature base-ID has an `FV_Type` of `assertion`/`check` but no row with `cover`/`cover statement` | An assertion that never activates passes vacuously. Add the paired cover row. Grouping strips the trailing `.NN`, so `X.Y.Z.01` and `X.Y.Z.02` pair with each other. |

## Naming closure

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `bad-coverage-name` | WARN | A `Link_to_Coverage` entry does not match `<pkg>.<x>_cg.<point>` | The convention is what lets the vPlan auto-map to URG/HVP output. `arbcov.arb_req_cg.cp_grant`, not `arb_req_cg_cp_grant`. |
| `dangling-coverage-link` | ERROR | A link names an object absent from `--covergroups` | The binding points at nothing. Fix the name or write the covergroup. **Requires `--covergroups`.** |
| `orphan-coverage` | INFO | An object in `--covergroups` is referenced by no feature | Coverage nobody planned. Either link it or confirm it is intentional. **Requires `--covergroups`.** |

Multiple links in one cell may be separated by whitespace, commas, or semicolons.

## Freshness

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `stale-spec-hash` | WARN | A row's `Spec_Hash` differs from `--spec-hash` | The spec moved under a feature captured against an older revision. Re-read that section and re-stamp the hash. **Requires `--spec-hash`.** |

## Extraction level — Stage 1 feature-layer quality

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `impl-detail-lang` | WARN | `Description`/`Sub_Feature`/`Verification_Goal` contains implementation-detail lexemes: mechanism keywords (`always_ff`, `always_comb`, `assign`, `wire`, `reg`, `logic`), register naming (`_q`/`_ff`/`_d` suffix), bit selects (`[N:M]`), FSM internals (`state_d`, `next_state`) | An implementation detail is not a verification feature. Decide via the Pass 10 judgement test: behaviour proposition → keep; no-way-to-be-wrong → delete; category error → move to the `Cov` column's bin description. The lexemes are RTL identifiers and fire regardless of whether the prose is English or Chinese. |
| `seam-missing` | WARN | A plan has ≥2 feature groups and either no `seam_scan_report.md` was supplied via `--seams`, or the report does not cover every C(N,2) group pair | Cross-group interactions are where escape bugs live and no single fan-out worker sees two groups. Run the seam scan; every pair needs a `HAS`/`NO` verdict, and a `NO` must state why (no shared signal/state). Without `--seams` the check is reported as a blind spot. |

## Gen/Chk/Cov — verification machinery

| Category | Sev | Fires when | Fix |
|---|---|---|---|
| `gen-missing` | WARN | `Gen` is empty and `Method` is `sim`/`formal`/`emulation`, and `Level` is not `defer`/`soc`/`subsystem` | Stimulus-consuming methods need a generation description. Fill with stimulus strategy: directed / constrained-random / error-injection / BFM-driven / formal assumption. |
| `chk-missing` | WARN | `Chk` is empty, `Method` is set (not `static`/`env`), and `Level` is not deferred | Every verified feature needs a detection mechanism. Fill with: scoreboard compare / reference model / SVA assertion / self-checking / signature check. |
| `cov-missing` | WARN | `Cov` is empty and `Coverage_Method` is `Functional Coverage` or `Assertion Coverage` | Coverage-backed features need their elements described. Fill with: covergroup/coverpoint names, bin spaces, sampled signals, cover properties. |

## A clean report is not automatically a complete one

`0 ERROR / 0 WARN` means "no defect **among the checks that had something to examine**".
A check with no applicable rows cannot fire however wrong the plan is, so a clean report
partly measures the shape of the table rather than its quality.

The lint says so itself. After the summary it prints every category that examined no rows:

```
Scanned 65 features: 0 ERROR / 0 WARN / 0 INFO

Examined no rows — these categories could not have appeared above:
  defer-no-pointer, basic-deferred         no feature is deferred upward (every Level is unit/block/empty)
  dangling-coverage-link, orphan-coverage  --covergroups was not supplied
  stale-spec-hash                          --spec-hash was not supplied
  cr-signature-check                       no feature carries a Test_Type (the whole column is empty)
```

Two causes, both worth acting on:

| Cause | What to do |
|---|---|
| **An optional argument was omitted** — `--covergroups`, `--spec-hash` | Supply it. At a Stage 3 gate or later, running without `--covergroups` leaves every coverage link unverified and naming closure doing half its job. |
| **The table has no rows of that shape** — no deferral, no `FV_Type`, no `formal`/`static` row | Ask whether that is a real property of this unit or an unexamined default. "Nothing defers upward" is a strong claim for a unit whose correctness is defined system-wide. |

The report is advisory: it never changes the exit code.

**A side effect worth knowing:** the CSV-era hole this section was written around is closed.
A hand-written table with a misspelled header (`Level` → `Levl`) made every rule that reads
it go silent and the gate pass green; in the `.db` world there is no header to mistype — the
table columns are fixed by the schema, `import-csv` refuses a header that is not exactly it,
and the `_meta` content digest makes any out-of-band write fail with `external-write` before
the content rules run. That is why the table is written through `vplan.py` and not by hand.
