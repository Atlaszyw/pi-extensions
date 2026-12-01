# Backpressure Mechanism Taxonomy

Complete classification of backpressure (flow control) mechanisms in RTL designs.

## Decision Tree

```
Module provides explicit ready/accept output?
├── YES
│   ├── ready = ~full → FIFO-full backpressure
│   │   └── Deadlock: circular FIFO chain
│   ├── ready = (credit > 0) → Credit-based
│   │   └── Deadlock: credit return path broken
│   └── ready = ~busy → FSM-gated
│       └── Deadlock: FSM stuck in wrong state
├── NO
│   ├── Module has busy_o that upstream checks → Busy-gated valid
│   ├── Fixed-cycle contract → Fixed-latency (implicit)
│   └── No signal at all → Valid-only (data loss on overflow)
```

## Mechanism Details

### FIFO-Full
```
Condition chain: consumer ready=0 → rd_ptr stuck → write-rd=gaps fills → full=1 → producer ready=0
```
**Deadlock**: Circular chain A→B→C→A, all full. None can drain.
**Mitigation**: Credit-based or skid buffer to break cycle.

### FSM-Gated
```
Condition chain: shared resource busy → FSM in BUSY/WAIT → busy_o=1 → upstream stalls
```
**Stall duration**: Counter-based (INIT for rows_lp cycles) or state-dependent (READ_FULL for rows_per_set_lp cycles).
**Deadlock risk**: LOW at module level. FSM always reaches READY (unless counter logic is broken). HIGH if external dependency (waiting for signal that never arrives).

### Credit-Based
```
Condition chain: credit_cnt==0 → ready=0 → producer stalls → credit_return arrives → ready=1
```
**Initial credits**: Usually `buffer_depth`.
**Deadlock**: Consumer must eventually return credits. Broken return path → permanent stall.

### Busy-Gated Valid (Implicit)
```
Module has busy_o (state-driven). No ready. Upstream expected to check busy_o before asserting valid.
```
**Risk**: Upstream ignores busy, asserts valid anyway → data consumed in wrong state → corruption.

### Valid-Only (No Backpressure)
```
No ready. No busy. Data asserted on valid, consumed if module can, dropped otherwise.
```
**Consequence**: Data loss on overflow. Only safe if upstream guarantees timing (spacing between valid pulses).

### Fixed-Latency (Implicit Backpressure)
```
No handshake. Fixed N cycles from valid to output. Upstream must wait N cycles between valid pulses.
```
**Safe if**: Upstream respects the minimum gap. Otherwise: data corruption.

## Root Cause Tracing Method

1. Start at the signal that blocks input (busy_o, ready=0, etc.)
2. Write its RTL assignment: `assign busy_o = (state_r != READY);`
3. If RHS contains a register (state_r), trace what drives THAT register
4. Continue until you reach a resource constraint (SRAM port, FIFO depth, counter limit)
5. That resource is the root cause

Example:
```
busy_o = (state_r != READY)
  → state_r = READ_FULL (while iterating rows)
  → state stays READ_FULL until cnt == rows_per_set_lp-1
  → cnt increments each cycle
  → Root cause: SRAM bandwidth limits to 1 read per cycle, rows_per_set_lp rows need serial reads
```
