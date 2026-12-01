---
name: writing-coverage-code
description: Use when turning a lint-clean vPlan into compilable coverage code — writing covergroup/coverpoint or SVA code from a vPlan, instantiating a planned coverage model as real SystemVerilog, or filling coverage skeletons with real sampled signals/bins/antecedent-consequent from the DUT RTL.
---

# Writing Coverage Code

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the domain knowledge, tool references, worked examples, and methodology guides that this skill depends on. Proceeding without this knowledge will produce incorrect outputs that fail downstream validation.

**Gate check:** Before you dispatch a single subagent or write a single line of output, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/covergroup-mechanics.md` | Covergroup/coverpoint/bin syntax and structure — producing SV that fails elaboration with undeclared-type or illegal-bin errors |
| `reference/bins-and-closure.md` | Bin design strategies and coverage closure techniques — creating bins that never fill or fill trivially, wasting regression cycles |
| `reference/cross-coverage.md` | Cross-coverage patterns and pitfalls — triggering exponential cross-product explosion that crashes the simulator |
| `reference/sampling-and-selfcheck.md` | Sample timing and self-check integration rules — sampling in the wrong delta cycle, producing false green or false red coverage |
| `reference/sva-essentials.md` | SVA syntax essentials — writing assertions with vacuous passes or wrong clocking that silently report green |
| `reference/sva-patterns-cookbook.md` | Ready-to-use SVA patterns — hand-authoring broken handshake/FIFO/arbiter assertions instead of adapting proven templates |
| `reference/formal-coverage.md` | Formal coverage specifics (cover property vs assert property) — missing vacuity checks and paired covers that leave safety invariants witnessed but unproven |
| `reference/wiring-and-tools.md` | Tool integration, include paths, compilation — coverage code that elaborates in isolation but fails to bind into the testbench |
| `reference/anti-patterns.md` | Common mistakes and how to avoid them — repeating every known failure mode because you never saw the catalog |

---

Turn a lint-clean vPlan into targeted, compilable coverage code (covergroups + SVA). The generator emits correctly named, correctly grouped skeletons with `/*TODO*/` placeholders; a dispatched agent fills the placeholders from the DUT RTL; the controller validates. All thick knowledge lives in `reference/` — this file is only the workflow. Emitted names derive verbatim from the vPlan `Link_to_Coverage`, so they must round-trip to the Stage-6 HVP `source=` untouched.

## Workflow

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect outputs caused by skipping reference material are caught at review gates and require full rework.

### 1. Precondition
Run `python3 $VT/vplan.py validate <db>`; require **exit 0** and **naming-closure = zero** (every coverage name resolves). Confirm the DUT RTL path is known and readable. If validation is not clean or the coverage naming is unresolved, stop and return to **[planning-coverage-model]** — do not generate code from a dirty plan.

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

**This stage writes `.sv`, never the vPlan.** Filling skeletons and editing coverage code is exactly your job; the vPlan store is read-only to you. If a coverage name has to change, that is a [planning-coverage-model] decision applied with `vplan.py set-field --link-to-coverage`, because the name is the vPlan↔coverage binding and rewriting one side of it by hand breaks the mapping silently. Never open the vPlan in `Write`/`Edit` or patch it with `sqlite3`/a CSV script; read it with `query --fields`/`--json` (see [vplan-tools]).

### 2. Generate
Run `python3 $VT/vplan.py gen-cov <db> --out cov/`. Record the printed summary counts — `<C> covergroups / <P> coverpoints / <K> SVA properties / <S> skipped(N/A)`. These counts are the acceptance target for step 4.

For a large plan you intend to fill **in parallel**, add `--split`: each covergroup becomes `cov/cg/<name>.svh`, each SVA group `cov/sva/<GROUP>.svh`, and the two top files `` `include `` them. Fragments are disjoint files, so parallel fill agents never write the same file, and the "merge" is `` `include `` at compile time — no merge step. The summary then also prints `[split: <C> cg + <G> sva fragments]`.

### 3. Fill (dispatched, **haiku** by default)
Dispatch a subagent that reads the DUT RTL and replaces each `/*TODO*/` with the real sampled signal / bins / antecedent–consequent / clock, guided by the matching `reference/` prototype (the placeholder text names its section). The agent **MUST NOT rename** any covergroup, coverpoint, or property — names bind the HVP and are load-bearing. It edits only the placeholder bodies.

**Parallel fan-out (large plans, after `--split`).** Spread the fill across **a few agents, each owning a disjoint subset of fragment files** — one agent takes several `cg/*.svh` / `sva/*.svh`. Do **not** spawn one agent per fragment: that multiplies dispatch overhead and makes each agent re-read the same RTL. Group fragments by locality (e.g. one agent for all write-buffer coverage+SVA, one for the FSM/control SVA) so each agent reads one coherent slice of the RTL once. Disjoint files ⇒ zero concurrent-write conflict and **no merge step** — the shells already `` `include `` every fragment.

**Model adequacy.** A cheap model fills signal wiring and simple temporal SVA (handshake / valid-stable / reset-witness) reliably from the scaffolding; it is less reliable on complex `bins` relationships and defect-probe assertions. Do **not** compensate by listing SV legality rules in the fill prompt — that knowledge is never complete, goes stale, and can be flat wrong (a hand-written rule will sooner or later contradict what the elaborator actually accepts). Let the fill write its best attempt; the compile gate in step 4 produces the authoritative, per-line rule. Escalate only clusters that keep failing after a fix round. A green self-report is not evidence of valid SV.

**Cover is not a proof.** A safety-class invariant (onehot / reset / illegal-state) whose vPlan row marks only `cover` emits a lone `cover property` — that witnesses the scenario is *reachable*, it does **not** prove the invariant holds on every trace. When filling such a skeleton, flag it and add the paired `assert property` if the invariant warrants a proof (see `reference/formal-coverage.md` §Vacuity & paired cover).

### 4. Merge, then compile-fix (post-merge convergence loop)
Fill output is **not** the deliverable until the *merged* coverage elaborates. **Repair happens after the merge, against the merged whole — never patch a fragment in isolation before it is merged.** This loop is the core of orchestrating the fan-out; the controller runs it:

1. **Merge.** Combine the filled fragments into the coverage under test. With `--split` the top shells `` `include `` every fragment, so merging = writing/refreshing the two top files that pull all fragments together (monolithic: the two files are already the merged whole). This is the "merge coverage" milestone — everything below acts on the merged result.
2. **Compile the merged whole.** Elaborate the merged top with the project's SV compiler/linter (for `--split`, add `+incdir+<out>` so the `` `include ``s resolve) and capture diagnostics as `file:line: message`. Run it **yourself** — a subagent's "syntax OK" / "balanced braces" is not evidence of valid SV, and hand review both misses real errors and over-flags rules the elaborator accepts.
3. **Fix from the merged compile (feedback loop).** Group the merged-compile diagnostics by the fragment file each points into. For each fragment with errors, dispatch a fix subagent given exactly: that one fragment, its **verbatim compiler diagnostics**, and the `reference/` section its placeholder named. It edits only that fragment; the merge (`` `include ``) is untouched, so disjoint fixers run in parallel without conflict. Two diagnostic classes need different handling:
   - **Illegal construct** → the elaborator rejects the SV itself. **The diagnostic is the specification**: give the fixer the verbatim message + line and let it consult `reference/` for the legal construct. Do not pre-load the fixer with rule lists — the compiler already states the rule precisely, for that exact line, and is authoritative where a hand-written rule is not.
   - **Undeclared identifier** → the name is not in scope *there* — either the fill referenced a DUT signal the surrounding scope does not carry (add it to the sampling interface / port list), or the signal genuinely does not exist in the DUT. Check the RTL before concluding which; do **not** invent a signal, and do not assume absence from a mock harness proves absence from the DUT.
4. **Re-merge, re-compile.** Repeat 2–3 on the merged whole until the elaborator reports **zero errors**. Feed each fixer the *current* diagnostics, not the first round's.
5. **Reconcile.** One **read-only** agent audits cross-fragment consistency — the same DUT net named identically across fragments, and each covergroup's `sample()` signature matching the signals its coverpoints use. This is the merge agent's real job: audit, not splice.

If no elaborator is available at all, hand-read each filled block for step 2 — but treat that as a weaker gate.

### 5. Accept & deliver (controller — never trust self-reports)
- **Name round-trip:** every emitted covergroup/coverpoint/property name still matches a vPlan `Link_to_Coverage` — zero drift, zero orphans. Coverpoints keep the Link point token verbatim (`cp_<x>`); an SVA property is `p_<cg_stem>_<x>` from Link point `cp_<x>` under covergroup `<cg>`, where `<cg_stem>` is `<cg>` minus the trailing `_cg` (e.g. `...mshr_fsm_cg.cp_illegal_state` → `p_mshr_fsm_illegal_state`). Round-trip a property by stripping `p_<cg_stem>_` and re-matching `cp_<x>` under `<cg>`.
- **TODO residue = zero** and **counts hold:** `grep -Rc "TODO" cov/` returns `0`; coverpoint/property counts equal the step-2 summary.

Deliverable: an **elaborated** `<pkg>_cov_pkg.sv` + `<mod>_sva.sv` (plus `cg/` + `sva/` fragments under `--split`), every name already matching the Stage-6 HVP `source=`. Hand off for bind into the testbench (see `reference/wiring-and-tools.md`).

## Sub-skill / tool index

| Resource | Purpose |
|---|---|
| [`$VT/vplan.py gen-cov`](../vplan-tools/vplan.py) | Deterministic generator: vPlan CSV → covergroup/SVA `.sv` skeletons with `/*TODO*/` placeholders |
| [`reference/covergroup-mechanics.md`](reference/covergroup-mechanics.md) | Coverpoints, bins, transition/wildcard/illegal/ignore bins, options, sampling (IEEE 1800 §19) |
| [`reference/cross-coverage.md`](reference/cross-coverage.md) | `cross`, `binsof`/`intersect`, selective cross, controlling explosion |
| [`reference/sampling-and-selfcheck.md`](reference/sampling-and-selfcheck.md) | Choosing the sample event; tie sampling to the checker to avoid false green; UVM subscriber wiring |
| [`reference/sva-essentials.md`](reference/sva-essentials.md) | Concurrent vs immediate, implication, sampled-value functions, repetition, `disable iff`, vacuity |
| [`reference/sva-patterns-cookbook.md`](reference/sva-patterns-cookbook.md) | Copy-ready patterns: handshake, FIFO, onehot-mutex, arbiter liveness, data integrity, reset, illegal-combo |
| [`reference/formal-coverage.md`](reference/formal-coverage.md) | `cover`/`assume`/`assert`, liveness, vacuity & paired cover, back-annotation to HVP |
| [`reference/bins-and-closure.md`](reference/bins-and-closure.md) | Designing bins from value spaces, `goal` vs `weight`, `illegal` vs `ignore`, closure diagnosis |
| [`reference/wiring-and-tools.md`](reference/wiring-and-tools.md) | Instantiating the coverage class, SVA `bind`, naming → HVP `source=`, VCS/URG/VC Formal flags |
| [`reference/anti-patterns.md`](reference/anti-patterns.md) | False green, untethered goals, system-clock sampling, exhaustive cross, vacuous assertions |

## Common Mistakes

| Mistake | Why It Is Catastrophic |
|---|---|
| Skipping reference files | The #1 root cause of rework. Every output produced without the reference framework fails downstream validation. Read ALL reference files before producing any output. |

## Sources

IEEE 1800 (SystemVerilog LRM §16 assertions, §19 coverage); CORE-V verification methodology; Doulos coverage/SVA guidance; Synopsys v_planner (Verdi Planner HVP); Ashok B. Mehta, *SystemVerilog Assertions and Functional Coverage* (§26.19 UVM coverage guidelines, which cite the UVM User Guide).

**Provenance grading for cited practice.** Reference material is admitted at three tiers, and the tier is stated at the point of use: **(A)** traceable to a standard or a public methodology — stated as a rule, cited to the original source, not to whoever repeated it; **(B)** a named author's engineering experience — stated as guidance and **attributed by name**, never laundered into "industry consensus"; **(C)** behaviour the source self-declares as simulator-dependent or LRM-ambiguous — **not stated as a rule at all**, but converted into an instruction to confirm it against the project's own tool. Tier C exists because tool-observable behaviour belongs in runtime lint/compile output, never in a prompt or a prose rule (see step 3, *Model adequacy*).
