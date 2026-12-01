---
name: classifying-design-patterns
description: Use when a subagent is dispatched to classify design patterns in an RTL module — structural, storage, control, interface, and domain-specific patterns (cache/coherence, pipeline control, interconnect, arithmetic, DFT/low-power), plus defect signatures and a reconstruction of the design rationale behind the patterns found. Runs BEFORE behavioral analysis (Phase 2 of ramp-up). Requires Phase 1 topology output only; behavioral-dependent classifications are marked PRELIMINARY for Phase 3 back-annotation.
---

# Classifying Design Patterns

## Overview

Map every structural and behavioral element of the module to known design patterns. Each pattern carries verification implications — what tests to write, what coverage to collect, what corner cases to hit. This phase bridges raw RTL understanding to actionable verification planning.

**Core principle:** A pattern unrecognized is a bug undiscovered. Classification is not taxonomy for its own sake — every pattern must produce a verification implication.

## When to Use

Your orchestrator dispatched you for Phase 2 of `ramping-up-on-legacy-rtl`. You have `phase1_topology.md` and the RTL source. You must produce `phase2_patterns.md`.

This phase runs BEFORE behavioral analysis. You have structural topology but no flow traces. Classify everything you can from structure alone. For classifications that require behavioral understanding (flow control type, error activation conditions, domain-specific pipeline patterns, defect confirmation, design rationale), mark them `[PRELIMINARY]` — Phase 3 (Behavior) will confirm or refine them through its back-annotation pass.

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file in Tier 1 below, plus every Tier 2 file whose trigger fires.** These files contain the pattern taxonomies, decision trees, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect classifications, miss critical patterns, and waste downstream verification effort.

**Gate check:** Before you write a single line of analysis output, confirm: have you read all of Tier 1, and evaluated every Tier 2 trigger against Phase 1 and the RTL source? If not, do it now. This is not a suggestion.

