---
name: analyzing-structural-topology
description: Use when a subagent is dispatched to extract the structural topology of an RTL module — ports, parameters, clock/reset domains, parent/child hierarchy, and FSM state register locations. Do not use for behavioral analysis or transaction tracing.
---

# Analyzing Structural Topology

## Overview

Extract the static structural skeleton of an RTL module — what it connects to, what controls its shape, and where its state registers live. This is the foundation layer: every subsequent analysis phase depends on a correct port inventory, clock map, and FSM register catalog.

**Core principle:** Catalog structure without interpreting behavior. An FSM register is located and named here; its transitions are analyzed in the behavioral phase.

## When to Use

Your orchestrator dispatched you for Phase 1 of `ramping-up-on-legacy-rtl`. You are given an RTL module path and possibly a parent module path. You must produce `phase1_topology.md`.

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the pattern taxonomies, decision trees, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect classifications, miss critical patterns, and waste downstream verification effort.

**Gate check:** Before you write a single line of analysis output, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/hierarchy-patterns.md` | Direct instantiation vs generate-for arrays vs generate-if conditional blocks; conditional-flag and else-block documentation patterns — misclassifying a generate-for as a single instance will break every child count and parameter override downstream |
| `reference/parameter-classification.md` | External parameters vs derived localparams, parameter override patterns (segment/derived/type adaptation), safety parameters for zero-width prevention — confusing a localparam for a parameter will produce incorrect override analysis in the parent trace |
| `classifying-design-patterns/reference/` | Pattern-index quick-scan: when a structure does not name itself, scan the pattern library's entry tables for a structural-signature match (width laws, queue sizing, synchronizer chains, arbiter encodings). Match structure signatures only — catalog structure without interpreting behavior; transitions and flow control belong to Phases 2/3 |
| `ramping-up-on-legacy-rtl/reference/rtlq-usage.md` | rtlq commands (`rtlq`, from the dv-tools package; MCP `rtl_*`) that mechanically give the instance tree, the port inventory, resolved parameter values (incl. `$clog2` results and `localparam` flags), the always-block list with clocks and resets, and state registers with file:line. Use them to make Steps 1, 3, 4, and 6 *mechanical* instead of grep-guessed — a port missed on a continuation line or an FSM register not named `state` is exactly the gap rtlq closes. If slang is unavailable, fall back to the grep patterns below |

## Procedure

### 1. Module Declaration

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect analysis caused by skipping reference material is the #1 source of downstream review findings.

Read the module's first 100-200 lines. Extract:
- Module name and parameter list
- Every port declaration (`input`, `output`, `inout`)
- For each port: direction, width (resolve parameterized widths), any default value

### 2. Port Grouping

Group ports by shared naming prefix. Heuristics (in priority order):

| Prefix pattern | Likely protocol | 
|----------------|-----------------|
| `*_awvalid`, `*_awready`, `*_awaddr`, `*_wdata`, `*_wstrb`, `*_bvalid`, `*_arvalid`, `*_rdata` | AXI4 Full |
| `*_awvalid`, `*_wready`, `*_bvalid` (fewer channels) | AXI4-Lite |
| `*_tvalid`, `*_tready`, `*_tdata`, `*_tlast`, `*_tkeep` | AXI4-Stream |
| `*_paddr`, `*_pwrite`, `*_psel`, `*_penable`, `*_pwdata`, `*_prdata`, `*_pready` | APB |
| `*_valid`, `*_ready`, `*_data` (not AXI prefixed) | Generic valid/ready |
| `*_req`, `*_gnt`, `*_ack` | Request-grant-acknowledge |
| `*_addr`, `*_wdata`, `*_rdata`, `*_wr`, `*_rd` | Custom memory-mapped |
| `*_cfg*`, `*_ctrl*`, `*_stat*` | Configuration/status (likely APB or CSR) |
| `*_int*`, `*_irq*` | Interrupt |
| `clk*`, `*_clk` | Clock |
| `rst*`, `*_rst*`, `*_reset*` | Reset |
| No prefix, standalone names | Classify by width and surrounding context |

If a port has no clear prefix, group it with ports of similar width and neighboring declaration lines.

### 3. Parameter Inventory

List every `parameter` in the module declaration. For each:
- **Name** and **default value**
- **Guessed role**: width control (e.g., `DATA_WIDTH`), depth control (e.g., `FIFO_DEPTH`), feature gate (e.g., `ENABLE_ECC`, `PIPELINE_STAGES`), address width, timeout value
- Guess role by scanning where the parameter is used in the module body

### 4. Clock and Reset Domains

1. **Find all clock signals**: every input port named `*_clk` or `clk*`. Also check for `posedge`/`negedge` in `always_ff` blocks — these reveal clock usage.
2. **Find reset per clock**: each `always_ff` block's reset condition reveals which reset signal pairs with which clock.
3. **Identify reset type per domain**:
   - `always_ff @(posedge clk or posedge rst_n)` → async reset, active-high
   - `always_ff @(posedge clk or negedge rst_n)` → async reset, active-low
   - `always_ff @(posedge clk) if (!rst_n)` → sync reset
4. **CDC detection**: any signal assigned in `always_ff @(posedge clk_a)` block that is read in `always_ff @(posedge clk_b)` block → cross-domain path. Also check: input port driven by one clock read by logic on another clock.
5. **Multi-clock summary**: if >1 clock, list each domain and the CDC signals crossing between them.

### 5. Hierarchy

**Parent (if known):**
Search the parent module file for instantiation of this module:
```
<this_module_name> #(
  .PARAM1(value1),
  ...
) <instance_name> (
  .port_name(signal_name),
  ...
);
```
Record: parent module name, instance name, parameter overrides (if different from defaults).

**Children:**
Scan for all instantiation patterns:
```
<child_module> #(...) <inst_name> (...);
```
For each: module type, instance name, parameter overrides.

### 6. FSM State Register Scan

Search for state machine register patterns. DO NOT analyze transitions.

**Detection signatures:**
1. **Named state parameters**: `localparam [WIDTH-1:0] IDLE = 4'd0, ACTIVE = 4'd1, ...` → strong FSM signal
2. **State registers**: `reg [WIDTH-1:0] state_q, state_d;` or `state_r`, `cur_state`, `next_state`, `fsm_state`
3. **Case-on-state**: `case (state_q)` or `case (cur_state)` → confirms FSM usage
4. **Encoding style**: 
   - If `localparam` values are `0, 1, 2, 3...` → binary encoding
   - If values are `1, 2, 4, 8...` → one-hot encoding  
   - If values are `0, 1, 3, 2, 6, 7, 5, 4...` → gray encoding
   - If width == number of states → one-hot (no localparam needed)
5. **Decode registers**: `case (state) IDLE: next_state = ...` → FSM

For each FSM found, record: register name, width, localparam state names, encoding style.

**Important:** you may find multiple independent FSMs in the same module. Each gets its own entry.

## Output Format

Write to the specified output path using exactly these sections:

```markdown
# Structural Topology: <module_name>

