---
name: auditing-analysis-completeness
description: Use when a subagent is dispatched to audit the completeness and cross-phase consistency of an RTL module analysis — verifying every claim from structural (Phase 1), pattern (Phase 2), and behavioral+back-annotation (Phase 3) analysis against the RTL source, cataloguing coverage gaps, and producing a corrected synthesis. Requires all Phase 1-3 outputs as input. Includes Pass 3h back-annotation completeness check.
---

# Auditing Analysis Completeness

## Overview

The final verification step before handoff to verification planning. Run five audit passes against the RTL source to catch every missing signal, unanalyzed code path, and cross-phase inconsistency. Produce a corrected synthesis that downstream skills (feature extraction, coverage planning, TB architecture) can trust.

**Core principle:** The RTL is the only source of truth. Every claim in Phases 1-3 is a hypothesis. This phase is the experiment. If RTL contradicts a claim, the RTL wins — document the contradiction and provide the correction.

## When to Use

Phase 4 of `ramping-up-on-legacy-rtl`. You have `phase1_topology.md`, `phase2_patterns.md`, `phase3_behavior.md` (with §8 back-annotation), and the RTL source. You must produce `phase4_audit.md`. Also used standalone when a completed analysis needs quality assurance before handoff.

## Procedure

### Pass 1: Signal Completeness

**Goal:** Every declared signal in the module is accounted for in at least one Phase document.

1. **Catalog every signal**: Extract every `wire`, `reg`, `logic`, `tri` declaration from the RTL. Include signals declared in `generate`/`endgenerate` blocks. Check module instantiation port connections for implicit wires.
2. **Classify each signal**:

| Classification | Definition | Action |
|----------------|-----------|--------|
| COVERED | Appears in at least one Phase 1, 2, or 3 document | None |
| DEAD CODE | Assigned but never read, or read but never assigned (exclude ports) | Note for cleanup; not a verification gap |
| GAP | Has behavioral role but no Phase document mentions it | Add to gap list with priority |
| TRIVIAL | Tie-off (`= 0`), spare pin, debug probe, constant | Note as benign |
| PORT ONLY | Declared as port in Phase 1 but no Phase 2 trace uses it | Add to "additional transactions needed" list |

3. **Produce summary**: X/Y signals covered (Y%), Z gaps found, W dead code signals.

**Search:** `^\s*(wire|reg|logic|tri)\s+` for declarations; also check `generate` blocks and instantiation port connections.

### Pass 2: Always-Block Coverage

**Goal:** Every `always` / `always_ff` / `always_comb` / `always_latch` block is classified and traced.

1. **Catalog every always block**: Number them sequentially. Record line numbers.
2. **For each block**, check Phase document coverage:
   - Phase 2 signal chain: does any signal assigned in this block appear in a trace?
   - Phase 3 patterns: is this block's behavior classified?
   - Phase 1: are registers declared in this block catalogued?
3. **Classify uncovered blocks**:

| Classification | Signature | Priority |
|----------------|-----------|----------|
| ERROR HANDLING | Generates error flags, timeout detection, interrupt assertion | HIGH |
| INITIALIZATION | Reset sequence, power-on state machine, config load | HIGH |
| ALTERNATE TRANSACTION | Data path for non-happy-path transaction type | MEDIUM |
| CONFIGURATION | CSR/register file access logic | MEDIUM |
| DEBUG | Debug counters, probe registers, assertion signals | LOW |
| GENERATE VARIANT | `generate if (PARAM) ...` block for alternate configuration | LOW |
| DEAD CODE | Assigned signals never read elsewhere | NONE |
| UNCLASSIFIED | Cannot determine role — RTL is too obscure | MEDIUM — flag for human review |

4. **Produce priority-ordered gap list**: Untraced blocks ranked HIGH → MEDIUM → LOW.

### Pass 3: Cross-Phase Consistency

**Goal:** Claims across Phases 1-3 must not contradict each other or the RTL. Phase 1 = topology, Phase 2 = patterns, Phase 3 = behavior + back-annotation.

Run these specific sub-checks:

#### 3a. Port Consistency
- Every port used in Phase 3 traces must exist in Phase 1's port inventory
- Every port in Phase 1 must be classified by protocol group (Phase 2 §6)
- Verify: any Phase 1 port marked with wrong direction?

#### 3b. Pipeline Depth
- Count every flip-flop (`always_ff @(posedge ...)` assignments) in the module
- Count only flops on the Phase 3 happy-path trace
- Verify Phase 3's pipeline depth claim matches the flop count on the trace
- If mismatch: document exact count, line numbers, and correction

