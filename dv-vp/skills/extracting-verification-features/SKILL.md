---
name: extracting-verification-features
description: Extract a complete, deep feature list from a unit-level RTL module's spec and source, for building a verification plan (vPlan/testplan). Use when starting verification of a new module, writing a verification plan, doing feature extraction or testplan capture, or when the user has a spec + RTL and needs to know what to verify. Goes beyond scanning the spec's "shall" statements — reverse-scans the RTL to catch behaviors the spec never mentions, which is where escape bugs live.
---

# Feature Extraction

Given a unit-level module's spec + RTL, produce a **complete and deep** feature list as the input to the vPlan.

**Core belief**: scanning the "shall" statements in the spec is only the floor — it can only cover what the spec **says**. Escape bugs come mainly from what the spec **doesn't say**. The entire value of this skill lies in systematically digging out the latter — above all in Pass 2 (RTL reverse-scan).

The spec and the RTL each hold a class of defect the other cannot show you, and neither scan subsumes the other:

| Pass | Reads | The defect class only it can find | Structurally blind to |
|---|---|---|---|
| **Pass 1** — spec forward-scan | the spec | **Missing feature** — the spec requires it, the RTL never implemented it | anything the spec does not say |
| **Pass 2** — RTL reverse-scan | the RTL | **Undocumented behaviour** — the RTL does it, nobody agreed to it | anything the RTL does not contain |

The asymmetry is structural, not a matter of effort. Pass 2 can only see code that exists, so a requirement with no implementation is invisible to it — no amount of reverse-scanning finds a function nobody wrote. Equally, Pass 1 can only see sentences that were written, so a behaviour the designer added alone is invisible to it. **Neither pass is the floor and neither is the finish line.** Treating Pass 1 as a warm-up because "the RTL is the truth" ships the entire missing-feature class untested, and that class is not the small one.

### Where the weight belongs

The two passes are not worth equal effort on every project, and the split is not 50/50. Decide which situation you are in **before** Pass 1:

| Situation | Weight | Why |
|---|---|---|
| Spec absent, stale, or not trusted (legacy RTL, inherited IP, no maintained document) | Pass 2 dominant | There are few "shall" statements to scan and the ones present cannot be relied on. **This is the case this skill is tuned for.** |
| Spec complete, trusted, actively maintained | **Pass 1 dominant** | Pass 2 becomes a cross-check for drift, not the main source. Run at full weight here it produces the failure mode Verilab names *"too much detail too soon"* — a plan too fine-grained to maintain, to communicate, or to tell finished from unfinished. |

State the situation and its consequence in one sentence in the extraction's return value. Getting it backwards is not a small miscalibration — it decides which entire defect class goes unexamined.