### Tier 1 — read every time, for every module

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/fsm-patterns.md` | Moore/Mealy/two-process FSM differentiation, encoding scheme detection, default recovery paths, counter sub-states — you will misidentify FSM type and miss illegal-state escape bugs |
| `reference/pipeline-patterns.md` | Simple/stalled/iterative pipeline structures, pre-fetch, feed-forward, accumulation, structural hazards — you will report wrong pipeline depth and miss throughput bottlenecks |
| `reference/storage-patterns.md` | 1RW SRAM, register file with forwarding, FIFO, counter, generate-ROM — you will misclassify storage elements and miss read-during-write race conditions |
| `reference/handshake-patterns.md` | Valid-only, busy-gated, valid-ready, one-shot, comb-gated, credit-based, fixed-latency — you will assign wrong protocol semantics and miss backpressure deadlock scenarios |
| `reference/interface-patterns.md` | Broadcast, conditional fan-out, interleave+combine, priority mux, hash mapping, AND-tree barrier — you will miss data distribution paths and routing corner cases |
| `reference/computation-patterns.md` | CAM-by-RAM, one-hot encode/decode, MOESIF decoder, upgrade/replacement flag, owner detection — you will miss algorithmic corner cases in compute logic |
| `reference/structural-patterns.md` | Template replication, generate-for, generate-if, output aggregation (OR/AND/mux) — you will miss parametric corner cases and generate-block interactions |
| `reference/cdc-patterns.md` | Single domain, 2-FF synchronizer, async FIFO, handshake synchronizer, CDC detection checklist — you will miss metastability paths and cross-domain timing bugs |
| `reference/debug-patterns.md` | translate_off assertions, compile-time parameter guards, mutual exclusion assertions, unused tie-off — you will miss verification-only constructs that affect simulation behavior |
| `reference/defect-signatures.md` | Code shapes that are bugs — latch inference, combinational loops, unsynchronized crossings, X-optimism, parameter-boundary degeneracy — organized by which engine can actually catch each one. Defects are not confined to a subsystem, so this is read for every module |
| `reference/stream-protocol-patterns.md` | Trigger: valid/ready/stall/spill/skid/fall-through/fork/join signals, or `cc_stream`-style module structure — you will misclassify stream topologies (register vs spill vs skid vs fall-through) and miss the valid-hold rule and single-beat absorb limits |
| `reference/id-tracking-patterns.md` | Trigger: ID/tag/outstanding/credit/in-flight naming, or a queue sized to a count not a data width — you will misclassify in-flight tracking structures (ID queue, credit counter, outstanding counter) and miss the tag-reuse-while-in-flight defect |

### Tier 2 — read when the trigger fires

Evaluate every trigger below against the Phase 1 port/parameter inventory and the RTL source. **Triggers are inclusive: when in doubt, read the file.** A module can fire several at once. Record in your output which triggers fired and which did not — "evaluated, did not fire" is a finding; silence is not.

| Reference File | Trigger — read it if ANY of these hold |
|---|---|
| `reference/cache-coherence-patterns.md` | A name matches `tag\|way\|set\|assoc\|lru\|plru\|rrpv\|victim\|evict\|coh\|mesi\|moesi\|shar\|dir\|mshr\|miss\|pending\|wbuf\|store_buf\|refill\|snoop\|bank\|row_open\|refresh\|ecc\|secded\|syndrome`; or an array's first dimension is an associativity parameter |
| `reference/pipeline-control-patterns.md` | A name matches `stall\|kill\|flush\|squash\|redirect\|bypass\|forward\|hazard\|scoreboard\|rob\|issue\|rename\|commit\|retire\|replay\|mispredict\|credit\|skid\|spill`; or a counter is sized `$clog2(DEPTH+1)` (credit counter pattern); or the module has more in-flight transaction registers than pipeline stages; or a valid-ready interface has a 2-deep register path (possible skid buffer) |
| `reference/noc-interconnect-patterns.md` | A name matches `vc\|flit\|credit\|route\|xbar\|crossbar\|arb\|alloc\|grant\|gnt\|req_in\|req_out\|router\|dest_id\|qos\|outstanding\|deinterleav`; or the module fans several sources into fewer destinations; or an ID field has different widths on its two sides |
| `reference/arithmetic-datapath-patterns.md` | A name matches `mul\|div\|sqrt\|fma\|mac\|alu\|fp_\|float\|fixed\|quant\|round\|sat\|norm\|lzc\|clz\|cordic`; or a port carries a fraction or exponent field; or a width relation matches one of that file's Width Laws |
| `reference/dft-lowpower-patterns.md` | A name matches `scan\|test_mode\|dft\|test_en\|iso_en\|ret_n\|nsleep\|pwr\|clk_byp\|jtag\|tck\|tms\|tdi\|tdo\|bist\|ema\|shadow\|lockstep\|aon\|clkmgr\|rstmgr`; or Phase 1 reports a clock gate or reset synchronizer; or **a control port is threaded down through hierarchy but never read by any `always` block** |

## Procedure

### Step 1: Load and Consolidate

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect analysis caused by skipping reference material is the #1 source of downstream review findings.

Read Phase 1 output and the RTL source. Build a consolidated table from structural facts only:

| Element | From | Details |
|---------|------|---------|
| FSM reg: main_fsm | Phase 1 | 4-bit binary, states: IDLE/ACTIVE/DONE/ERR |
| FSM reg: timeout_fsm | Phase 1 | 8-bit counter-style, not a classic FSM |
| Port group: rx_stream | Phase 1 | valid-ready signal group |
| CDC: cfg_bus → main_clk | Phase 1 | 2-FF synchronizer found |
| Counter: credit_cnt | RTL scan | $clog2(DEPTH+1)-bit up/down — possible credit counter |

### Step 2: Classify by Category

Work through each category in the taxonomy below. For each category:

1. **Check RTL signatures** against the module source
2. **Match to Phase 1 evidence** — does the Phase 1 description align with your classification?
3. **Assign confidence**: `DEFINITE` (signature matches perfectly from structure alone), `LIKELY` (strong structural evidence, minor ambiguity), `POSSIBLE` (could be this pattern but alternative interpretations exist), `PRELIMINARY` (pattern identified structurally but requires behavioral confirmation — flow control type, error activation, domain-specific pipeline behavior, defect reality, design rationale). Mark PRELIMINARY items for Phase 3 back-annotation.
4. **State verification implication**: for each pattern, what must be tested?

### Step 3: Resolve Conflicts

If your classification contradicts a Phase 1 claim:
- Document the conflict explicitly
- Re-read the RTL to determine which is correct
- If RTL confirms your classification → mark the Phase 1 claim as `[CORRECTION NEEDED]`
- If you cannot resolve → mark as `[CONFLICT: needs human review]`
- Design intent is sourced from the referenced pattern entries — never invented; when a pattern's intent does not fit the module, that mismatch is itself a finding to record

### Step 4: Classify Unclassified Elements

Phase 1 may have tagged items as UNTOUCHED, UNCLASSIFIED, or UNKNOWN. For each:
- Does it match a pattern in the taxonomy?
- If yes: classify and state why Phase 1 missed it
- If no: mark as `[REMAINING UNKNOWN]` with description — this is a gap for Phase 4 audit

## Pattern Taxonomy

For each pattern, the RTL signature is what to search for. The verification implication is what the pattern demands in testing.

### FSM Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Moore FSM** | Outputs depend ONLY on `state_q`, assigned outside the case block or in a separate always_comb | Outputs stable per state — test output values in each state |
| **Mealy FSM** | Outputs assigned inside the case block WITH input signal conditions | Outputs can change mid-cycle — test input-dependent output glitch windows |
| **Binary encoding** | State values: 0,1,2,3... | All 2^N states valid? Test illegal state recovery |
| **One-hot encoding** | State values: 1,2,4,8... or width == #states | Test single-bit flip errors (one-hot violation detector) |
| **Gray encoding** | State values: 0,1,3,2,6,7,5,4... | CDC-safe state transfer — test metastability recovery |
| **Implicit default** | `default: next_state = IDLE` | Safe recovery from illegal state — inject illegal states and verify recovery |
| **No default** | `default: next_state = state_q` or no default clause | Deadlock risk on illegal state — MUST test illegal state behavior |
| **Registered output** | `always_ff @(posedge clk) out <= f(state_q, inputs)` | Output delayed 1 cycle from state change — account for in timing |
| **Combinational output** | `assign out = (state == ACTIVE)` or `always_comb out = f(state)` | Output immediate — no timing margin from state change to output |

### Storage Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Synchronous FIFO** | `reg [W-1:0] mem[0:D-1]`, `wr_ptr`, `rd_ptr` on same clock, `full = (wr_ptr+1==rd_ptr)` | Test full→not-full, empty→not-empty transitions, wrap-around, simultaneous read+write |
| **Async FIFO** | Dual-port RAM, gray-code `wr_ptr` on write clock, gray-code `rd_ptr` on read clock, 2-FF synchronizers | Test metastability on pointer crossing, CDC latency, full/empty accuracy across domains |
| **Register file** | `reg [W-1:0] rf[0:N-1]`, read addr + write addr with write enable | Test read-during-write (same address), multi-port conflicts |
| **Simple pipeline reg** | `always_ff @(posedge clk) data_q <= data_d;` (no condition) | 1-cycle delay — data integrity across clock cycles |
| **Skid buffer** | 2-deep pipeline: `data_q, data_qq`, with mux selecting `data_qq` when stalled | Test: accept last beat while output stalled, resume without data loss |
| **Gated pipeline** | `always_ff @(posedge clk) if (enable) data_q <= data_d;` | Test enable deassert during transaction — does data hold or drop? |
| **Dual-clock RAM** | `always @(posedge clk_a) if (we_a) mem[addr_a] <= data_a; always @(posedge clk_b) data_b <= mem[addr_b];` | Read-write collision, metastability on simultaneous access |

### Counter Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Up counter** | `counter <= counter + 1` with enable | Test overflow behavior (saturate? wrap? sticky?) |
| **Down counter** | `counter <= counter - 1` with enable | Test underflow behavior |
| **Saturating counter** | `counter <= (counter < MAX) ? counter + 1 : MAX` | Test exactly-at-MAX, exceeded-MAX behavior |
| **LFSR** | `counter <= {counter[W-2:0], feedback}`, `feedback = counter[3] ^ counter[2]` | Test seed values, lock-up state (all-zeros for XOR LFSR), period length |
| **Gray counter** | `counter_gray <= counter_bin ^ (counter_bin >> 1)`, `counter_bin <= counter_bin + 1` | CDC-safe — test single-bit-change property, metastability |
| **Timeout counter** | Counts cycles until threshold, asserts timeout flag | Test: exact threshold, threshold-1, threshold+1 |

### Arbitration Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Fixed priority** | Priority encoded in if-else chain: `if (req[0]) grant=0; else if (req[1]) grant=1; ...` | Test starvation of low-priority requesters |
| **Round-robin** | `priority` register rotates: `priority <= priority + 1`, grant from rotated priority | Test fairness — each requester gets exactly 1/N grants over long run |
| **Weighted round-robin** | Counter per requester decremented on grant, reloaded at 0 | Test weight accuracy — higher weight gets proportionally more grants |
| **Age-based** | Age counter per requester, highest age wins | Test that age prevents indefinite starvation |
| **Lottery/token** | Token passes among requesters; requester with token gets grant | Test token loss/deadlock, stuck token |

### Flow Control Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Valid-ready (AXI-Stream)** | `valid` must not depend on `ready` for assertion; `ready` may wait for `valid` | Test: valid asserted, ready low → drops valid before handshake → protocol violation |
| **Credit-based** | `credits <= credits - 1` on send, `credits <= credits + ret_credits` on return | Test credit exhaustion recovery, credit leak (mismatched inc/dec), wraparound |
| **Skid buffer** | 2-entry pipeline, inserts bubble on stall, absorbs 1 beat of backpressure | Test: output stalls for exactly 1 cycle, >1 cycle |
| **Pause/resume** | Pause signal gates clock enable or data valid | Test: pause during transaction, pause between transactions, resume timing |

### Reset and Initialization Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Async reset, sync deassert** | `always_ff @(posedge clk or negedge rst_n)` with `rst_n_sync` synchronizer on deassert | Test: reset assertion during transaction, deassert near clock edge (recovery/removal) |
| **Power-on FSM** | FSM starts in INIT state, sequences through config writes before going IDLE | Test: all INIT states reached from reset, no direct reset→IDLE |
| **Self-clearing init** | Register set on reset, cleared after first transaction or first N cycles | Test: read init register before and after clearing |
| **Configuration load** | Register file loaded from external interface before module becomes ready | Test: transactions attempted before config complete, partial config |

### Bus/Interface Protocol Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **AXI4 Full** | 5 channels: AW, W, B, AR, R. `awvalid/awready`, `wvalid/wready/wlast`, `bvalid/bready`, `arvalid/arready`, `rvalid/rready` | Test: out-of-order transactions, read-write ordering, burst types (FIXED/INCR/WRAP), narrow transfers |
| **AXI4-Lite** | Simplified AXI: no burst, no cache, no protection signals | Test: 1-beat transactions only, no burst length >1 |
| **AXI4-Stream** | `tvalid/tready/tdata/tkeep/tlast` | Test: back-to-back transfers, tkeep byte enables, tlast timing |
| **APB** | `psel/penable/paddr/pwrite/pwdata/prdata/pready` | Test: PSEL→PENABLE timing (1 cycle min), PREADY wait states, back-to-back transfers |
| **Custom streaming** | Valid-data protocol with non-standard signal names | Test: derive AXI-Stream-like rules from RTL behavior, test edge cases |

### CDC Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **2-FF synchronizer** | `sync_ff1 <= async_sig; sync_ff2 <= sync_ff1;` on destination clock | Test: metastability injection, MTBF calculation, pulse width > 2 dest clock periods |
| **Pulse synchronizer** | Toggle flop in src domain, 2-FF sync + XOR edge detect in dest domain | Test: pulse spacing > 2 src cycles (back-to-back pulses lost), min pulse width |
| **Handshake synchronizer** | req→2-FF→ack→2-FF handshake | Test: full handshake latency, req-ack timeout |
| **Async FIFO** | Gray-code pointers + dual-port RAM + 2-FF sync of pointers | Test: simultaneous push+pop, full→empty recovery, clock frequency ratio extremes |
| **Multi-cycle path (MCP)** | Signal captured N cycles after launch, no handshake | Test: N-cycle timing, what happens if N is too short? |

### Data Manipulation Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Mux** | `assign out = sel ? a : b;` or case-based mux | Test: all select values, select transitions while data stable |
| **Encoder/Decoder** | `case (encoded) VALUE_0: decoded = 8'h01; ...` | Test: all code values, illegal code values (for decoder) |
| **CRC generator** | Shift register with XOR feedback taps | Test: known-good CRC vectors, single-bit errors, burst errors |
| **Parity/ECC** | XOR tree for parity, more complex logic for ECC | Test: no-error, single-bit error, double-bit error (if ECC), error injection |
| **Barrel shifter** | `out = (data << shift_amt) \| (data >> (WIDTH - shift_amt))` | Test: all shift amounts 0 to WIDTH-1, shift amount > WIDTH |
| **Endianness swap** | `out = {data[7:0], data[15:8], data[23:16], data[31:24]}` | Test: all byte lanes verify correct byte reordering |

