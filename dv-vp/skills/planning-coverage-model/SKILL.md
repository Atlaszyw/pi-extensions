---
name: planning-coverage-model
description: "Turn each verification feature into concrete coverage objects — covergroups/coverpoints, SVA assertions, and their naming so the vPlan can auto-map to them. Use after assigning verification methods, when planning functional coverage, designing a coverage model, writing covergroup/coverpoint plans, or defining coverage naming conventions. The naming convention is the load-bearing decision: it determines whether vPlan mapping is one script or hundreds of manual clicks."
---

# Planning the Coverage Model

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the decision frameworks, trade-off analyses, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect decisions that cascade through all subsequent verification stages.

**Gate check:** Before you make a single coverage decision, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/coverage-sva-patterns.md` | Ready-to-copy covergroup and SVA skeletons per archetype (FSM, ECC, FIFO, handshake, timing contract, liveness). Without it, you write coverage objects from scratch instead of picking the matching pattern and renaming. |

---

Turn each feature into concrete coverage objects: covergroups/coverpoints, SVA assertions, and the **naming convention** that lets the vPlan auto-map to them.

**Core insight**: the naming convention is a load-bearing decision. The HVP's `source = "group instance: pkg::cg_name"` matches by **name** — a mechanically derivable naming lets one measure pattern hook an entire swath of coverage points; a chaotic naming forces binding them one by one. **The naming convention determines whether vPlan mapping is a one-line script or hundreds of manual clicks.**

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect decisions caused by skipping reference material cascade through all downstream stages.

## 1b. Internal invariants live in the coverage layer, not as standalone features

An **internal invariant** (counter never overflows, scan always terminates,
equality compare always hits, storage layout / parameter formula, masked-write
mask semantics) is a *fundamental supporting a feature*, not a feature of its
own. CORE-V verification practice (VerificationPlanning101) states plans focus
on *what* (externally observable behavior), not *how*; the Formal plan template
carries properties as a **Property or Checker column under a feature**, never as
peer rows. When the extraction stage left such rows standalone:

- **Do not invent a coverage story for them as if they were features.** They
  already have a host: the feature whose contract they guarantee.
- Merge their SVA/property coverage into the host feature's `Cov` (e.g. an
  equality-termination property under the INIT/scan host; a no-wrap property
  under the counter-model host). The `Link_to_Coverage` stays under the host
  feature's covergroup; the assertion is one element of that group.
- A standalone invariant row that merely restates its host's behavior is
  duplicate coverage, not extra coverage — folding it in loses nothing.

Discriminator: **does the property back an externally observable contract, or
is it the contract itself?** Backs a contract → fundamental, fold under host.
Is itself protocol semantics a consumer relies on (e.g. *clear wins over
pending* on a counter) → it *is* a feature, keep it standalone.

## 1. Map each feature to a coverage object

> **Copy-ready code**: for concrete covergroup and SVA skeletons per archetype (FSM, ECC, FIFO, handshake, timing contract, liveness), see [reference/coverage-sva-patterns.md] — pick the matching pattern and rename, instead of writing from scratch.

For each feature, choose a coverage mechanism (corresponding to the vPlan's Coverage Method column):

| Feature nature | Coverage mechanism |
|---|---|
| Value space of stimulus/config/response | **Functional Coverage** (covergroup) — first choice |
| Timing/protocol relationships, "must be within N cycles", illegal combinations | **Assertion Coverage** (SVA cover property) |
| Simply "running this test counts" | Testcase |
| RTL structure being exercised (micro-architecture related) | Code Coverage |

Prefer functional coverage. Code coverage is tied to a specific micro-architecture — if the module is an IP family (multi-config/multi-core reuse), code coverage does not carry across configs, while functional coverage does. (CORE-V evidence: one vPlan explicitly records using functional coverage rather than code coverage, on the grounds that the latter is "micro-arch specific".)

**REQUIRED TOOL:** add coverage columns with [vplan-tools]:
`python3 $VT/vplan.py set-field vplan.db --id=<FID> --coverage-method=<Functional Coverage|Assertion Coverage|..> --link-to-coverage=<pkg.x_cg.point> --cov=<"coverpoint X samples signal Y; bins A,B,C...">`. Names that don't fit the convention get caught at the gate by `validate` (`bad-coverage-name`).

> `$VT` is the `vplan-tools` skill directory (Python-based CLI). Load that skill; the directory it was loaded from **is** the path — Claude Code/OpenCode print it as `Base directory for this skill:`, pi lists it as the skill's `<location>` (take the parent of `SKILL.md`). No search needed.

**Never hand-write the table.** Every change goes through `vplan.py` as a direct invocation, never collected into a /tmp script. No `Write`/`Edit` on the store, no `sqlite3`/`import csv`/pandas/`awk`/`sed`, bulk included (put the loop *around* `set-field`). Read it with `query --json`. A hand-written pass that shifts one column makes the lint read the shifted columns as empty and report a clean gate — see [vplan-tools] for the full rule.

### The `Cov` column — cover elements, not code

The `Cov` column records what the coverage object contains — a machine-readable description at the element level, without writing full code. For each feature with `Coverage_Method` of `Functional Coverage` or `Assertion Coverage`, fill `Cov` with:

- **covergroup name** and its **coverpoint names**
- **bin spaces** (what values or ranges each coverpoint bins)
- **sampled signals** (which DUT nets go into each sample call)
- For assertion coverage: the **property name** and its antecedent/consequent shape
- **Crosses** when dimensions genuinely interact

Example: an arbiter grant one-hot check might have `Cov` set to:
```
cg_grant: cp_grant_onehot samples grant_vec; bins zero={0}, one={1'b1}, multi={[2:$]};
cross cp_grant_onehot x cp_req_valid
```

The value in making this explicit per feature and not burying it inside the naming convention is that a reviewer can read a row's `Cov` and know immediately whether the coverage element actually tests the proposition — without opening a generated skeleton.

## 2. Naming convention (load-bearing)

Adopt a mechanically derivable naming so that one pattern hooks a whole swath. CORE-V evidence form:

```
<pkg> . <block>_<subfeature>_cg . cp_<dimension>
```

Example (directly reusable): `isacov.rv32i_addi_cg.cp_rs1` — `rv32i_<instr>_cg.cp_<dim>` is entirely mechanically derivable from the instruction name, and `isacov.rv32i_*_cg.cp_rs1` is one pattern that hooks the rs1 coverpoints of all 40 instructions.

L2-class modules apply the same isomorphic convention, e.g.:
```
l2cov . evict_mgr_state_cg . cp_state          # FSM state coverage
l2cov . evict_mgr_ecc_cg   . cp_ce_ue          # ECC ce/ue coverage
l2cov . vbuf_occupancy_cg  . cp_full_empty     # buffer full/empty coverage
```

Rules:
- Uniform pkg prefix (e.g. `l2cov`), so coverage code is distinguishable at a glance
- covergroup name = `<module_abbrev>_<feature>_cg`
- coverpoint name = `cp_<dimension>` (the dimension comes from the dimension decomposition of the 7th pass)
- cross name = `cross_<dimA>_<dimB>`, **added only where necessary** (not exhaustive by default)

## 3. Dimensions become coverpoints (carrying over from the 7th pass)

The 7th pass already split the feature into orthogonal dimensions. Each dimension → one coverpoint, **no Cartesian product**:
- rs1 space → `cp_rs1`
- immediate value space → `cp_immi_value` + `cp_immi_toggle`
- add `cross_rs1_immi_value` only where the combination is genuinely needed

CORE-V's ADDI is exactly three vPlan rows corresponding to this set of coverpoints, with only one cross added.

## 3b. Aggregation logic: multiplicity is itself a dimension

When the signal you are covering is produced by **aggregating a vector** — an OR/AND reduction, a popcount, a one-hot encode, a priority select, any "is *anyone* else in state X" flag — then **how many source bits are set** is a dimension in its own right, and it is the one that gets dropped.

The failure is easy to write and hard to see. A goal phrased

> "sweep the vector so that **exactly one** agent holds the target state, and verify the flag asserts"

exercises the *selection* and none of the *aggregation*. Every single-bit-set case passes identically whether the RTL computed `|vec`, a priority encoder returning the lowest set bit, or `&vec` on a one-bit vector. The formulations only separate at **two bits set** — which is exactly the case a single-hot sweep never generates, and often exactly the case the design exists to handle.

So for any aggregating signal, add a coverpoint on the count, not just on the identity:

```systemverilog
cp_holder_count : coverpoint $countones(peer_holds_s) {
  bins none = {0};
  bins one  = {1};
  bins two  = {2};                      // OR / priority-encode / AND separate here
  bins many = {[3:NumPeers-1]};
  bins all  = {NumPeers};
}
```

and cross it with the aggregated flag, so "flag asserted at every multiplicity" is measurable.

**Write the paired check from the meaning, not from the RTL expression.** An assertion that restates the RTL (`flag == (|vec)`) is a tautology that passes on any miswrite you copied. Derive it from what the flag *means*:

```systemverilog
a_flag_means_any: assert property (@(posedge clk) flag == ($countones(vec) > 0));
```

Now a priority encoder in place of the reduction fails the check, at the multiplicity the new bin guarantees you reach.

**Where this bites hardest:** any `|`/`&` reduction across a parameterised width — valid vectors feeding arbiters, per-way hit vectors, interrupt-pending aggregation. If the vector's width is a parameter, the count bins must be written against that parameter, not against today's value.

## 4. Coverpoints must have self-checking

> **A feature is only covered when the design runs correctly.**

A coverpoint only counts "got there," not "got it right." Every coverpoint must have self-checking from a checker/scoreboard/reference model, otherwise coverage is false green. The sampling condition must align with the assertion's precondition — sample the cover when the check triggers.

## 5. Avoid two beginner mistakes

- **over-sample**: using the system clock as the sampling event, producing a flood of information-free data. Sample on meaningful events (transaction completion, state transition).
- **untethered goal**: defining coverpoints unrelated to any feature, hitting 100% yet meaning nothing. Every coverpoint must be able to point back to a feature (the Link to Coverage column is bidirectionally traceable).

## 6. Completeness self-check

Coverage asymmetry diagnosis (Doulos) — look back after regression:
- Code 100% / functional 50% → the feature definition is too coarse (return to the 7th pass of [extracting-verification-features])
- Code 50% / functional 100% → the coverage model has a blind spot (return to the 2nd pass)

## 7. Workflow — Dispatch Mode (Fan-Out)

This skill runs as a single subagent under `verification-planning`. When the vPlan has **fewer than 20 features**, process sequentially: read the feature list, map each to a coverage object, follow the naming convention, call `vplan.py set-field` for each.

When the vPlan has **20 or more features** (the typical case), use internal fan-out via your Task tool:

### Scout phase (prefix allocation — the critical step)
1. Read vPlan via `query --json` + Stage 2 method report. Group features by affinity (reuse Stage 1 groups).
2. Allocate a **unique `Link_to_Coverage` prefix per group**:
   - `<pkg>.<group_abbrev>_*` per group (e.g. `l2cov.arb_*`, `l2cov.pipe_*`, `l2cov.vbuf_*`)
   - This prevents cross-group name collisions before workers start
3. Define a **coverage template**: naming style, bin granularity, sampling event convention, cross naming policy. Pass this template to every worker so coverage objects are stylistically uniform across groups.

### Worker phase (N parallel)
Dispatch ONE worker per group. Each worker's prompt contains:
- Its group name, feature ID list, and allocated prefix
- The coverage template
- The Tool Constraint Block (copied verbatim from `verification-planning`)
- Instruction to read the Stage 1+2 reports for its group's RTL context
- Instruction to apply sections 1-6 of this skill to every feature

Each worker calls `python3 $VT/vplan.py set-field` as a **direct Bash invocation** — one call per `--id` per field (`--link-to-coverage`, `--cov`, `--coverage-method`, `--fv-type`). The loop runs in the worker's shell, never written to disk.

> ⚠️ **Worker Iron Law**: `for id in group_ids; do python3 $VT/vplan.py set-field --id=$id --link-to-coverage=l2cov.arb_... --cov="coverpoint ..."; done` runs directly. Writing this loop to `/tmp/do_group.sh` and executing it is an Iron Law breach.

### Merge phase
1. `python3 $VT/vplan.py validate <db>` — `bad-coverage-name` lint catches prefix violations and naming collisions
2. Style normalization pass: unify bin granularity and sampling event format deviations
3. Write `stage3_coverage_report.md`

## Tool Implementation

For how a covergroup is bound into the HVP via `source =` and how URG maps back, see reference/synopsys-toolchain.md in [verification-planning]. The naming convention is defined here; the HVP's source binding is its downstream consumer.

## Common Mistakes

| Mistake | Why It's Dangerous |
|---|---|
| Skipping reference files | The #1 root cause of incorrect decisions. Every decision made without the reference framework becomes a rework item at review time. Read ALL reference files before making a single decision. |
| Hand-editing the CSV | Shifts columns so the lint reads empty cells as clean. Every change goes through `vplan.py set-field`. |
| Chaotic naming convention | Forces binding coverage points to the vPlan one by one instead of one pattern hooking an entire swath. The naming convention determines whether vPlan mapping is a one-line script or hundreds of manual clicks. |
| Coverpoints without self-checking | Coverage hit but data was wrong = false green. Every coverpoint must have a paired checker/scoreboard/reference model. |
| Aggregation without multiplicity coverage | A single-bit-set sweep tests selection but none of the aggregation — two bits set is where the RTL expression (`\|` vs `&` vs priority-encode) actually separates. |

## Next Step

Once the coverage model is planned → [designing-tb-architecture] (how to build the TB so it produces this coverage).

Once the model is planned and (after the TB is in place) you enter implementation → [writing-coverage-code] turns the model into covergroup/SVA code.