**Output**: a feature table (fields below). **Write only what to verify, not how to verify it** — how to verify belongs to [designing-tb-architecture]. And write it in the language of what the DUT does, not of what its wires do — see [How to word a feature](#how-to-word-a-feature).

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**Two-tier reading model — the orchestrator and each agent read only what they need.**

These files contain the domain knowledge, tool references, worked examples, and methodology guides that this skill depends on. Proceeding without the relevant knowledge will produce incorrect outputs that fail downstream validation. But reading them all in one context wastes context and confuses agents with irrelevant checklists.

| Scope | Who reads it | Files |
|---|---|---|
| **Common — required for all extraction work** | Orchestrator + every agent | `reference/rtl-reverse-scan.md`, `reference/feature-summary.md` |
| **Merge + seam — merge agent + seam scan agent only** | Merge agent, seam scan agent only | `reference/seam-scan.md` |
| **Archetype-specific — required only when the design needs that domain** | Each extraction agent reads only the files for its assigned archetype(s) | `reference/archetype-datapath.md`, `reference/archetype-bus-protocol.md`, `reference/archetype-control-arbiter.md`, `reference/archetype-memory-cache.md`, `reference/archetype-reset.md`, `reference/archetype-cdc.md` |

**Gate check:** Before writing a single line of output, confirm:
- **Orchestrator**: have you read `rtl-reverse-scan.md` + `feature-summary.md`?
- **Each extraction agent**: have you read `rtl-reverse-scan.md` + `feature-summary.md` + the archetype reference(s) for your assigned domain(s)?
- **Merge / seam scan agent**: have you read `rtl-reverse-scan.md` + `feature-summary.md` + `seam-scan.md`?

If the answer is no, read them now. This is not a suggestion.

**Why this matters.** A datapath agent reading `archetype-bus-protocol.md` wastes context on AXI handshake rules it will never use. A CDC agent that skips `archetype-cdc.md` misses the synchronizer taxonomy that is the entire source of its extraction depth. Scope the reading to the task at hand.

**The archetype assignments come from Step 0 (the scout).** Without a scout, the orchestrator cannot know which files to assign — Step 0 is therefore not skippable.

## Prerequisite check

Before starting, confirm what you have in hand. Having the RTL is the biggest lever for deep extraction — without it, Passes 2 and 4 can't be done.

- [ ] Design spec (architecture / micro-architecture) — the origin of requirements
- [ ] **RTL source** — lets you grep FSMs / ports / parameters / error paths and do spec↔RTL cross-checking
- [ ] Register description (IP-XACT / SystemRDL / CSV) — can auto-generate register-class features
- [ ] Previous-generation vPlan / TB — the most important reuse input

If the RTL is missing, tell the user plainly: extraction depth will be limited, and Passes 2 and 4 degrade to "spec-only conjecture."

## How to word a feature

Read this **before** the first scan, not after. Every pass below writes rows, and a row is
worded once — rewording a finished plan is a second full pass over it.

"What not how" (above) governs which *columns* exist. This section governs the *language*
inside them, which is a different constraint and the one that is usually missed. The
industry framing is Verilab's, from their DVCon verification-planning workshop:

| Avoid | Do |
|---|---|
| Testbench implementation — the HOW | **DUT mindset — the WHAT and WHY** |
| Features named after testbench components | **Features named after DUT functionality** |
| Too many details | High-level decisions |
| Test lists | Scenario descriptions |
| Specific coverage bin values | Quantity/kinds of coverage bins |
| How coverage is sampled | When/where coverage is sampled |

Applied to `Description` and `Verification_Goal`, on one real behaviour:

| | Wording | Why |
|---|---|---|
| ✅ | "No transaction is lost and no deadlock occurs while the downstream backpressures indefinitely" | Names what the DUT does. Survives an RTL refactor. A reviewer who has never seen this RTL can judge it. |
| ✅ | "Back-to-back transactions are processed with no bubble" | Same. |
| ❌ | "`valid` asserted on cycle 3, `ready` asserted on cycle 5" | A stimulus recipe. Belongs to the test, not the plan. |
| ❌ | "Drive `wr_en` while `fifo_full_q` is high" | Named after signals, so it dies with the next signal rename, and it silently presumes the implementation is correct. |

**The test.** Read the row with the RTL closed. If you cannot tell what would be *wrong*
without opening the source, it is worded at the signal level — rewrite it as the behaviour
the signals were there to produce.

**Signal names are still welcome as *evidence*.** Put them in `Cov` and
`Link_to_Coverage`, which is what those columns are for. What must not be at signal level
is the statement of the obligation itself.

**Why this is not cosmetic.** The vPlan is reviewed and approved by the design team as well
as verification — it is the artefact where both sides agree on what "verified" means for
this module. A row worded in signal timing cannot be reviewed by a designer for *intent*,
only checked against the code they already wrote, which is the one thing review is not for.

## Fan out by archetype, not by file layout

**One extraction pass is not a superset.** Measured: three independent extractions of the
same RTL, same method, produced feature sets of comparable size, and none contained the
others. A substantial minority of the real behaviours were found by exactly one of the
three, and they were not filler — a command encoding the design does not handle, which
silently desynchronises internal state with no error; a package the RTL includes but that
does not exist, which stops every proposed testbench from elaborating; an interaction
between two output flags that each pass had tested individually and none together.

So fan out. **The division of labour comes from what the design *is*, matched against the
archetypes below — not from how its files happen to be arranged.** A cache and a bus
interface are verified by different questions, and those questions are already written
down; two files of the same cache are verified by the same questions and splitting them
buys nothing but a merge.

## Self-Orchestration — You Are the Coordinator

**If you were dispatched as a Stage 1 extraction subagent (not as a per-group worker), you are the coordinator.** You have the Task tool. Use it.

Your internal flow:

```
1. Scout (one agent) → feature_groups.md
      │
2. Per-group extraction (N agents, ALL in ONE message, parallel)
      │
3. Merge (vplan.py merge) → vplan.db
      │
4. Write stage1_extraction_report.md
```

**Scout prompt:** "Read spec + RTL. Identify major feature groups. Each group ≤500 RTL lines.
Write `feature_groups.md` as a table with group names, ~counts, RTL ranges, spec references.
Do NOT extract features. You are scouting only."

**Per-group agent prompt (one per group):** "Extract features for group [NAME]. RTL ranges:
[RANGES]. Target 5-15 features with 2-5 subfeatures each. Write `features_<Group>.db` using
vplan.py init + add-feature. Write extraction log with decisions, alternatives, corner cases."

**Merge:** After all per-group agents return, run `python3 $VT/vplan.py merge
--inputs="features_<g1>.db,features_<g2>.db,..." --output=vplan.db --prefix="<MOD>"
--report=merge_report.md` to concatenate, deduplicate, and unify the MOD prefix. Then review
auto-dedup decisions and write `stage1_extraction_report.md` (6 sections: decisions,
alternatives, corner cases, open questions, RTL-only count, stats block).

The protocol below (Steps 0-2) describes the detailed extraction methodology that applies
to every agent in the fan-out — scout, per-group workers, and merge agent alike.
Throughout these steps, "orchestrator" = whoever dispatches agents (the coordinator
if you are self-orchestrating, or the main-conversation orchestrator if called directly).

**🛑 Pre-step gate (whoever dispatches the scout):** Before dispatching, confirm you have read `rtl-reverse-scan.md` and `feature-summary.md`. The archetype references are not read until the scout returns its classification.

### Step 0: one scout classifies the design

Dispatch **one** agent (or run internally if you are the self-orchestrating coordinator). It reads the spec and enough RTL to answer one question — *which
archetypes does this design belong to?* — and it may run

```
python3 $VT/vplan.py scan-rtl --survey <rtl files>
```

for structure, exhaustive inventories, and lexical hints. The hints are evidence, never the
answer: on a real cache directory the survey fired only *bus-protocol* and *reset*, and
missed *memory-cache* and *control-arbiter*, which the spec states in its first paragraph.
A grep cannot see what a design is for.

**Deliverable**, and nothing else:

1. Which archetypes apply, each with the evidence — the spec sentence or the RTL structure
   that makes it one. Archetypes **stack**; most real modules are two or three.
2. The `EXACT targets` inventory from the survey — every module, every clock, every
   include — to be handed to every extraction agent as a coverage checklist.
3. Anything it could not classify, named as an open question.

> **It may not name a feature, rank anything, or say where the risk is.** Whoever frames
> the work first sets a ceiling on what every extractor afterwards notices. Classifying
> into a fixed, published taxonomy is safe in a way that inventing a decomposition is not:
> the scout picks from six, it does not get to invent a seventh, and "this is a cache"
> tells the next agent which *checklist* to work from, not which answers to reach.

### Step 1: one extraction agent per archetype

| Archetype | Checklist |
|---|---|
| Datapath / compute / ECC / pipeline | [reference/archetype-datapath.md] |
| Control / arbitration / FSM / scheduling | [reference/archetype-control-arbiter.md] |
| Storage / cache / FIFO / DMA / coherency | [reference/archetype-memory-cache.md] |
| Bus / protocol interface | [reference/archetype-bus-protocol.md] |
| Reset / reset domains / multiple reset sources | [reference/archetype-reset.md] |
| Multiple clock domains / CDC | [reference/archetype-cdc.md] |

Each agent runs **all nine passes** over the whole design and is accountable for full
coverage. What its archetype changes is Pass 5: it works that checklist in depth, and
leaves the others to the agents that own them. Each also receives the `EXACT` inventory and
must be able to point at a feature for every entry in it.

**Writing rule for every extraction agent:** all three teeth of the
[Incremental write discipline](#incremental-write-discipline--mechanically-enforced) apply.
No `add-feature` in any file (Tooth 1); `validate` after every GROUP, max 20 `add-feature`
calls between validations (Tooth 2); append to `write_log.md` after each GROUP (Tooth 3).
Discovery may be batched (one pass may find many candidates), but writing is never batched.
The agent's deliverable is a vPlan `.db` + `write_log.md`, with the write audit passing all
three checks before return.

This is why the fan-out width is a property of the design. A single-clock FIFO is storage +
reset — two agents. A coherence engine is storage + bus-protocol + control + reset — four.
Nothing is gained by dispatching an archetype the design does not have, and the checklist
is what makes each agent's reading different from the others'.

**Hand over the archetype, not a list of things to find.** The checklist is the agent's to
work; naming the findings you expect from it is a ceiling, and it will stop there.

### Agent reading discipline — enforced

**Each extraction agent must read its own references, not inherit them from the orchestrator.** The orchestrator pre-reading all files and telling the agent "go run the datapath checklist" starves the agent of the actual checklist content — it knows the name of the file but not what's in it.

When dispatching an extraction agent, the orchestrator's prompt MUST include:

```
Before extraction, read these files:
  1. reference/rtl-reverse-scan.md (required for all agents — Pass 2)
  2. reference/feature-summary.md (required for all agents — judgement test, Pass 10)
  3. reference/archetype-<domain>.md (your assigned archetype)
Read ONLY these files. Do NOT read archetype files outside your assigned domain(s).
```

**Why the orchestrator cannot pre-read on the agent's behalf:**

| What the agent loses | Why it matters |
|---|---|
| The concrete checklist items in the reference | The agent cannot extract features from a checklist it has not read — it can only guess what the checklist *might* say |
| The reverse-scan hints at the end of each reference | These are the domain-specific "spec usually doesn't write X" prompts that drive Pass 2 depth |
| The engineering case references with copy-ready assertions | The agent cannot reuse bug patterns it doesn't know exist |

**The Scout (Step 0) is the linchpin of this model.** Without its archetype classification, the orchestrator cannot assign the correct references to each agent. Step 0 is not skippable — it gates Step 1 on the question "which files should each agent read?"

### Step 2: the merge is its own dispatch

Not a fourth job handed to one of the extractors — an extractor merging its own output
favours its own framing, which is the thing the split exists to break.

1. **Do not merge on `Feature_ID`.** Independent agents produce incompatible naming and
   grouping. Measured, string matching across three real plans matched none of the true
   duplicates. Merge on `Sub_Feature` + `Description` + `Verification_Goal`.
2. **Two rows are one feature if one test would cover both.** That is the whole criterion.
3. **Keep assertion/cover row pairs intact** — the schema requires the pair, and
   `check-without-cover` fires if you collapse it. Deduplicate behaviours, not rows.
4. **Then rename, because merging on content leaves every survivor carrying its finder's
   naming.** Deduplication and renaming are separate jobs and this is the only moment both
   are possible: one agent now holds every row. Settle on one `MOD` for the plan and one
   `GROUP` axis for all of it (see the Feature ID section), then `python3 $VT/vplan.py
    rename-id <db> --prefix=<OLD> --to=<NEW>` for a whole finder's block, or `--id` for one
   row. Renaming is what `rename-id` exists for — do not rebuild the table to do it.
5. **Deliverable: the merged table, a dropped-row list, the `GROUP` axis you chose in
   one sentence, and `write_log.md`.** Each drop names the row it merged into — without that a gate cannot tell
   a deduplication from a deletion. Without the axis sentence the next stage cannot tell a
   deliberate partition from an accident, and the stage after that will extend it wrongly.
6. **Write audit (three teeth) before returning.** The merge writes rows through `add-feature`
   and `rename-id` — all three teeth apply (no `add-feature` in files; validate between
   groups; write_log.md per group). Before returning, run the self-audit from
   [Write audit — self-check before returning] and confirm all three teeth pass.
7. Run `python3 $VT/vplan.py validate <db>` before returning — several agents' rows meeting
   for the first time is where `duplicate-feature-id` and `mixed-module-prefix` actually
   fire, and a clean run of both is the evidence that step 4 happened at all.

Expect the row count to fall substantially. A merged plan that is the sum of its inputs is
a merge that did not happen.

### Step 3: Pass 10 — level audit (first pass, after merge)

After merge, apply the judgement test from `reference/feature-summary.md` to
**every row** in the merged table, one row at a time. Record each ruling
(keep / delete / move to Cov / merge). Demotions must name their destination:
`删`, `移入 Cov`, or `合并`. Report:

```
Pass 10 level audit: <T> rows audited -> <K> kept, <D> demoted
  <MOD>.<GRP>.<ITEM>   deleted    (no way to be wrong)
  <MOD>.<GRP>.<ITEM>   moved to Cov bin description  (category error)
```

Auditing is a separate cognitive act from generating; it does not happen as a
side effect of generating well. Pass 2 decides what to *tag* while reading RTL;
Pass 10 decides what *is a feature* while looking at the row list.

Pass 10 applies the **internal-invariant test** alongside the judgement test: a
row that states an **internal invariant** (counter never overflows, scan always
terminates, equality compare always hits, storage layout / parameter formula)
is a *fundamental supporting a feature*, not a feature itself — merge it into
its host feature's `Cov` instead of leaving it as a standalone row. The
discriminator: **does the property back an externally observable contract, or
is it the contract itself?** Backs a contract → merge into host (CORE-V rule:
plans state *what*, not *how*; the Formal template carries properties as a
column under a feature, never as peer rows). A standalone invariant row that
duplicates its host's wording (`CNT_CTRL.01` vs `INIT_CLEAR.03`) is the
extraction defect to collapse. See `reference/feature-summary.md`.

### Step 4: the seam scan is its own dispatch

Merge deduplicates; it does not find what nobody saw. A fan-out worker has no
field of view containing two groups, so cross-group interactions are invisible
to every worker. Run `reference/seam-scan.md` as a **separate, fresh agent**
after merge: enumerate all C(N,2) group pairs, judge each `HAS`/`NO`, add any
missing interaction features through `add-feature`, and write
`seam_scan_report.md`. A `NO` verdict without a stated reason (no shared
signal/state) is a skipped pair, not a verdict.

### Step 5: Pass 10 — level audit (second pass, after seam scan)

The seam scan adds interaction features to the table, so the row set is not
complete until it has run. Apply the judgement test from
`reference/feature-summary.md` **again**, this time to every row the seam scan
added (and to any row its ruling left doubtful). Record rulings exactly as in
Step 3. The second pass exists because auditing a complete row set is the whole
point: a feature added after the first audit has never been judged.

## Nine-pass scan method

The order is fixed. Each pass's output is the next pass's input. Copy this checklist to track progress:

```
Feature Extraction progress:
- [ ] Pass 0: consume ramp-up analysis (when `phase4_audit.md` exists — extract features from structured analysis)
- [ ] Pass 1: spec forward-scan (each shall = one requirement)
  └─ Write: one GROUP at a time, add-feature per subfeature, validate after each GROUP
- [ ] Pass 2: RTL reverse-scan ⭐ (find RTL behaviors with no spec origin)
  └─ Write: one RTL-only behavior at a time, decompose → add-feature → validate → next
- [ ] Pass 3: ambiguity marking (can't understand = high-risk)
- [ ] Pass 4: interface contract extraction (timing/handshake/illegal combinations)
- [ ] Pass 5: archetype scan (apply checklists by DUT type, stackable)
- [ ] Pass 6: destructive questioning (how to break it)
- [ ] Pass 7: dimensional decomposition (orthogonal dimensions, no Cartesian product)
  └─ Write: for each feature, write all decomposed dimension rows before moving to the next feature
- [ ] Pass 8: hierarchy assignment (which must be verified at unit level, deferrals carry pointers)
  └─ Write: set-field per feature after deciding its level, do not batch all set-field calls
- [ ] Pass 9: tag audit (re-read every [RTL-only] tag against the three disqualifiers)
  └─ Write: set-field --req-loc per demoted row, one at a time, report the counts
- [ ] Pass 10: level audit ×2 (apply feature-summary judgement test after merge, and again after the seam scan over the rows it added; record demotions)
- [ ] 🛑 Write audit gate: Tooth 1 (no add-feature in files), Tooth 2 (validate interleaving), Tooth 3 (write_log.md)
  └─ All three must PASS before the extraction is declared complete
```

### Pass 0: Consume Ramp-Up Analysis (when available)

When `docs/ramp-up/<module_name>/phase4_audit.md` exists (produced by `ramping-up-on-legacy-rtl`), read it **before** Pass 1. This is not a bypass of Passes 1-9 — it is a head start that lets the later passes focus on what the ramp-up missed.

**What to extract from the audit document:**

1. **Read §5 — Preliminary Feature List.** Each row in this table is a candidate feature. Convert each into a vPlan row with `add-feature`:
   - `Feature_ID`: derive from the feature name using the naming convention (see §Feature ID below)
   - `Description`: the feature name from the audit
   - `Verification_Goal`: synthesized from the Verification sketch
   - `Req_Location`: `[RTL-only]` (legacy modules have no spec; if spec fragments exist, use the Spec status field)
   - `Pass_Fail`: infer from the verification sketch (assertion → `Assertion Check`, RM → `Check against RM`, etc.)

2. **Cross-reference Phase 2's Feature Candidates (verified by Phase 3 back-annotation).** For each pattern classification in `phase2_patterns.md`, check that the corner cases enumerated in the Feature Candidates column (verified by Phase 3 back-annotation in `phase3_behavior.md` §8) appear somewhere in the vPlan:
   - Each corner case that represents a distinct testable behavior → separate vPlan row (use dimensional decomposition from Pass 7)
   - A corner case that is a variant of a feature → append as `.NN` suffix on the base ID
   - A corner case that is purely a stimulus-coverage concern → annotation on the `Cov` column in Stage 3

3. **Ingest Suspected Defects (§14).** Each defect from Phase 2 (with Phase 3 verification) becomes:
   - A feature to verify the fix (`DEFECT.FIX.<name>`)
   - A corner case for the feature the defect broke (add to the `Cov` column's bin description)

4. **Ingest Design Rationale (§15).** From Phase 2 (with Phase 3 behavioral evidence): any "parameter trusted but unchecked" → a static-check feature. Any "designer-authored assertion" → formal assertion feature with paired cover. Any "this makes fragile" → a parameter-sweep or corner-case feature.

**What Pass 0 does NOT do:**

- It does not replace Pass 2 (RTL reverse-scan). The ramp-up may have missed behaviors — the RTL is still the truth.
- It does not replace the destructive questioning of Pass 6. The ramp-up's corner cases are a starting set; the four breaking questions may find more.
- It does not replace the tag audit of Pass 9. Every `[RTL-only]` must still face the three disqualifiers.

**When ramp-up output does NOT exist:** skip Pass 0 — the flow degrades to the standard nine-pass scan against the RTL and (when available) spec alone.

Scan the spec sentence by sentence. **Each "shall" (should/must) = one candidate feature.** Mechanical and auditable — you can tick them off against the spec one by one.

For each one, record: spec section number + original text. This is the floor, not the finish line.

### Pass 2: RTL reverse-scan ⭐ (biggest lever)

Read the RTL the other way around, and for each behavior **reverse-look-up its spec origin**. Rule:

> **An RTL behavior with no findable spec origin = the highest-risk feature.**
> Either the spec omitted it (add it to the spec), or the designer added it on their own (ask the designer). Both are breeding grounds for escape bugs. And Pass 1 is structurally incapable of finding it.

Concrete handles are in [reference/rtl-reverse-scan.md] (includes directly runnable grep patterns). Key points:
- Every FSM state and transition — especially transitions with no corresponding spec description
- Every `default:` / branch with no `else` — the fallback behavior is often not written into the spec
- Every `parameter` / `localparam` — defines a configuration space; every legal value must be covered
- Every error/exception path — handling of ECC errors, timeouts, illegal inputs
- Registers left uninitialized after reset — X-propagation risk

**Tag every feature found in Pass 2** (e.g. `[RTL-only]`) and confront each one during review.

#### Three things that do not earn the tag

The tag means *the spec does not describe this behavior*, and it routes the entry onto the review's high-risk list — where attention is the scarcest resource in the whole flow. Padding that list is how a real gap gets skimmed past.

This is a check on the **tag**, not on the feature. If the entry is worth a test, keep it; just record it as an ordinary feature with its spec origin, or with none.

| Disqualifier | Looks like | Why it is not a finding |
|---|---|---|
| **No way to be wrong** | `reset_i` winning inside an `always_ff`; the existence of a `wire unused = &{...}` tie-off | Guaranteed by language semantics, not by a choice the designer made. Confirming it needs a second reading of the file, not stimulus. |
| **Not this unit's behavior** | A *missing* elaboration check on a parameter relation | The failure mode lives upstream, in whatever generates the config. This unit behaves identically either way. |
| **Category error** | A parameter's legal range; a non-vacuity `cover` paired with an assertion | A range is a coverage dimension, not a behavior; a non-vacuity cover is a formal-methodology artifact. Neither could ever appear in a spec, so "the spec does not mention it" says nothing about it. |

The sharp test for the first row: **name a concrete way this could be wrong in silicon.** If the only answer is "the compiler would have to be broken", drop the tag.

Note what is *not* on this list: triviality. A short, obvious behavior can still be a real spec gap — `[RTL-only]` grades the spec's silence, not the behavior's difficulty.

Applying these while you scan is not enough, and that is not a comment on your discipline — see **Pass 9**, which is where the list gets audited as a list.

**REQUIRED TOOL:** run the Pass 2 scan with [vplan-tools]'s `scan-rtl` to get the candidate list in one pass (with slang installed, its fsm/param/uninit-q/cdc hits are slang's elaboration, not grep): `python3 $VT/vplan.py scan-rtl <rtl.sv> [--kinds=fsm,fallback,param,error,uninit-q,timing,cdc]`. It only locates — you still read the code and reverse-look-up each spec origin; land the no-origin ones with `add-feature --rtl-only` (see the vPlan table section below).

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

**Start from `scan-rtl` rather than retyping its seven classes** — that is what it is for, and it stays in sync with the CDC class the reference below does not cover. Once those seven are done, **querying the RTL further is expected work**: signal fan-out, instantiation trees, parameter value ranges, anything the seven classes miss. `rtlq` (dv-tools; MCP `rtl_*`) answers most of these in one command (`tree`, `drivers`/`loads`, `depends`, `params`, `signals`; see `$DV_TOOLS/fsdb-tool/rtlq.md`); write whatever script the rest takes. The one thing that is off-limits is **landing the results by hand-editing the vPlan** — findings go in through `add-feature --rtl-only`.

### Pass 3: ambiguity marking

Scan the spec and mark every place you **can't understand / is ambiguous / contains words like "appropriate," "reasonable," "as necessary."**

Basis: Intel did pure formal sign-off on a micro-sequencer, and **78 of 104 requirements were forced to improve because they had to be written as provable assertions**. Turn this finding around — **the place that reads as ambiguous to you now is exactly where a bug will appear later**. Mark it as a high-risk feature and list it as "needs clarification with the designer."

### Pass 4: interface contract extraction

For every port/interface, extract the **contracts** the spec usually doesn't write:
- Timing contracts (valid→ready within N cycles, pulse width, setup/hold relationships)
- Handshake rules (who goes first, whether back-to-back is allowed, whether stalling is allowed)
- **Illegal combinations** (which input combinations should never occur — the spec only writes "how it's used normally," not "what happens when the rules are violated")

Contracts often hide in RTL comments. Example (from the real module `l2_evict_manager`): a port comment says "pulse on IDLE→non-IDLE transition, 2-3 cycles earlier than AC snoop" — that is a timing-contract feature, and it may not be in the spec at all.

### Pass 5: archetype scan (stackable)

Apply a specialized checklist by DUT type. **Real modules are often hybrids** (one DMA is simultaneously storage + bus + FSM), so the checklists **stack** — one module may need several applied at once.

| DUT characteristic | reference |
|---|---|
| Datapath / compute / ECC / pipeline | [reference/archetype-datapath.md] |
| Control / arbitration / FSM / scheduling | [reference/archetype-control-arbiter.md] |
| Storage / cache / FIFO / DMA / coherency | [reference/archetype-memory-cache.md] |
| Bus / protocol interface (AXI/ACE/AHB…) | [reference/archetype-bus-protocol.md] |
| Reset / reset domains / multiple reset sources | [reference/archetype-reset.md] |
| Multiple clock domains / CDC | [reference/archetype-cdc.md] |

Decide which categories the module belongs to and apply each one. A generic checklist is useless; depth comes from domain-specific checklists. Each archetype ends with an "engineering case reference" attaching verified DVCon engineering papers and copy-ready SVA/check items.

### Pass 6: destructive questioning (the most often skipped, the most valuable)

Engineers are used to verifying normal functionality and need to be pushed to think "maliciously" about how to break their own design. For every feature, force these four questions:

1. **Under what conditions is this module's output wrong but no error is raised** (silent corruption)?
2. **What happens when two individually legal operations arrive at the same time** (concurrency/race)?
3. **What happens when the upstream never gives ready / the downstream backpressures forever** (starvation/deadlock/backpressure)?
4. **What happens on reset during operation** (reset-in-flight)?

Every "what happens" you can't answer clearly is a feature.

### Pass 7: dimensional decomposition (orthogonal dimensions, no Cartesian product)

Split each feature into **mutually independent dimensions**, and do **not** enumerate the cross combinations of those dimensions.

Basis (the empirical ADDI case from OpenHW core-v-verif): an add-immediate instruction would take O(16) magnitude to exhaust — infeasible. It was ultimately split into three vPlan rows — register-number space / source-data space / destination-data space — with a cross added only where **genuinely needed** (e.g. `cross_rs1_immi_value`).

Rules:
- Cover along dimensions independently (traverse all of rs1, traverse all of rd, flip each bit of the immediate)
- A cross is added **deliberately**, not as default exhaustion
- One vPlan entry ≈ one proposition that can independently be judged pass/fail. Needs multiple unrelated pass/fails → should split; multiple sharing the same coverpoint and covered by the same test → should merge.

**Granularity floor — one row = one *behavior contract*, not one *operation variant*.**
A single behavior domain's operation variants (increment / decrement / clear / reset on a counter;
read-full / read-entry / write flows on an FSM; per-way-group storage on an array) are **dimensions of one
feature**, not independent rows. They belong in the feature's `Sub_Feature` variants (`.NN`) or in the
`Verification_Goal` decomposition list — the ADDI paradigm splits *register space / data space / destination
space* (three rows), it does not split "add rd,rs1,imm" vs "add rd,rs2,imm" into separate rows. Symptom of the
violation: a base group with 4-5 rows where every row shares the same covergroup stem and the same sampled
signals (e.g. `PENDING_COUNTER.01-.05` all on one counter array). 40 base groups averaging 3.8 rows with nine
5-row groups is over-decomposition; collapse variants that one test would cover together (the merge criterion
from Stage 1).

### Pass 8: hierarchy-assignment decision

For each feature, decide: **must be verified to completion at the unit level**, or defer upward.

Basis (Freescale DVCon India 2014): the unique asset of the unit level is **maximum controllability** — the BFM drives the interface directly, so you can construct whatever you want. Any scenario that "can only be constructed at this level" (error injection, protocol violation, obscure FSM transitions, FIFO full/empty boundaries), if missed at the unit level, can **never be recovered**, because the SoC level simply has no means to construct it.

- **Must be unit-level**: things that need high controllability/observability to construct
- **Defer upward**: things exposed only by real interconnect / concurrency / software participation (cross-IP races, CDC at real frequencies)
- **A deferral must carry a pointer**: every "this isn't my job" must state, in the vPlan, the vPlan that takes it over. A place with no pointer is an inter-level gap. (Real practice: see the "Missing Coverage" column of the OpenHW RV32I vPlan: `Refer to the debug vplan for ebreak...`)

### Pass 9: tag audit

Go back over **every** row you tagged `[RTL-only]` and apply the three disqualifiers from
Pass 2 to it, one row at a time. Demote the ones that fail: clear the tag with
`set-field --req-loc <origin or an empty string>`, keeping the feature itself.

Deliverable — report both numbers and the demotions:

```
Pass 9 tag audit: <T> tagged -> <K> kept, <D> demoted
  <MOD>.<GRP>.<SOME_SYNC_RESET>.01   no way to be wrong  (reset_i winning inside an always_ff)
  <MOD>.<GRP>.<SOME_PARAM_RANGE>.01  category error      (a parameter's legal range is a coverage dimension)
  ...
```

**This pass exists because the criteria alone did not work.** In a production run the three
disqualifiers were already written, precisely, in Pass 2 — and the extraction still shipped
five tags that failed them, three of which were *word-for-word the examples in the
disqualifier table*: two `reset_i`-inside-`always_ff` rows and one `wire unused` tie-off. The
criteria were not unclear and the agent was not careless. There was simply no moment in the
method at which anyone was asked to apply them, and a rule with no execution moment is a
rule that does not run. Auditing is a different cognitive act from generating; it does not
happen as a side effect of generating well.

Do not skip this pass because Pass 2 "already thought about it". Pass 2 decides what to tag
while looking at RTL; Pass 9 decides what to keep while looking at the tag list. The second
reading is the one that catches the reflex.

### Pass 10: spec gap resolution

`[RTL-only]` is a **temporary state, not a terminal one.** Pass 9 decided which tags were
correctly applied. Pass 10 decides what happens to the ones that survived — because a tag
that survives to sign-off means the plan was signed off containing rows that answer to no
document.

The industry rule this enforces is stated flatly by OpenHW's core-v-verif planning guide:

> *Every item in a Verification Plan must be attributed to one or more of these sources*
> — standards documents, micro-architecture specifications, user manuals.

The RTL is **not** on that list, and its absence is deliberate. Verilab's workshop makes the
same point from the other end: the exception cases a plan must cover — soft reset, protocol
errors, FIFO full — are annotated **"Must be in design spec!"**, and for unsupported cases,
"spec must say what is unsupported". Neither says *don't verify it*. Both say *the document
has to catch up first*.

Pass 2 already stated the correct disposition — "either the spec omitted it (add it to the
spec), or the designer added it on their own (ask the designer)". **This pass is the moment
at which that sentence is executed**, for the same reason Pass 9 exists: a rule with no
execution moment is a rule that does not run.