### Error Handling Patterns

| Pattern | RTL Signature | Verification Implication |
|---------|---------------|-------------------------|
| **Timeout detection** | Counter that starts on event, asserts `timeout` when threshold reached | Test: exactly threshold, threshold-1, threshold+1, timeout disable |
| **Error accumulation** | `err_count <= err_count + 1` on error condition | Test: counter saturation, read-clear behavior, simultaneous error+read |
| **Interrupt generation** | `intr_o <= error_cond;` or sticky interrupt register | Test: interrupt assertion, clear mechanism, level vs edge |
| **Attempt-then-abort** | FSM: retry N times, then assert error | Test: exactly N retries, N+1 (no abort), N-1 (premature abort) |

### Step 5: Cross-Reference and Conflict Resolution

For each classification, verify against Phase 1:

| Check | Method |
|-------|--------|
| FSM type matches Phase 1 encoding | Binary encoding in Phase 1 should match binary FSM classification |
| Port group protocol matches Phase 1 group | Phase 1 port grouping should be consistent with protocol classification |
| CDC pattern matches Phase 1 boundaries | Every CDC crossing from Phase 1 should be classified to a synchronizer pattern |
| Child module count matches Phase 1 hierarchy | Phase 1 child list should account for every pattern-relevant sub-module |

