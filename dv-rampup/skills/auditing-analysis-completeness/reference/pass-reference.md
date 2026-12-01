# Pass Reference Table

Quick reference for each audit pass: primary tool, search patterns, and success metric.

| Pass | Goal | Primary Tool | Key Search Patterns | Success Metric |
|------|------|-------------|-------------------|----------------|
| Pass 1 | Signal Completeness | grep for declarations | `^\s*(wire\|reg\|logic\|tri)\s+`; search inside `generate`/`endgenerate`; check module instantiation port connections | Every declared signal accounted for in at least one Phase document |
| Pass 2 | Always-Block Coverage | Count `always`/`always_ff`/`always_comb`/`always_latch` blocks; grep Phase docs for assigned signal names | `^\s*always(_ff\|_comb\|_latch)?\s`; cross-ref assigned signals with Phase 2 trace signals | Every always block classified by behavioral role |
| Pass 3 | Cross-Phase Consistency | Read Phase doc claim; grep RTL for evidence at claim point | Port names for direction check; `always_ff @(posedge` count for pipeline depth; FSM state names for state sequence; ready/valid signals for backpressure chain | Every claim traced to at least one RTL line number; zero unverified claims |
| Pass 4 | Pattern Completeness | Scan taxonomy vs RTL keywords per pattern category | Counter: `\+\s*1`; Synchronizer: `sync_\|_sync\|_dly\|_meta`; FSM: `case\|casez` on multi-bit reg; Arbiter: `grant\|priority`; FIFO: `wr_ptr\|rd_ptr\|full\|empty` | No missed pattern signatures; every "none found" confirmed by RTL re-scan |
| Pass 5 | Spec-to-RTL Gap | Compare spec text to RTL implementation; grep for surprise behaviors | Spec keywords matched against RTL; `// TODO\|// FIXME\|// ICEBOX`; unusual reset (`if.*reset.*else` scope); debug signals (`dbg_\|debug_\|probe_`) | Every spec claim checked; every surprise behavior documented |

## Tool Usage Notes

### Pass 1 — Signal Declaration Patterns

```bash
# Core declarations
grep -nE '^\s*(wire|reg|logic|tri)\s+(\[[^\]]+\]\s+)?\w+\s*[;,=]' module.sv

# Generate-block signals (need context)
grep -nE '(wire|reg|logic|tri)\s+(\[[^\]]+\]\s+)?\w+' module.sv | grep -v '^\s*//'

# Implicit wires from module instantiation — manual check:
# Look for .port_name( signal_name ) where signal_name has no prior declaration
```

### Pass 2 — Always Block Detection

```bash
# Count blocks
grep -cE '^\s*always(_ff|_comb|_latch)?\s' module.sv

# List blocks with line numbers
grep -nE '^\s*always(_ff|_comb|_latch)?\s' module.sv
```

### Pass 3 — Specific Checks

```bash
# Pipeline depth: count flip-flops on happy-path trace
grep -nE '<=.*;' module.sv | grep -v '^\s*//' | wc -l

# FSM state usage: check Phase 2 trace uses correct state names
grep -n 'state\|STATE' module.sv | head -20

# Backpressure chain: trace ready signal assignment to root
grep -nE '(ready_o|_ready)\s*[<=;]' module.sv
```

### Pass 5 — Surprise Discovery Patterns

```bash
# TODOs and incomplete code
grep -nE '//\s*(TODO|FIXME|HACK|ICEBOX|WORKAROUND)' module.sv

# Debug/probe signals
grep -nE '(dbg_|debug_|probe_|monitor_)' module.sv

# Partial reset: signals NOT in reset block
# Manual: list all registers, check which appear in reset clause
```

## Audit Quality Thresholds

| Metric | Red Flag | Expected |
|--------|---------|----------|
| Pass 1 signal coverage | <85% | ≥95% (ports + internal signals on trace paths) |
| Pass 2 block coverage | <80% of always blocks classified | ≥90% classified; 0 HIGH-priority blocks uncovered |
| Pass 3 mismatches | Zero mismatches | ≥1 mismatch (zero mismatches = insufficient scrutiny) |
| Pass 4 missed patterns | "None found" for every category | ≥1 missed pattern (counters or implicit FSMs are commonly missed) |
| Pass 5 gaps | Zero gaps reported | ≥1 gap or surprise (legacy RTL always has spec-RTL mismatch) |
