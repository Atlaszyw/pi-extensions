# Worked Example: l2_evict_manager, end-to-end

A complete pass of all six VP stages on one real module, so you can see the whole pipeline concretely before running it yourself. This is a real run (the vPlan below passes the lint clean). Module: `l2_evict_manager` — an L2 cache eviction manager (5-state FSM, ACE snoop + writeback, ECC).

## Stage 0: inputs

Have: design spec, RTL (`src/l2_evict_manager.sv`), register description, previous-gen TB. RTL present → full-depth extraction (passes 2 & 4 enabled).

## Stage 1: extract features (nine-pass)

Applying [extracting-verification-features]. A few representative results (the full run produced 12):

- Pass 1 (spec shall): `EVICT.WB.DIRTY.01` — dirty writeback AW.snoop=011.
- Pass 2 (RTL reverse-scan) ⭐: `EVICT.FSM.ILLEGAL.01` — `default: state_d = IDLE` at RTL line 253, no spec origin → tagged `[RTL-only]`.
- Pass 4 (interface contract): `EVICT.IF.EARLY_NOTIFY.01` — port comment "notify pulse 2-3 cycles before AC snoop" → a timing-contract feature.
- Pass 5 (archetype): applied memory-cache + bus-protocol + control-arbiter + datapath (this module is a hybrid) → ECC ce/ue, snoop ordering, writeback paths.
- Pass 6 (destructive): `EVICT.RST.INFLIGHT.01` — reset during SEND_WRITEBACK.
- Pass 8 (hierarchy): `EVICT.SNOOP.CROSS_RACE.01` — snoop-hits-evicting-line needs real multi-core → deferred, Missing_Coverage points to soc_coherence vplan.

Every feature gets a stable `Feature_ID` and attribution (see [extracting-verification-features] Feature ID section).

## Stage 2: assign method + hierarchy

Applying [assigning-verification-method]. Using its [reference/formal-vs-sim-decision.md] table:
- FSM/control features (`EVICT.FSM.*`) — could be formal; here kept sim + functional coverage for the demo.
- `EVICT.IF.EARLY_NOTIFY` — timing contract → **formal**, FV_Type=Assertion, with a paired Cover (`.02`).
- `EVICT.SNOOP.CROSS_RACE.01` — Level=defer, Coverage_Method=N/A.
- All others — sim, unit.

## Stage 3: coverage model

Applying [planning-coverage-model]. Naming `l2cov.evict_<group>_cg.cp_<dim>` (mechanically derivable). Concrete covergroups/SVA come from its [reference/coverage-sva-patterns.md]:
- `l2cov.evict_fsm_cg.cp_wait_snoop`, `l2cov.evict_ecc_cg.cp_ce`, `l2cov.evict_wb_cg.cp_dirty_snoop011`, etc.

## Stage 4: TB architecture

Applying [designing-tb-architecture]. The fully worked decision doc for exactly this module is in its [reference/uvm-architecture.md] Part 2 (evict_req_agent + snoop_agent[N] + ACE VIP + coherence/ECC reference models).

## Stage 5: review

Applying [reviewing-verification-plan]. Highest-value item: confront the `[RTL-only]` `EVICT.FSM.ILLEGAL.01` with the designer — is the illegal-state→IDLE recovery intentional, and why is it not in the spec?

## Stage 6: implement HVP + lint

The feature table lands in the vPlan store (`.db`, authoritative schema) and is checked with the lint:

```bash
python3 $VT/vplan.py validate evict_vplan.db \
    --covergroups=example_real_cg.txt --spec-hash=6e4b761
# Scanned 12 features: 0 ERROR / 0 WARN / 0 INFO   → exit 0
```

The runnable copies live in `auditing-vplan-traceability/scripts/example_real_clean.csv` + `example_real_cg.txt`; migrate the CSV fixture once with `import-csv example_real_clean.csv --output=evict_vplan.db`, then `validate evict_vplan.db` as shown. A clean pass here is real, not vacuous: injecting a defect (empty a Link, drop a defer pointer, set a formal row to Code Coverage) flips it to exit 1.

## The point

One module touched all six archetypes, mixed sim + formal, produced one deferred item with a pointer, and ended at a machine-verified consistent vPlan. That is the whole pipeline — each stage's concrete artifacts are in the sub-skill it names.
