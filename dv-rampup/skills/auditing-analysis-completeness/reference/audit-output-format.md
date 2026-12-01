# Audit Output Format Template

Full markdown skeleton for `phase4_audit.md`. Each section has the required
structure and example data. Replace bracketed values with actual analysis data.

```markdown
# Completeness Audit: <module_name>

## Pass 1: Signal Completeness

### Signal Catalog
Total signals: N
Covered: M (P%)
Gaps: Q
Dead code: R
Trivial: S

### Gap Signals
| Signal | Type | Role | Priority | Recommended Action |
|--------|------|------|----------|-------------------|
| err_timeout | wire | Timeout error flag | HIGH | Trace error path from assertion to output |
| bypass_en | wire | Debug bypass control | MEDIUM | Determine if it affects functional path |
| spare_out | wire | Spare pin (tied to 0) | LOW | Document as benign; no verification needed |

### Dead Code Signals
| Signal | Declaration (line) | Reason |
|--------|--------------------|--------|
| dbg_cnt | Line 450 | Assigned but never read (debug counter, may be intended for probe) |
| unused_ff | Line 512 | Written by state machine but never consumed elsewhere |

### Port-Only Signals
| Port | Phase 1 Section | Phase 2 Trace Used? | Action |
|------|----------------|---------------------|--------|
| aux_data_o | Port list §3.2 | No trace uses this port | Add auxiliary data transaction to catalog |

## Pass 2: Always-Block Coverage

### Block Inventory
Total always blocks: N
Covered: M
Uncovered: Q

### Uncovered Blocks (priority-ordered)
| Priority | Block (line) | Classification | Description | Phase Docs | Recommended Trace |
|----------|-------------|----------------|-------------|------------|-------------------|
| HIGH | always_ff line 310 | ERROR HANDLING | Timeout detection FSM, sets err_flag | None | Trace timeout path from start to err_flag |
| HIGH | always_ff line 120 | INITIALIZATION | Power-on config sequence, waits for PLL lock | None | Trace init sequence; verify reset exit timing |
| MEDIUM | always_comb line 245 | ALTERNATE TRANSACTION | Byte-packed input path | None | Trace packed transaction; verify byte alignment |
| LOW | always_ff line 400 | DEBUG | Performance counter, 32-bit saturation | None | Document as non-functional; exclude from coverage |

### Classification Key
| Classification | Signature | Priority |
|----------------|-----------|----------|
| ERROR HANDLING | Generates error flags, timeout detection, interrupt assertion | HIGH |
| INITIALIZATION | Reset sequence, power-on state machine, config load | HIGH |
| ALTERNATE TRANSACTION | Data path for non-happy-path transaction type | MEDIUM |
| CONFIGURATION | CSR/register file access logic | MEDIUM |
| DEBUG | Debug counters, probe registers, assertion signals | LOW |
| GENERATE VARIANT | `generate if (PARAM) ...` block for alternate config | LOW |
| DEAD CODE | Assigned signals never read elsewhere | NONE |
| UNCLASSIFIED | Cannot determine role — RTL is too obscure | MEDIUM — flag for human review |

## Pass 3: Cross-Phase Consistency

### Summary
Total checks: N (3a: ports, 3b: pipeline, 3c: FSM, 3d: backpressure, 3e: CDC, 3f: protocol, 3g: child modules)
PASS: M
MISMATCH: Q

### Mismatches
| # | Source | Claim | RTL Evidence (line) | Correction |
|---|--------|-------|--------------------|------------|
| 1 | Phase 2 §3 | Pipeline depth = 3 | Line 405: output register `out_q <= ...` adds 4th stage | Depth = 4 (4 flop stages: input_reg, pipe_stage1, pipe_stage2, out_reg) |
| 2 | Phase 2 §4 | Backpressure root: consumer stall | Line 178: `in_ready_o = state != IDLE` | Root: FSM state IDLE. Consumer stall is secondary effect. |
| 3 | Phase 3 §5 | CDC: "no synchronizer found" | Lines 110-115: 2-FF synchronizer on `async_req` | Synchronizer EXISTS. Phase 3 classification was wrong. |

### Corrections to Phase 1
- [CORRECTION] Port list §2.1: `err_code_o` marked as 8-bit; RTL line 15 declares `logic [3:0] err_code_o` → correct width to 4 bits
- [CORRECTION] Hierarchy §1.3: `sub_fifo` instantiated as `fifo #(4)` — width parameter is 4, not 8 as stated

### Corrections to Phase 2
- [CORRECTION] Happy path trace §2: Data passes through `pipe_reg` at line 203, not `pipe_reg2` at line 210. Re-trace with corrected register.
- [CORRECTION] Backpressure description §4: Root cause is FSM state-gating, not consumer backpressure. Update timing diagram.

### Corrections to Phase 3
- [CORRECTION] CDC patterns §4: Two synchronizers found (lines 110, 220), not zero. Add CDC pattern classification.
- [ADDITION] Counter pattern: `beat_cnt` at line 90 is an up-counter saturating at 15. Add to counter taxonomy.