#### 3c. FSM Consistency
- Every FSM from Phase 1's register catalog → Phase 2 should classify its type
- Every FSM state from Phase 2 should appear in the Phase 3 transaction trace's control narrative
- Phase 3 §8 back-annotation should confirm or refine Phase 2's FSM classification
- Verify: does the state sequence in RTL match the Phase 3 trace description?
- For each FSM: trace one state variable update condition — does it match Phase 3's timing?

#### 3d. Backpressure Consistency
- Phase 3 identified backpressure root cause. Verify in RTL:
  - Does the claimed signal actually prevent input acceptance?
  - Does the condition chain (root → effect) trace correctly through assignments?
- Phase 2 §5 classified flow control type (likely PRELIMINARY). Check Phase 3 §8: was it resolved?
- Is the resolution consistent with RTL evidence?

#### 3e. CDC Consistency
- Phase 1 identified CDC boundaries → Phase 2 should classify each with a synchronizer pattern
- For each CDC signal: verify the synchronizer exists in RTL at the claimed line number
- Phase 3 §8 should confirm Phase 2's CDC classifications
- If Phase 2 says "no synchronizer found" → flag as [HIGH RISK] — possible metastability bug

#### 3f. Protocol Consistency
- Phase 3 handshake rules must match actual RTL signal dependencies
- Example: if Phase 3 says "ready is combinational, does not depend on valid", verify in RTL: `assign ready_o = ~full;` — does `full` depend on `valid`? If yes, ready DOES depend on valid → correction needed.

#### 3g. Child Module Consistency
- Every child in Phase 1 that Phase 3 marked as ON_PATH → Phase 3 must describe its role
- Every child marked as OFF_PATH → Phase 1 should explain what it does (even if briefly)

#### 3h. Back-Annotation Completeness (NEW)

**Goal:** Phase 3 §8 must resolve every Phase 2 `[PRELIMINARY]` classification.

1. Extract every `[PRELIMINARY]` item from Phase 2 output (scan all sections for the marker)
2. Verify each appears in Phase 3 §8 with a status (✅ ⚠️ ❌)
3. For any PRELIMINARY item NOT in §8 → flag as `[BACK-ANNOTATION GAP]` — Phase 3 failed to review this classification
4. For any ❌ REJECTED classification → verify Phase 3 §8.2 lists the specific Phase 2 correction needed
5. For any ➕ DISCOVERED pattern → verify it does not duplicate an existing Phase 2 classification
6. Count PRELIMINARY → DEFINITE promotions — if zero, Phase 3 may not have done behavioral verification (red flag)
7. Spot-check 3 CONFIRMED back-annotations against RTL — does the behavioral evidence actually support the classification?

**For each inconsistency found, document in this format:**
```
[MISMATCH] Source: phase3_behavior.md Section 4 (Backpressure)
Claim: "Root cause is consumer not accepting output"
RTL: line 178, `assign in_ready_o = state != IDLE;` — backpressure is FSM-gated, not consumer-driven
Correction: Phase 3 Section 4 should state root cause is FSM state IDLE, triggered by completion signal
```

```
[BACK-ANNOTATION GAP] Phase 2 §5 row 2: rx_flow_control is PRELIMINARY
Phase 3 §8: no matching entry found
Action: Phase 3 must back-annotate this classification or explain why it was skipped
```

### Pass 4: Pattern Completeness

**Goal:** No design pattern was missed. The Phase 3 taxonomy was exhaustively applied.

1. For each taxonomy category from Phase 3, verify:
   - Was the module checked against every sub-pattern in that category?
   - If "none found" was reported, is that accurate? Re-scan the RTL for that category's search terms.
2. **Common missed patterns:**
   - Counters disguised as registers with `+1` increment (variable not named `counter`)
   - Synchronizers with non-standard naming (not `sync_*`)
   - Implicit FSMs (case statements on multi-bit registers not named `state`)
   - Hard-coded priority encoders (if-else chains without explicit arbiter structure)
3. For any newly discovered pattern: document it, classify it, and add verification implication.
4. Cross-check missed-pattern candidates against the chain defect catalogue — chain-specific defects of the classified chain types, per `analyzing-module-behavior/reference/transaction-chain-methods.md` §Chain Defect Catalogue.

**Search terms:** Counter: `\+\s*1`; Synchronizer: `sync_\|_sync\|_dly\|_meta\|_q[12]`; FSM: `case`/`casez` on multi-bit regs; Arbiter: `grant\|priority`; FIFO: `wr_ptr\|rd_ptr\|full\|empty`.

### Pass 5: Spec-to-RTL Gap Analysis

**Goal:** Identify behaviors the module implements that are non-obvious or contradict available spec.