## 1. Port Inventory

| Port Name | Direction | Width | Guessed Purpose | Protocol Group |
|-----------|-----------|-------|-----------------|----------------|
| ... | input | 32 | Data input from DMA | AXI4-Stream Rx |

## 2. Parameter Inventory

| Parameter | Default | Guessed Role | Used For |
|-----------|---------|-------------|----------|
| ... | 32 | Data width | Sets DATA_WIDTH throughout |

## 3. Clock and Reset Domains

### Domain 1: <clk_name>
- Reset: <rst_name>, type: sync/async, active: high/low
- Registers: N flip-flops in this domain

### Domain 2: <clk_name> (if present)
...

### CDC Paths
| Source Signal | Source Domain | Dest Domain | Suspected Synchronizer |
|---------------|---------------|-------------|----------------------|
| ... | clk_a | clk_b | Not found / 2-FF chain at line N |

## 4. Hierarchy

### Parent
- Module: <parent_module>, Instance: <inst_name>
- Parameter overrides: ...

### Children
| Instance Name | Module Type | Parameters Overridden |
|---------------|-------------|----------------------|
| ... | ... | ... |

## 5. FSM State Register Catalog

### FSM 1: <register_name>
- Width: N bits
- Encoding: binary / one-hot / gray
- States: IDLE(4'd0), ACTIVE(4'd1), ...
- Found at line: <line_number>

### FSM 2: ...
```

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Missing a port because it's declared on a continuation line | Read the full port list — SystemVerilog allows multi-line declarations |
| Guessing protocol from a single signal name | Check the full signal group before classifying the protocol |
| Missing a parameter used inside generate blocks | Scan `generate` / `ifdef` blocks for parameter references |
| Assuming all registers on a clock belong to one domain | Check the reset signal — same clock, different reset = different domain |
| Missing an FSM because it uses non-standard naming | Search for `case` statements with localparam references, not just `state_*` signal names |
| Counting a CDC path that's actually a static configuration signal | CDC = signal that toggles. Static config/strap signals are not CDC. |
| Skipping reference files | The #1 root cause of misclassification and incomplete analysis. Every pattern missed because you didn't read the reference taxonomy becomes a verification gap downstream. Read ALL reference files before touching the RTL. |

## Quick Reference

| Action | Search Pattern |
|--------|---------------|
| Find all registers | `reg\s+\[` or `reg\s+\w+;` (non-parameterized) |
| Find all always_ff blocks | `always_ff\s+@\(` |
| Find FSM state params | `localparam.*=.*'d` or `localparam.*=.*'h` |
| Find child instantiations | `^\s+\w+\s+#\(` then `\)\s+\w+\s+\(` |
| Find clock usage | `posedge\s+(\w+)` in always_ff blocks |
| Find reset type | After `posedge clk` look for `or` (async) or `if` (sync) |