## Pass 4: Pattern Completeness

### Missed Patterns
| Category | Pattern | RTL Evidence (line) | Why Missed | Verification Implication |
|----------|---------|--------------------|------------|-------------------------|
| Counter | Saturating up-counter | Line 90: `beat_cnt <= beat_cnt + 1` | Variable not named `counter` | Test overflow at max (15) and wrap behavior |
| Implicit FSM | Multi-state sequence on `phase_reg` | Lines 88-120: case(phase_reg) with 6 states | Not named `state` or `fsm` | Apply FSM deadlock analysis; verify all states reachable |

### Confirmed Empty Categories
| Category | Search Terms Used | Conclusion |
|----------|------------------|------------|
| Arbitration | `grant`, `priority`, `arb`, if-else priority chain | No arbitration structures found; module is single-channel |
| FIFO | `fifo`, `wr_ptr`, `rd_ptr`, `full`, `empty` | No internal FIFOs; relies on upstream/downstream FIFOs |

## Pass 5: Spec-to-RTL Gap Analysis

### Spec Claims vs RTL (if spec available)
| Spec Claim | RTL Implementation | Status |
|-----------|-------------------|--------|
| "Supports burst up to 16 beats" | Line 95: `if (beat_cnt == 15)` — confirms max 16 beats | ✅ MATCH |
| "Generates interrupt on error" | No interrupt logic found; error flag is status-only | ❌ GAP — spec says interrupt, RTL has status bit |
| "Configurable timeout threshold" | Line 78: `threshold = DEFAULT_THRESHOLD` hardcoded constant | ⚠️ PARTIAL — always uses default, no CSR to configure |

### Surprise Discoveries (non-obvious RTL behaviors)
| Behavior | RTL Evidence (line) | Why Non-Obvious |
|----------|--------------------|-----------------|
| Module resets partially | Line 55: FSM resets to IDLE but data registers not reset | Data survives warm reset — intentional retention or bug? |
| Auto-retry on NACK | Lines 200-215: counter retries up to 3 times silently | Spec never mentions retry mechanism |
| Debug counter increments on every valid | Line 400: `dbg_cnt <= dbg_cnt + valid` | Non-functional but wastes power — intentional? |

## Synthesis

### Coverage Gap Report (priority-ordered next traces)
1. [HIGH] Trace timeout error path — `always_ff` line 310, sets `err_flag` but no Phase doc covers it
2. [HIGH] Trace power-on initialization sequence — `always_ff` line 120, reset exit timing undefined
3. [MEDIUM] Trace byte-packed input transaction — `always_comb` line 245, untested data path
4. [MEDIUM] Analyze `err_cnt` signal — GAP from Pass 1, appears to track error accumulation
5. [LOW] Document `dbg_cnt` as debug artifact, exclude from functional coverage

### Preliminary Feature List
FEATURE: Single-beat stream pass-through
DESCRIPTION: Module passes stream data from input to output with 4-cycle pipeline delay
VERIFICATION METHOD: simulation
SOURCE: phase3_behavior.md §1 (corrected: depth = 4)

FEATURE: Backpressure propagation
DESCRIPTION: Input ready deasserts when FSM is in IDLE state (FSM-gated, not consumer-driven)
VERIFICATION METHOD: simulation + formal (deadlock check)
SOURCE: phase3_behavior.md §4 (corrected), phase2_patterns.md §5 (Phase3 back-annotation verified)

FEATURE: Timeout error detection
DESCRIPTION: Asserts error flag if transaction does not complete within DEFAULT_THRESHOLD cycles
VERIFICATION METHOD: simulation
SOURCE: phase4_audit.md Pass 2 (untraced path, always_ff line 310)

FEATURE: Auto-retry on NACK
DESCRIPTION: On NACK response, retries up to 3 times before asserting error
VERIFICATION METHOD: simulation
SOURCE: phase4_audit.md Pass 5 (surprise discovery, lines 200-215)

### Known Unknowns
- Maximum throughput requirement (external spec dependency — ask architect)
- AXI4-Stream compliance level (full spec or subset? — run protocol checker)
- Parameter DATA_WIDTH valid range (32 only, or 64/128 supported? — check constraints)
- Dead code signal `dbg_free_cnt` — debug leftover or future feature? — ask designer
- Whether partial reset is intentional (data retention across warm reset — designer confirmation needed)
```

## Output Validation Checklist

Before handing off the audit output, verify:

- [ ] Every Pass 1 signal gap has a recommended action
- [ ] Every Pass 2 uncovered block has a classification (not UNCLASSIFIED unless truly obscure)
- [ ] Every Pass 3 mismatch cites BOTH the Phase document section AND the RTL line number
- [ ] Corrections are specific: "change X to Y because RTL line N shows Z"
- [ ] Pass 4 confirmed empty categories include the search terms used
- [ ] Pass 5 surprise discoveries each explain WHY the behavior is non-obvious
- [ ] Synthesis feature list includes features discovered during audit (not just Phase 1-3 features)
- [ ] Known unknowns are questions, not statements of fact