1. **If spec fragments exist**: For each spec claim, find the RTL implementation.
   - If missing → **GAP** (spec says it does X, RTL doesn't do X)
   - If RTL does something the spec never mentions → **SURPRISE** (potential feature or bug)
2. **If no spec exists**: List behaviors discovered during analysis that are non-obvious:
   - Unusual reset behavior (partial reset, delayed ready after reset)
   - Surprise features (debug counters, performance monitors, unused ports with internal logic)
   - Implicit assumptions (ordering requirements, minimum gaps, maximum sizes)
   - Configuration dependencies (behavior changes dramatically with certain parameter values)
3. **Flag for verification**: What needs extra attention because the spec is silent or wrong?

**Surprise detection:** `// TODO\|FIXME\|HACK\|ICEBOX\|WORKAROUND`; `dbg_\|debug_\|probe_\|monitor_` prefixes; partial reset (registers not in reset clause).

## Synthesis

After all 5 passes, produce corrections only (do not rewrite full Phase 1-3 docs):

1. **Verified Structural Topology** — Phase 1 corrections: port widths, hierarchy errors, missing ports
2. **Verified Pattern Map** — Phase 2 corrections (from Phase 3 §8.2 back-annotation): missed patterns, misclassifications, PRELIMINARY items needing update
3. **Verified Behavioral Model** — Phase 3 corrections: pipeline depth, backpressure root cause, transaction constraints, back-annotation gaps
4. **Coverage Gap Report** — Priority-ordered untraced paths from Pass 2 as recommended next-analysis tasks
5. **Preliminary Feature List** — Per feature: name, description (one sentence), verification method (simulation/formal/both), source (Phase 2 pattern + Phase 3 behavioral evidence)
6. **Known Unknowns** — Questions static analysis can't answer: perf requirements, protocol compliance level, param ranges, dead code intent

## Output Format

Produce `phase4_audit.md` with: Pass 1 (signal catalog + gap signals + dead code + port-only tables), Pass 2 (block inventory + uncovered blocks priority table + classification key), Pass 3 (consistency summary + mismatches + Phase 1/2/3 corrections), Pass 4 (missed patterns + confirmed empty categories tables), Pass 5 (spec claims vs RTL + surprise discoveries tables), Synthesis (coverage gap report + feature list + known unknowns). See `reference/audit-output-format.md` for the complete template with example data.

**Validation checklist:**
- [ ] Every Pass 1 signal gap has a recommended action
- [ ] Every Pass 2 uncovered block has a classification (not UNCLASSIFIED unless truly obscure)
- [ ] Every Pass 3 mismatch cites Phase doc section AND RTL line number
- [ ] Pass 3h: every Phase 2 PRELIMINARY item has a resolution in Phase 3 §8 (flag any gaps)
- [ ] Corrections are specific: "change X to Y because RTL line N shows Z"
- [ ] Pass 4 empty categories include search terms used
- [ ] Pass 5 surprise discoveries explain WHY non-obvious
- [ ] Synthesis features include audit-discovered items AND Phase 2 feature candidates verified by Phase 3
- [ ] Known unknowns are questions, not statements

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Reporting "no mismatches found" in Pass 3 | If Pass 3 finds zero mismatches, you haven't checked thoroughly. Re-read each Phase claim against its RTL source. Pass 3h in particular should find unresolved PRELIMINARY items or explain why none exist |
| Skipping Pass 3h back-annotation check | If Phase 2 has PRELIMINARY items, Pass 3h must verify each is resolved in Phase 3 §8. A silent PRELIMINARY is a coverage gap |
| Classifying unanalyzed blocks as "probably fine" | Every uncovered always block is a gap. Classify it — don't hand-wave it. |
| Not re-reading the RTL for Passes 1-4 | Passes 1-4 require reading the RTL source. Do not audit Phase 1-3 documents from memory or by skimming. |
| Skipping the signal catalog | Pass 1 must list every signal. Use grep — do not rely on Phase 1's port list, which may have missed internal signals. |
| Vague corrections | Every [MISMATCH] must cite: exact Phase document + section + claim text AND RTL line number + assignment text. |
| Treating corrections as optional | Corrections must be applied in the Synthesis section. Downstream skills read the Synthesis, not the original Phase documents. |
| Feature list without prioritization | Every feature must have a clear source. Unverified features (discovered in audit) must be marked as such. |

## Reference Files

| File | Description |
|------|-------------|
| `reference/audit-output-format.md` | Complete output template with example data for all 5 passes, synthesis, and output validation checklist (~100 lines) |
| `reference/pass-reference.md` | Quick reference table: all 5 passes × primary tool × key search patterns × success metric, plus grep commands and audit quality thresholds |
| `ramping-up-on-legacy-rtl/reference/rtlq-usage.md` | rtlq commands: Pass 1 signal catalog (`signals`), Pass 2 always-block inventory (`procs`, `fsm`), Pass 3f signal-dependency verification (`depends`) |