Save behavioral verification for Phase 3. A mismatch between your classification and Phase 1 is a finding; the absence of behavioral confirmation is expected and marked `[PENDING Phase 3]`.

### Step 6: Reconstruct Design Rationale

Everything up to here answers *what the module is*. This step answers *why it is that way* — the constraints the designer worked under and the alternatives they rejected. That reconstruction is what tells a verifier which corners are load-bearing and which are incidental.

**Do not do this per pattern.** A rationale attached to a single pattern degenerates into restating the taxonomy ("a FIFO is used to buffer data"). The signal is in **co-occurrence**: which patterns appear *together*, and what constraint explains the combination.

Work from the classification table you just built:

1. **Group co-occurring patterns.** Gray-code pointers + 2-FF synchronizers + dual-port RAM is one group, not three findings.
2. **Name the constraint that explains the group.** What requirement forces all of these at once? (Above: cross-domain transfer at throughput too high for a handshake.)
3. **Name the alternative that was rejected, and the cost that rejected it.** Every structure in the reference files documents what it gives up; use it. (Above: a handshake synchronizer — rejected on latency.)
4. **Derive what that makes fragile.** The rejected alternative's absence is usually where the corner cases live.

Also record, explicitly:

- **Parameters the design trusts but does not check.** A width, count, or ratio that several places assume are consistent, with no assertion enforcing it, is a latent integration bug and a coverage target.
- **Assertions the designers wrote themselves.** These mark where the authors already knew they were exposed. A design that asserts against its own counter overflow is telling you where to aim. When auditing a *derivative* design, a missing assertion that the original had is itself a finding.
- **Where the RTL is more general than it needs to be**, and where it is less. Both indicate the designer's model of what will change.

