# Phase 3a: Flow Discovery — Subagent Prompt

## Skill to Load
`analyzing-module-behavior`

## Operation Mode: DISCOVER

Execute ONLY the Flow Discovery procedure (Steps A1-A2) from the doer skill. Do NOT trace any flows. Do NOT dispatch agents. Do NOT produce aggregation or back-annotation output.

## Input Files
- Module RTL source: `<file_path>`
- Phase 1 output: `docs/ramp-up/<module_name>/phase1_topology.md`
- Phase 2 output: `docs/ramp-up/<module_name>/phase2_patterns.md`

## What to Do

1. Read all inputs and mandatory reference files listed in the doer skill
2. Scan the RTL to identify **structurally different** transaction paths through the module
3. Use Phase 2 patterns to guide discovery:
   - Phase 2 §4 (Arbitration) → every arbiter implies multiple flows
   - Phase 2 §5 (Flow Control) → each backpressure point is a flow boundary
   - Phase 2 §1 (FSM) → encoding and type inform state transition reading
   - Phase 2 §13 (Domain Patterns) → domain-specific structures imply flow types
4. For each flow, note which Phase 2 PRELIMINARY items it can help resolve

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase3a_flows.md`

## Output Format

```markdown
# Flow Discovery: <module_name>

## Flow Inventory

| # | Flow Name | Entry Condition (RTL) | FSM States | Output Port Group | Category | PRELIMINARY Targets |
|---|-----------|----------------------|------------|-------------------|----------|---------------------|
| 1 | <name> | `<exact RTL if condition>` | IDLE → PROC → DONE → IDLE | <port group> | Primary | Phase 2 §5 row 1 (flow control type) |
| 2 | <name> | ... | ... | ... | Secondary | Phase 2 §10 row 1 (error activation) |

**Categories:** Primary (core mission, hot path), Secondary (different FSM states/latency/sub-modules), Initialization (blocks normal operation, runs at power-on).

**Rule of thumb:** 2-5 flows typical. Do NOT exceed 7 — you're splitting variants.

## RTL Regions Per Flow

For each flow, list the exact files and line ranges the flow-tracing agent needs:

### Flow 1: <name>
- `<file_path>`: lines X-Y (FSM case block)
- `<file_path>`: lines A-B (data path)
- `<child_file>`: full file / lines P-Q

### Flow 2: <name>
...

## Phase 2 PRELIMINARY Resolution Plan

For each Phase 2 item marked PRELIMINARY, note which flow(s) will provide the evidence to confirm or refute it:

| Phase 2 PRELIMINARY Item | Section | Target Flow(s) | What to Check |
|---|---|---|---|
| rx_flow_control: credit-based | §5 row 1 | Flows 1, 2, 3 | Trace condition chain from backpressure to root cause |
| watchdog: timeout counter | §10 row 1 | Flow 4 (error path) | Confirm trigger condition and activation timing |
```

## Constraints
- Do NOT trace any flow — that is Phase 3b's job
- Do NOT aggregate or synthesize — that is Phase 3c's job
- Your ONLY output is the flow inventory with entry conditions, FSM states, RTL regions, and PRELIMINARY resolution plan
- List concrete RTL line ranges for each flow — Phase 3b agents depend on these for scoped reading

## Design-Engineer Lens

Classify candidate flows by chain type per `analyzing-module-behavior/reference/transaction-chain-methods.md`; note which flows are interleaved — those need tag tracing in Phase 3b.

## Gate-Check Criteria
- Output file exists and is non-empty
- ≥ 2 flows, ≤ 7 flows
- Each flow has: name, entry condition (exact RTL syntax), FSM states, output port group, category
- Phase 2 PRELIMINARY resolution plan covers every PRELIMINARY item
