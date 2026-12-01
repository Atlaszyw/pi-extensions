# Pipeline Depth Analysis Reference

How to measure pipeline depth, classify stages, and identify structural hazards from RTL.

## Depth Formula

```
depth = count([R] and [F] nodes from first register AFTER input sample to last register BEFORE output valid)
```

The input port is a WIRE, not a register. The output port is also a wire. Count the clock-edge-triggered storage nodes BETWEEN them.

## Stage Type Classification

| Type | RTL Signature | Latency | Example |
|------|--------------|---------|---------|
| **Retiming** | `data_q <= data_d` (no logic between) | 1 cycle | Pipeline register |
| **Transform** | `result <= a + b` or `result <= a >> shift` | 1 cycle | ALU, shifter, encoder |
| **Buffer** | Data written to SRAM, read back | 1 cycle (read latency) | SRAM read port |
| **State-dependent** | `out <= (state==PROC) ? computed : 0` | 0-1 cycle | FSM-gated data path |
| **Accumulation** | Index-based accumulation: `accum[i] <= row_result[j]` | Variable | Multi-cycle CAM |

## Structural Hazard Detection

A **structural hazard** = two operations need the same hardware resource simultaneously.

**Detect by asking**: "Can operation A and operation B execute in the same cycle?"
- If yes → no hazard (fully pipelined or independent resources)
- If no → hazard exists (serialized by FSM or arbitration)

**Common hazards**:
| Resource | Hazard | Resolution |
|----------|--------|------------|
| 1RW SRAM | Read OR write, not both | FSM serializes; busy_o gates input |
| Single ALU | One op per cycle | Pipeline stages or time-multiplex |
| Shared bus | One master at a time | Arbiter + grant signals |

## Throughput Calculation

```
Throughput = 1 / max(stage_latency)  for pipelined designs
Throughput = 1 / total_latency       for blocking (non-pipelined) designs
```

**Pipelined example**: 4-stage pipeline, each stage 1 cycle → throughput = 1/cycle.
**Blocking example**: Multi-cycle read taking 3 cycles → throughput = 1/3 cycles.

## Latency Formula Derivation

For iterative multi-cycle operations:
```
latency = rows_per_set + 1
         = (N reads × 1 cycle each) + (1 cycle output valid)
```

The "+1" accounts for: final read data → tag check (comb) → valid register → output valid.

## Pre-Fetch Pattern

**Recognition**: `x_n = x + offset;` computed in current cycle, used next cycle via `x_r <= x_n`.
**Effect**: Reduces critical path. Computation can use full clock period instead of needing to fit within current cycle's combinational budget.