Confidence rules: a rationale is `SUPPORTED` when a comment, assertion, or parameter guard in the RTL states it; `INFERRED` when only the structure implies it. Mark every entry. **An inferred rationale is a question for the designer, not a conclusion** — carry it into Phase 4 as such.

## Output Format

Write to the specified output path:

```markdown
# Pattern Classification: <module_name>

## 1. FSM Classification

| FSM Register | Type | Encoding | States | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|-------------|------|----------|--------|------------|----------------|----------------------|-------------------------|
| main_fsm | Moore | Binary | IDLE, PROC, DONE, ERR | DEFINITE | ✅ | [PENDING Phase 3] | Test illegal state recovery |

## 2. Storage Classification

| Structure | Type | RTL Evidence (line) | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|-----------|------|---------------------|------------|----------------|----------------------|-------------------------|
| data_buffer | Sync FIFO, 8-deep | Line 142: `reg [31:0] mem[0:7]` | DEFINITE | ✅ | [PENDING Phase 3] | Test full/empty, wrap-around |

## 3. Counter Classification

| Counter | Type | RTL Evidence (line) | Verification Implication |
|---------|------|---------------------|-------------------------|
| cycle_cnt | Saturating up | Line 89: `cnt <= (cnt < MAX) ? cnt + 1 : MAX` | Test overflow behavior at MAX |

## 4. Arbitration Classification

| Arbiter | Type | RTL Evidence (line) | Verification Implication |
|---------|------|---------------------|-------------------------|
| port_arb | Round-robin | Line 201: rotating priority register | Test fairness over 1000 grants |

## 5. Flow Control Classification

| Mechanism | Type | RTL Evidence (line) | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|-----------|------|---------------------|------------|----------------|----------------------|-------------------------|
| rx_backpressure | FIFO-full | Line 178: `in_ready_o = ~full` | PRELIMINARY | — | [PENDING Phase 3] | Test consumer stall → producer stall chain. Phase 3 must confirm backpressure type by tracing condition chain from `full` signal to root cause. |

## 6. Bus/Interface Classification

| Port Group | Protocol | RTL Evidence (line) | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|-----------|----------|---------------------|------------|----------------|----------------------|-------------------------|
| rx_stream | AXI4-Stream | Lines 34-38: tvalid/tready/tdata/tlast | DEFINITE | ✅ Port group from Phase 1 | [PENDING Phase 3] | Test back-to-back, tlast timing |

## 7. CDC Classification

| Crossing | Pattern | RTL Evidence (line) | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|----------|---------|---------------------|------------|----------------|----------------------|-------------------------|
| cfg_bus→main_clk | 2-FF synchronizer | Lines 142-143: `sync[0]<=cfg; sync[1]<=sync[0]` | DEFINITE | ✅ CDC from Phase 1 | [PENDING Phase 3] | Test metastability injection |

## 8. Reset/Init Classification

| Mechanism | Type | RTL Evidence (line) | Verification Implication |
|-----------|------|---------------------|-------------------------|
| main_reset | Async assert, sync deassert | Line 12: posedge clk or negedge rst_n + sync chain | Test recovery/removal timing |

## 9. Data Manipulation Classification

| Structure | Type | RTL Evidence (line) | Verification Implication |
|-----------|------|---------------------|-------------------------|
| endian_swap | Byte reorder | Line 256: `{data[7:0], data[15:8], ...}` | Test all byte positions |

## 10. Error Handling Classification

| Mechanism | Type | RTL Evidence (line) | Confidence | Phase 1 Match? | Behavior Confirmation | Verification Implication |
|-----------|------|---------------------|------------|----------------|----------------------|-------------------------|
| watchdog | Timeout counter | Lines 301-310: cnt + timeout flag | PRELIMINARY | — | [PENDING Phase 3] | Test exact threshold, threshold±1. Phase 3 must confirm trigger condition and activation behavior. |

## 11. Unclassified / Remaining Unknowns

| Element | From | Why Unclassified | Recommended Action |
|---------|------|-----------------|-------------------|
| debug_reg | Phase 1 | Not referenced in RTL logic — may be tied off | Check if this is a debug probe or dead code |

## 12. Cross-Phase Conflicts

| Conflict | Phase 1 Claim | RTL Evidence | Resolution |
|----------|---------------|--------------|------------|
| Port count mismatch | Phase 1: 5 ports in rx group | RTL shows 6 ports at lines 34-40 | [CORRECTION: Phase 1] Add missing port to rx group |

## 13. Domain Pattern Classification

State every Tier 2 trigger and its outcome. "Evaluated, did not fire" is a finding; an omitted row is indistinguishable from an oversight.

| Tier 2 File | Trigger Fired? | Evidence |
|---|---|---|
| pipeline-control-patterns | ✅ `stall_i`/`flush_i` on ports (lines 22, 24) | Read |
| cache-coherence-patterns | ❌ no matching names, no assoc-dimensioned array | Not read |

Then classify what the fired files cover. Include the width relation or structural law that identified the pattern, not just its name:

| Structure | Domain Pattern | Identified By | RTL Evidence (line) | Verification Implication |
|-----------|---------------|---------------|---------------------|-------------------------|
| `credit_cnt` | Credit-based flow control | Width `$clog2(DEPTH+1)` = counts 0..DEPTH inclusive | Line 88 | Assert sent−returned==occupied across whole sim; reset value must be DEPTH, not 0 |
| `arb_state` | Matrix arbiter | Upper triangle only in flops (6 for 4 ports, not 16); diagonal tied 1 | Lines 140-160 | Update must not fire when grant is all-zero or grant was not accepted downstream |

## 14. Suspected Defects

From `reference/defect-signatures.md`. **The exposure class is mandatory** — it says which engine can prove the defect, and "add a test" is the wrong recommendation for most of this table.

| Defect | Code Shape Found | RTL Evidence (line) | Exposure Class | How To Confirm |
|--------|-----------------|---------------------|----------------|----------------|
| Unsynchronized crossing | `cfg_q` (clk_cfg) read directly in `always_ff @(posedge clk_core)` | Line 210 | Physical timing — invisible to functional sim | CDC tool; no functional test can catch this |
| Parameter boundary degeneracy | `[$clog2(DEPTH)-1:0]` with no guard; `DEPTH=1` yields `[-1:0]` | Line 41 | Only at untested parameter values | Elaborate at DEPTH=1 and DEPTH=2 |
| Incomplete reset | `err_cnt_q` assigned in the block but absent from the reset branch | Line 178 | Simulator optimism | X-prop sim; RTL and gate-level will disagree |

If none found, say what you searched for and why it did not apply. Do not leave this section empty.

## 15. Design Rationale

From Step 6. Group **co-occurring** patterns; do not restate individual patterns.

| Co-occurring Patterns | Inferred Constraint | Alternative Rejected (and why) | What This Makes Fragile | Confidence |
|---|---|---|---|---|
| Gray-code pointers + 2-FF sync + dual-port RAM | Cross-domain transfer at a rate a handshake cannot sustain | Handshake synchronizer — round-trip latency per transfer | Pointer wrap boundary; any future change adding a non-Gray-coded crossing | INFERRED |
| Byte-granular write mask + 2-entry buffer + hard overflow assertion | Absorb store-to-array latency only, not queue depth | A real FIFO — depth 3 is a hard structural limit, not tunable | Any change raising store issue rate overruns a limit that only an assertion guards | SUPPORTED (assertion at line 96 states it) |

**Parameters trusted but unchecked:**

| Parameter Relation Assumed | Assumed Where | Enforced By | Risk |
|---|---|---|---|
| `NUM_PORTS == 2*NUM_CORES + NUM_ACC` | Port sizing (line 50); presence gate (line 166) | Nothing in RTL | Integrator picking an inconsistent combination gets silently wrong port mapping |

**Designer-authored assertions** — where the authors already knew they were exposed:

| Assertion | Line | What It Reveals |
|---|---|---|
| `assert(cnt != '1) else $error("overflow")` | 74 | The counter is deliberately non-saturating; overflow is a real reachable concern, and its absence in a derivative design would be a red flag |
```

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Classifying by signal name, not RTL behavior | "skid_buffer" in signal name doesn't make it a skid buffer — verify the 2-deep pipeline structure |
| Treating a counter as an FSM | If the register's "state transitions" are just `counter + 1`, it's a counter, not an FSM |
| Missing CDC patterns because they use non-standard naming | Search for any signal crossing clock domains, regardless of whether it's called `sync_*` |
| Classifying without checking Phase 1 | Every classification must trace back to a Phase 1 structural element or RTL evidence |
| Marking everything DEFINITE | If you can't confirm from structure alone, mark PRELIMINARY. Phase 3 will refine it with behavioral data. Structural pattern matching is not the same as behavioral confirmation |
| Listing "none found" without searching | For each taxonomy category, explicitly state what you searched for and why nothing matched |
| Skipping reference files | The #1 root cause of misclassification and incomplete analysis. Every pattern missed because you didn't read the reference taxonomy becomes a verification gap downstream. Read ALL Tier 1 files before touching the RTL. |
| Skipping verification implications | Every pattern row in the output must have a verification implication |
| Reading Tier 1 and never evaluating Tier 2 | Tier 2 triggers are part of the mandatory read, not optional extras. Evaluate every one and record the outcome — an unevaluated trigger and a trigger that did not fire look identical in the output |
| Treating the taxonomy as the complete set of patterns | Every reference file says it is not exhaustive. A structure you cannot name still goes in §11 with its width relations and control mechanism recorded — an unnamed structure documented precisely is more useful than a wrong label |
| Writing design intent per pattern | Intent per pattern degenerates into restating the taxonomy. Rationale comes from **co-occurrence** — which patterns appear together, and what constraint forces the combination |
| Reporting a defect without its exposure class | Most defects in the signature file survive functional simulation. "Add a test" is wrong for a metastability or X-optimism bug. Name the engine that can actually prove it |
| Stating an inferred rationale as fact | Mark every rationale SUPPORTED or INFERRED. An inferred one is a question for the designer that Phase 4 must carry forward, not a conclusion |

## Quick Reference

| Pattern Category | Key Search Terms |
|-----------------|-----------------|
| FSM | `localparam`, `case (state`, `next_state`, encoding: `= N'd` |
| FIFO | `mem[`, `wr_ptr`, `rd_ptr`, `full`, `empty` |
| Counter | `+ 1`, `- 1`, `<= MAX`, LFSR feedback XOR, gray code XOR |
| Arbiter | `grant`, priority encoded in if-else chain, rotating `priority` |
| CDC | Signal sampled by clock A, driven by clock B, `sync[`, 2-FF chain |
| Skid buffer | 2 register stages with mux on stall condition |
| CRC/ECC | XOR tree, polynomial constant, parity XOR |

### Width laws — identify a structure before reading its logic

A width relation often names the structure even when every signal is called `a`, `b`, `t0`. Check these before deep-reading:

| Width relation | Implies |
|---|---|
| `out_w == a_w + b_w` | Multiplier (any internal architecture) |
| `out_w == $clog2(in_w + 1)` | Popcount or leading-zero counter (`+1` represents the all-zero case) |
| counter is `$clog2(N + 1)` | Occupancy count 0..N inclusive — credit counter, per-ID transaction count, pending count. Sized `$clog2(N)` it wraps at exactly full |
| two width params differ by `+ $clog2(M)` | N:1 fan-in; the extra bits are a return-routing tag |
| per-set state is `ways-1` / `ways` / `ways*(ways-1)/2` | Tree PLRU / NRU / matrix true-LRU respectively |
| pointer one bit wider than its index needs | Circular buffer using the extra MSB to tell full from empty |
| two same-width outputs, one shifted by 1 | Carry-save adder |
| internal exponent one bit wider than the IEEE field | Recoded floating-point format |

Full derivations and the verification implication of each are in the Tier 2 files.