Take the `<K>` rows Pass 9 kept, one at a time, and drive each to one of three terminal
states:

| State | Meaning | What you write |
|---|---|---|
| **S — spec request** | The behaviour is real and intended; the document is missing it | An entry in `spec_gap.md` with proposed wording, and the row's `Req_Location` set to the pending section id |
| **D — deleted** | The designer confirms it is vestigial, unreachable, or not intended | Remove the row. Record who confirmed it and when |
| **R — retained, unresolved** | Cannot be settled inside this extraction (designer unavailable, decision escalated) | Keep the `[RTL-only]` tag and name the blocker |

**`R` is the only state that may carry `[RTL-only]` past this pass, and every `R` must name
a person and a question.** "Needs more investigation" is not a blocker; it is an unstarted
one.

The S/D/R disposition here is separate from — and runs before — the **Pass 10 level audit**
(Step 3 / Step 5): level audit judges *whether a row is a feature at all* (keep / delete /
move to Cov / merge, including the internal-invariant test); spec gap resolution judges
*what document a surviving RTL-only row answers to*. Run both: spec gap resolution first (it
settles the RTL-only rows), then level audit over the complete row set.

**Deliverable — `spec_gap.md`, one section per `S` row** (the first draft of the missing
unit-level spec):

```
## <FEATURE_ID>
- RTL evidence: <file>:<line> — <what the code does>
- Proposed spec wording: <one or two sentences a designer can paste into the document>
- Addressed to: <role or name>
- Status: proposed | accepted | rejected
```

