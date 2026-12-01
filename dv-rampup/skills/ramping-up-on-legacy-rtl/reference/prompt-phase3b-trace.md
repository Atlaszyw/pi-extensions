# Phase 3b: Single Flow Trace — Subagent Prompt

## Skill to Load
`analyzing-module-behavior`

## Operation Mode: TRACE ONE FLOW

Execute ONLY the flow tracing procedure (Phase B from the doer skill) for the single flow specified below. Do NOT discover other flows. Do NOT aggregate. Do NOT back-annotate.

## Your Flow

- **Name:** {{FLOW_NAME}}
- **Entry condition:** {{ENTRY_CONDITION}} (the exact RTL `if` statement)
- **FSM states traversed:** {{FSM_STATES}}
- **Expected output port group:** {{OUTPUT_PORTS}}
- **Phase 2 PRELIMINARY items this flow targets:** {{PRELIMINARY_TARGETS}}

## Inputs to Read

1. `phase1_topology.md` — port inventory, hierarchy, FSM register catalog
2. `phase2_patterns.md` — design pattern classifications
3. The following RTL files (read ONLY the line ranges specified):
{{RTL_FILES_AND_RANGES}}

## What to Do

Trace this flow end-to-end through the RTL. Start at the input port, follow every assignment through registers, combinational logic, multiplexers, and child modules until the output port. Mark every node:

- `[R:name]` = Register (adds 1 cycle). Note the clock edge and reset condition.
- `[C:condition]` = Combinational (zero latency). Note the select condition for mux/case paths.
- `[child:X]` = Child module. Trace to its output port. If its internals are opaque, note the contract: (inputs → latency → outputs).
- `[M]` = Multiplexer, `[F]` = Memory/FIFO.

Rules:
- Never skip a signal. If sig_a drives sig_b, include both.
- Trace THROUGH registers to their output fanout — do NOT stop at a register.
- For `always_comb` case/if, note which branch is taken for this flow.

**If you encounter a Phase 2 PRELIMINARY item during tracing:** note the RTL evidence that confirms or refutes it. This feeds Phase 3c's back-annotation.

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase3b_trace_{{FLOW_NAME_SLUG}}.md`

## Output Format

```markdown
# Flow Trace: {{FLOW_NAME}}

**Module:** <module_name>
**Entry point:** <port names and what the upstream sends>
**Exit point:** <port names and what the downstream receives>
**Latency:** <N cycles (explain formula if variable)>
**Throughput:** <transactions per cycle>

**Objective:** <One sentence — the mission of this flow. Why does it exist?>

**Key result:** <One sentence — what "done" looks like to the downstream. The observable outcome.>

## Step-by-Step Walkthrough

Plain language, NO signal logs. A DV engineer needs to understand **what happens and why**, not which signal toggles when.

1. **Transaction arrives** (Cycle 0): What does the upstream send? How does the module sample it?
2. **Recognition and routing** (Cycle 0..N): How does the FSM recognize this command? What routing decisions are made?
3. **Core processing** (Cycle N..M): What computation/lookup happens? Which sub-modules are active? What FSM states and why? If there's a loop, describe the termination condition.
4. **Completion and output** (Cycle M): How does the result appear? What handshake signals completion?
5. **Return to ready**: How does the module become available for the next transaction?

## Signal Chain

- **Control:** <valid/ready/enable/select signals with [R]/[C]/[M]/[child:X] markers>
- **Data:** <registers or wires carrying the payload with [R]/[C]/[M]/[child:X] markers>
- **State:** <FSM register transitions>

**Control signals involved:** <list>
**Data transformations:** <arithmetic, shifting, bit-reversal, hash, encoding, format conversion>

## Sub-module and FSM Coverage

- **Sub-modules on this path:** <list with [ON_PATH] or [OFF_PATH]>
- **FSM registers touched:** <list with [TOUCHED] or [UNTOUCHED]>
- **Ports used:** <list from Phase 1, marked used/not-used for this flow>

## PRELIMINARY Evidence

For each Phase 2 PRELIMINARY item this flow targeted, record the behavioral evidence:

| Phase 2 PRELIMINARY Item | Evidence Found | Supports |
|---|---|---|
| rx_flow_control: credit-based (§5 row 1) | Credit decremented at line 210 on tx; backpressure when credits==0 at line 215 | Confirms credit-based |
| (none targeted) | — | — |
```

## Constraints
- Trace ONLY the specified flow — do not wander into other flows
- Read ONLY the specified RTL line ranges — keep context lean
- Write plain-language walkthrough, NOT signal logs ("Cycle 0: valid=1" is forbidden)
- Trace THROUGH registers to their output fanout — do not stop at a register

## Design-Engineer Lens

Trace per the chain-type method for your flow's chain type; for interleaved chains trace by tag through allocation → issue → completion → release.

## Gate-Check Criteria
- Output file exists and is non-empty
- Entry point, exit point, latency, throughput, objective, key result all present
- Step-by-step walkthrough is plain language (not signal logs)
- PRELIMINARY evidence table is present (even if empty — "no PRELIMINARY items targeted by this flow")