plus the S/D/R counts, which must balance:

```
Pass 10 spec gap resolution: <K> kept -> <S> spec request / <D> deleted / <R> unresolved
  Unresolved (each must name a blocker):
    <MOD>.<GRP>.<ITEM>.01   awaiting <who> on the exact question
```

`S + D + R` must equal `<K>` from Pass 9. A row that reached no state was not processed, and
the extraction is not complete.

**When the spec does not exist at all** (legacy RTL, the case in [ramping-up-on-legacy-rtl]),
every surviving row is an `S`, and `spec_gap.md` **is** the first draft of that module's
spec — a deliverable of real value on its own, and the reason this pass is worth running even
when there is no document to update.

## Feature ID (traceability primary key)

**Assign a stable, unique Feature_ID to each feature.** This is the bedrock of cross-stage consistency checking — the ID is the row key of the traceability matrix, the source of coverage naming, and the binding key for HVP measures. Without it, the per-stage artifacts of method/coverage/TB/HVP cannot be mechanically related (see [auditing-vplan-traceability]).

Format: `<MOD>.<GROUP>.<ITEM>[.<NN>]`. The MOD segment uses uppercase letters and digits only; GROUP, ITEM and NN also allow underscores (aligned with the lint's `FEATURE_ID_RE`).

**What each segment *means* is the part that has to be fixed in advance.** The format alone
constrains nothing: independent extractors will all satisfy it and still produce four
mutually unsortable schemes, because each one silently picks a different meaning for the
same slot.

| Segment | What it holds | The failure that follows from getting it wrong |
|---|---|---|
| `MOD` | **The unit under verification — one value for the entire plan.** Not the submodule a feature happens to live in. | A second `MOD` prefix means either two units are being planned in one table, or extraction drifted outside the unit boundary. Both are scope errors; the prefix is where they surface first. `mixed-module-prefix` fires on it. |
| `GROUP` | A partition of this unit's behaviour, **every value drawn from one axis**. | Mixing axes makes the prefix sort into nothing and hides duplicates from a merge — two agents describing one behaviour file it under a structural group and a functional group and never collide. |
| `ITEM` | The specific behaviour. | Two different behaviours distinguished only by a trailing number instead of by name (see `NN`). |
| `NN` | **Variants of one feature sharing a base ID** — chiefly a check and its paired cover, and the products of Pass 7's dimensional decomposition. | It is not a running serial number over the plan. Two unrelated features numbered `.01`/`.02` off one base collapse into one feature at every stage that groups by base ID — starting with `check-without-cover`. |

**Pick the `GROUP` axis once, write it down in the extraction's return value, and do not
mix.** Any axis can carry a plan — how the design is built, what it does, what phase of its
life it is in. What cannot carry a plan is choosing per feature. The test, applied to the
finished group list with the IDs stripped off: *can you say in one sentence what
distinguishes one group from the next?* If some groups name parts of the design and others
name things the design does, the answer is no and you have two axes.

Counting is the tell that this has gone wrong quietly: a plan whose `.NN` rows are a mix of
cover-pairs and serial numbers cannot report how many features it contains, because nobody
can say which rows are one feature in two rows and which are two features.

Three rules:
- **Stable**: once assigned, the ID does not change with spec wording; if a feature is deleted, its ID retires and is not reused.
- **Methodology-agnostic**: the formal and sim entries of the same feature **share the same Feature_ID** (see [assigning-verification-method]).
- **Derives coverage names**: the covergroup name carries the `<mod>_<group>` prefix, making ID→coverage visually inspectable and lint-checkable (see [planning-coverage-model]).

## vPlan column schema (authoritative definition)

**This is the single column definition for the whole flow; all six stages share one table, aligned column-by-column with the lint contract of `auditing-vplan-traceability`.** The table lives in a persistent `.db` whose columns are fixed by the schema — there is no header to mistype; `import-csv` is the only place a CSV header enters, and it refuses one that is not exactly this schema. Each stage fills only its own few columns and adds no new column names. The value lists below are asserted equal to [vplan-tools]'s schema by its test suite, so they are current by construction — `Coverage_Method`, `Test_Type`, and `Pass_Fail` are matched **case-sensitively**, the rest case-insensitively.

| Column name | Fill stage | Values |
|---|---|---|
| `Feature_ID` | 1 | `<MOD>.<GROUP>.<ITEM>[.<NN>]` (see above, stable primary key) |
| `Req_Location` | 1 | document + **section number** |
| `Spec_Hash` | 1 | the spec's git hash (**a separate column**, not stuffed into Req_Location) |
| `Feature` | 1 | free text — **should** name the GROUP segment from Feature_ID, e.g. `"Read Operations (RD)"`. The lint fires `missing-sub-feature` if Feature is set but Sub_Feature is empty on a row with ≥3 ID segments. |
| `Sub_Feature` | 1 | free text — **should** name the ITEM + its description, e.g. `"READ_FULL_ITERATION - multi-cycle row iteration"`. Together with `Feature`, this column pair reflects the hierarchy that `Feature_ID` already encodes. |
| `Description` | 1 | free text |
| `Verification_Goal` | 1 | what must be generated/checked/covered |
| `Pass_Fail` | 1 | `Self-Checking` `Signature Check` `Check against RM` `Assertion Check` `Other` |
| `Test_Type` | 2 | `Directed Self-Checking` `Directed Non-Self-Checking` `Constrained-Random` `ENV capability not specific test` `Other` |
| `Method` | 2 | `sim` `formal` `static` `emulation` `env` |
| `Level` | 2 | `unit` `block` `defer` `soc` `subsystem` |
| `Priority` | 2 | `basic` `interactive` `secondary` — `basic` is the RTL2 regression gate; the lint rejects `basic` combined with a deferred `Level` |
| `Coverage_Method` | 2 | `Testcase` `Functional Coverage` `Assertion Coverage` `Code Coverage` `N/A` |
| `Link_to_Coverage` | 3 | full path name of covergroup/SVA (see [planning-coverage-model] naming convention) |
| `Cov` | 3 | describe the coverage elements: covergroup/coverpoint/bins/sampled-signals/property names |
| `Missing_Coverage` | 2 | deferral pointer (`Refer to <name> vplan for ...`) |
| `FV_Type` | 3 | `assertion` `cover` `assumption` `check` `cover statement` `observation` `observation coverage` (formal entries only) |
| `Gen` | 4 | describe stimulus generation: directed/constrained-random/error-injection/BFM-driven/formal-assumption |
| `Chk` | 4 | describe the checker/detection mechanism: scoreboard/RM compare/SVA assertion/self-checking/signature check |
| `TB_Component` | 4 | the TB component that produces/checks this feature (see [designing-tb-architecture]) |

At the extraction stage (Stage 1), first build the table and fill the stage-1 columns; later stages add columns in place, not by starting a new table. Consistency can be self-checked at any time with `python3 $VT/vplan.py validate <this-plan.db>` (see [auditing-vplan-traceability]).

**REQUIRED TOOL:** build the table with [vplan-tools] — do not hand-edit the vPlan: `python3 $VT/vplan.py init vplan.db` creates the authoritative empty table; land each feature with `python3 $VT/vplan.py add-feature vplan.db --id=<FID> --req-loc=<origin> --desc=<...> [...]` (add `--rtl-only` for entries with no spec origin). Validation happens at write time — Feature_ID format and duplicates are caught on the spot.

**Never hand-write the table.** Every change goes through `vplan.py` — as a direct command, never through a /tmp script or batch file. — no `Write`/`Edit` on the `.db`, no `sqlite3`/`import csv`/pandas/`awk`/`sed`, bulk included (put the loop *around* `add-feature`: extraction produces dozens of rows, and that is an argument for scripting the *invocation*, never for writing the file yourself). Read it with `query --json`. A hand-written pass is caught by the content digest at the next `validate` (`external-write` ERROR) — see [vplan-tools] for the full rule.

### Incremental write discipline — mechanically enforced

**Prose rules failed.** The previous version of this section said "one feature at a time" in prose, and the next invocation still collected everything into a tmp script and ran it once. Prose has no execution moment. What follows are three mechanical teeth — each independently auditable, any one failing rejects the extraction at the gate.

---

#### Tooth 1: No vplan.py write command may appear in a written file

**You may not Write or Edit any file whose content contains `vplan.py add-feature`, `vplan.py set-field`, `vplan.py delete-feature`, `vplan.py rename-id`, or `vplan.py merge`.**

This kills the tmp-script pattern at its root. The batch workflow is: write all vplan.py calls into `/tmp/gen_features.sh`, then `bash /tmp/gen_features.sh`. If no vplan.py write command can appear in any file on disk, the only way to call it is as a direct Bash command — one invocation at a time, each one a deliberate act with per-command validation on write.

This does NOT restrict:
- Direct Bash commands: `python3 $VT/vplan.py add-feature vplan.db --id=...` is fine — each one is a separate invocation
- Shell loops: `for id in A B C; do python3 $VT/vplan.py add-feature ... --id=$id ...; done` is fine — each iteration is still a separate invocation with independent validation
- `query`, `validate`, `columns`, `explain`, `stats`, `stage-columns`: read-only commands are never restricted

A transcript audit catches violations mechanically:
```bash
jq 'select(.tool == "Write" or .tool == "Edit") | select(.input.content | contains("vplan.py"))' transcript.jsonl
```
Any hits = gate failure. No exceptions, no "just this once."

#### Tooth 2: `validate` after every GROUP — maximum 20 `add-feature` calls between validations

After writing the last subfeature row of a GROUP, you MUST run `validate` and report its exit code and error count BEFORE writing the first row of the next GROUP. This creates an interleaved transcript pattern that is mechanically distinguishable from batching:

```
# ✅ CORRECT — validate between groups:
add-feature MOD.GRP1.ITEM_A ...
add-feature MOD.GRP1.ITEM_B ...
validate vplan.db          # ← GRP1 closed, errors caught here
add-feature MOD.GRP2.ITEM_A ...
validate vplan.db          # ← GRP2 closed

# ❌ REJECTED — different GROUP, no validate between:
add-feature MOD.GRP1.ITEM_A ...
add-feature MOD.GRP2.ITEM_A ...  # ← GROUP changed, no validate
add-feature MOD.GRP3.ITEM_A ...
validate vplan.db               # ← all validates piled at the end
```

**Hard limit: no more than 20 `add-feature` calls may appear without an intervening `validate` or `query --json` call.** Twenty is enough for the largest single feature's subfeatures after dimensional decomposition; it is never enough for a whole plan. A run of 21+ uninterrupted `add-feature` calls = gate failure.

#### Tooth 3: `write_log.md` — mandatory deliverable artifact

Produce a `write_log.md` file in the working directory alongside the vPlan `.db`. After EACH group is written and validated, append one entry:

```markdown
## GROUP: <NAME>
- Rows: <N>
- Validate: <PASS or FAIL with N errors>
- Summary: <one sentence describing what this group covers>
```

Before returning the extraction, verify the log against the table:
```bash
LOG_GROUPS=$(grep -c '^## GROUP:' write_log.md)
DB_GROUPS=$(python3 $VT/vplan.py query vplan.db --json | jq -r '.[].Feature_ID' | cut -d. -f2 | sort -u | wc -l)
if [ "$LOG_GROUPS" -ne "$DB_GROUPS" ]; then
  echo "GATE FAILURE: write_log.md has $LOG_GROUPS groups but vPlan has $DB_GROUPS groups"
fi
```

**A mismatch is a gate failure.** The write_log is not optional documentation — it is the evidence that Tooth 2 was followed. A missing write_log or a count mismatch means the extraction is rejected.

---

#### Why prose failed and this won't

| Prose rule (v1) | Why it was ignored | Mechanical tooth (v2) | Why it can't be |
|---|---|---|---|
| "One feature at a time" | No way to tell from the output whether it was followed | Tooth 2: max 20 `add-feature` between `validate` | The transcript pattern is binary — interleaved or batched |
| "Do not collect into a tmp script" | Writing a script is the path of least resistance | Tooth 1: `add-feature` banned from file content | The Write tool is the only way to persist a script |
| "Review after each feature" | Review is invisible — no artifact proves it happened | Tooth 3: `write_log.md` with per-group validate results | The log is a delivered file; its absence is a missing artifact |

**Discovery may be batched; writing is incremental.** An agent may run Pass 2 and find 15 RTL-only behaviors in one scan. That is fine for *finding*. But the *writing* phase processes them one at a time, with validate between each, and each one appends to the write_log.

**The merge (Step 2) follows the same three teeth.** No vplan.py write commands in files; validate between merged groups; write_log entries for each.

### Write audit — self-check before returning

**Before returning the extraction deliverable, run these three checks.** Any one failing means the extraction is incomplete and must not proceed to the next stage.

#### Check Tooth 1: no vplan.py write command persisted to disk

```bash
# Search the transcript for Write/Edit tool calls whose content contains vplan.py write commands.
# In the current session, check whether any written file contains vplan.py calls:
grep -rlE 'vplan\.py (add-feature|set-field|delete-feature|rename-id|merge)' /tmp/ 2>/dev/null
grep -rlE 'vplan\.py (add-feature|set-field|delete-feature|rename-id|merge)' . 2>/dev/null --include='*.sh' --include='*.bash'
# Any output = Tooth 1 violation. Delete the offending file and re-do those rows as direct Bash commands.
echo "Tooth 1: $(grep -rlE 'vplan\.py (add-feature|set-field|delete-feature|rename-id|merge)' /tmp/ . --include='*.sh' --include='*.bash' 2>/dev/null | wc -l) violating files (must be 0)"
```

#### Check Tooth 2: validate interleaving

```bash
# Count unique GROUP values in the vPlan
GROUPS=$(python3 $VT/vplan.py query vplan.db --json | jq -r '.[].Feature_ID' | cut -d. -f2 | sort -u)
N_GROUPS=$(echo "$GROUPS" | wc -l)
echo "Tooth 2: vPlan has $N_GROUPS unique GROUPs: $(echo "$GROUPS" | tr '\n' ' ')"
echo "Manual check required: review the transcript and confirm:"
echo "  - No run of >20 consecutive add-feature calls without a validate or query between them"
echo "  - A validate call appears between each GROUP boundary"
```

#### Check Tooth 3: write_log.md consistency

```bash
if [ ! -f write_log.md ]; then
  echo "GATE FAILURE (Tooth 3): write_log.md is missing"
else
  LOG_GROUPS=$(grep -c '^## GROUP:' write_log.md)
  DB_GROUPS=$(python3 $VT/vplan.py query vplan.db --json | jq -r '.[].Feature_ID' | cut -d. -f2 | sort -u | wc -l)
  if [ "$LOG_GROUPS" -ne "$DB_GROUPS" ]; then
    echo "GATE FAILURE (Tooth 3): write_log.md has $LOG_GROUPS groups but vPlan has $DB_GROUPS groups"
  else
    echo "Tooth 3: PASS — write_log.md has $LOG_GROUPS groups, vPlan has $DB_GROUPS groups"
  fi
fi
```

**Report the three checks explicitly in your return value:**
```
Write audit:
  Tooth 1 (no add-feature in files): PASS
  Tooth 2 (validate interleaving):   PASS — N groups, all validate calls interleaved
  Tooth 3 (write_log.md):            PASS — N groups match
```
If any check fails, fix it before returning. The extraction is not done until all three pass.

### Two mandatory rules

- **Attribution**: every feature must have an origin (document + section + **git hash**). The hash's purpose is that when the spec changes, the diff immediately points out which entries must be re-reviewed. An entry with no findable origin: either the spec omitted it, or it was imagined — both must be explicitly resolved.
- **What not how**: write only what to verify. Method belongs to [designing-tb-architecture].
- **vPlan 自由文本列用中文**：`Feature` / `Sub_Feature` / `Description` / `Verification_Goal`
  从 Stage 1 起直接用中文撰写（见 `reference/feature-summary.md` 的中文条目模板）。
  枚举列保持英文。RTL 标识符词法（`_q`/`_ff`/`always_comb` 等）在 lint 的
  `impl-detail-lang` 检查中不随翻译变化，仍会触发——写中文描述时若包含实现细节
  词法，同样被判为实现细节。

## Completeness self-check

Use coverage asymmetry to infer extraction quality (Doulos):
- Code coverage 100% / functional coverage 50% → feature definitions are too coarse, **Pass 7 wasn't done enough**
- Code coverage 50% / functional coverage 100% → the coverage model has blind spots, **Pass 2 wasn't done enough**

(There is no coverage data at the extraction stage; this self-check is used for a look-back after regression, and also to ask yourself "which imbalance is my extraction leaning toward.")

## Common Mistakes

| Mistake | Why It Is Catastrophic | Gate check |
|---|---|---|
| Skipping reference files | The #1 root cause of rework. Every agent must read its own references (not inherit them from the orchestrator). An agent given "go run the datapath checklist" without reading `archetype-datapath.md` lacks the checklist items, reverse-scan hints, and engineering case references it needs. | Verify each agent's transcript shows Read calls on `rtl-reverse-scan.md` + `feature-summary.md` + its assigned archetype file(s) *before* the first `add-feature`; verify no agent read archetype files outside its assigned domain(s) |
| Orchestrator pre-reading all references and relaying summaries to agents | The orchestrator holds the knowledge, the agent guesses. The agent cannot extract from a checklist it has never seen — it can only approximate what the checklist *might* say. Depth is lost. | No transcript workaround — this is prevented by the Agent reading discipline section above. The orchestrator MUST NOT summarize reference content to agents. |
| An agent reading archetype files outside its assigned domain | Context pollution. A CDC agent reading `archetype-datapath.md` wastes tokens on ECC checklists irrelevant to its task, and the irrelevant material crowds out the CDC-specific depth. | Verify each agent's transcript: archetype files read must be a subset of the scout's classification for the design |
| Collecting all features into a tmp script and running once | Each feature gets no individual quality review. Subfeatures are mechanically enumerated rather than thoughtfully decomposed. A bad Feature_ID discovered at the end means all rows need rework. | **Tooth 1**: `jq` on transcript for `add-feature` in Write/Edit content. Any hit = gate failure |
| Running >20 `add-feature` calls without an intervening `validate` | The transcript shows all writes then all validates — indistinguishable from batch generation. Errors accumulate silently across groups. | **Tooth 2**: count max consecutive `add-feature` calls without `validate`/`query` between them. >20 = gate failure |
| Missing or mismatched `write_log.md` | No evidence that each GROUP was reviewed after writing. The vPlan `.db` alone cannot prove incremental construction. | **Tooth 3**: `LOG_GROUPS` must equal `DB_GROUPS`. Missing file or mismatch = gate failure |
| Writing `Feature`/`Sub_Feature` as mechanical labels | These two columns are the merge key and the human-facing description. A `Sub_Feature` that just repeats the ITEM name (e.g. `"READ_FULL_ITERATION"`) tells the merge agent nothing about what the behavior is. Write a description: `"READ_FULL_ITERATION - multi-cycle row iteration with auto-precharge"`. | Reviewer spot-checks: pick 3 random rows, verify Sub_Feature contains a description, not just the ITEM name |
| Writing raw FSM/register mechanics as features | The feature list fills with implementation details the downstream TB cannot construct or observe — the exact overload that drowns real gaps. Includes **internal invariants stated as standalone features** (counter no-wrap, equality-compare termination, scan stride, storage layout, parameter formulas): these are *fundamentals supporting a host feature*, merged into the host's `Cov`, never peer rows. A standalone invariant that restates its host's behavior is the same defect. | Run Pass 10; every row must pass the `feature-summary.md` judgement test **including the internal-invariant test** (does it back an externally observable contract, or is it the contract? back → merge into host). The `impl-detail-lang` WARN flags suspicious lexemes automatically |
| No cross-group features after a fan-out | Every worker verified its own group; the interactions between groups were verified by nobody | Run the seam scan (Step 4, after the first Pass 10); `validate --seams=` proves every C(N,2) pair has a verdict, and the second Pass 10 audits the interaction rows it added |

## Next step

Feature extraction done → [assigning-verification-method] (decide sim/formal + hierarchy) → [planning-coverage-model] (bind covergroup/SVA). For the overall orchestration see [verification-planning].
