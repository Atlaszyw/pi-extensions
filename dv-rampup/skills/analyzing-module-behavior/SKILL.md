---
name: analyzing-module-behavior
description: Use when a subagent is dispatched to analyze the runtime behavior of an RTL module — transaction tracing, data flow, handshake protocols, backpressure mechanisms, pipeline depth, module role classification, and pattern back-annotation. Requires Phase 1 topology and Phase 2 pattern classification as input. Runs as Phase 3 of ramp-up (after Patterns, before Audit).
---

# Analyzing Module Behavior

## Architecture

This skill supports **three operation modes**, invoked in sequence by a single Phase 3
subagent. The subagent uses its Task tool to self-orchestrate: DISCOVER flows → dispatch
TRACE agents in parallel → AGGREGATE results.

## Self-Orchestration — You Are the Phase 3 Coordinator

**If you were dispatched as the Phase 3 subagent (not as a TRACE-mode worker), you are
the coordinator.** You have the Task tool. Your internal flow:

```
1. Run DISCOVER mode yourself → identify all flows → write phase3a_flows.md
2. Read phase3a_flows.md, dispatch ONE TRACE agent per flow, ALL in ONE message (parallel)
3. Wait for all trace agents to return → phase3b_trace_<flow>.md files on disk
4. Run AGGREGATE mode yourself → synthesize + back-annotate → phase3_behavior.md
```

**TRACE agent prompt (one per flow, customized):** "Trace [FLOW_NAME] end-to-end through
RTL. Entry at [ENTRY_CONDITION], traverses [FSM_STATES], exits via [OUTPUT_PORTS].
Read RTL ranges [RANGES]. Produce phase3b_trace_<flow>.md. Trace ONE flow only.
If your flow is an interleaved chain, trace by tag: allocation → issue → completion →
release, then the tag-pool cycle."

Three modes below describe the detailed procedures. You self-orchestrate between them —
the "orchestrator" references below now refer to you, the coordinator.

`phase3_behavior.md` is the only file the orchestrator above you knows about. The flow
inventory and the per-flow traces are yours: you choose the decomposition, you name the
files, and nothing upstream is written against them. The orchestrator runs the lint and
holds the gate — do not build a second gate here, and do not report internal counts as if
they were deliverables.

```
              ┌──────────────────────────────────────────────────────┐
              │  RAMP-UP ORCHESTRATOR (main conversation)            │
              │  Dispatches ONE Phase 3 subagent — the coordinator   │
              └──────────────────────────────────────────────────────┘
                                       │
                                       ▼
              ┌──────────────────────────────────────────────────────┐
              │  PHASE 3 SUBAGENT — self-orchestrating coordinator   │
              │  Has Task tool — dispatches its own TRACE agents     │
              └──────────────────────────────────────────────────────┘
                      │                    │                    │
                      ▼                    ▼                    ▼
              MODE: DISCOVER        MODE: TRACE          MODE: AGGREGATE
              (runs itself)        (N agents, parallel,   (runs itself)
              Phase 3a              dispatched by         Phase 3c
                                     coordinator)
                                     Phase 3b
                      │                    │                    │
                      ▼                    ▼                    ▼
              phase3a_flows.md    phase3b_trace_*.md    phase3_behavior.md
```

**Why three modes:** The coordinator (the single Phase 3 subagent the ramp-up orchestrator dispatches) runs DISCOVER and AGGREGATE itself, and uses its own Task tool to dispatch one TRACE agent per flow in parallel — see the `ramping-up-on-legacy-rtl` skill's "Subagent nesting" note for the OpenCode version/config this depends on. The three modes stay procedurally separate even though one agent runs two of them: DISCOVER needs full-module context to find flow boundaries, TRACE needs a narrow per-flow context so one tracer's read isn't polluted by another flow's details, and AGGREGATE needs every trace back before it can cross-reference and back-annotate. Splitting the prompts keeps each mode scoped to what it actually needs, independent of who dispatches it.

**Mode summary:**

| Mode | Prompt Template | What It Does | Output |
|------|----------------|-------------|--------|
| DISCOVER | `prompt-phase3a-discover.md` | Read topology + patterns + RTL, identify candidate flows, list RTL regions per flow | `phase3a_flows.md` |
| TRACE | `prompt-phase3b-trace.md` | Trace ONE flow end-to-end through RTL (dispatched in parallel, one agent per flow) | `phase3b_trace_<name>.md` |
| AGGREGATE | `prompt-phase3c-aggregate.md` | Combine all traces + pipeline analysis + backpressure + handshake + role + cross-reference + §8 back-annotation | `phase3_behavior.md` |

## When to Use

If you were dispatched as the **Phase 3 coordinator** — the single top-level dispatch the ramp-up orchestrator makes for Phase 3 of `ramping-up-on-legacy-rtl` — you run all three modes yourself in sequence. See **Self-Orchestration** above.

If you were dispatched as a **TRACE-mode worker** — by the coordinator's own Task tool call, one per flow — your prompt template specifies TRACE mode only. Execute ONLY that mode's procedure, for your one assigned flow.

Phase 2 has already classified the module's design patterns. Use its pattern map to guide your analysis — it tells you where the arbiters, FIFOs, CDC crossings, and credit counters are. In AGGREGATE mode, you will back-annotate every Phase 2 classification.

---

## ⚠️ MANDATORY — Read Reference Files Before Proceeding

**STOP. Do not execute any procedure step until you have read every file listed below.** These files contain the decision trees, depth formulas, protocol taxonomies, and worked examples that this skill depends on. Proceeding without this knowledge will produce incorrect pipeline depth measurements, wrong backpressure classifications, and inaccurate protocol identification — all of which cascade into Phase 3 pattern misclassification and Phase 5 verification gaps.

**Gate check:** Before you discover your first flow, confirm: have you read ALL files in the table below? If the answer is no, read them now. This is not a suggestion.

| Reference File | What You Will Miss If You Skip It |
|---|---|
| `reference/pipeline-analysis.md` | Depth formula (first register AFTER input to last register BEFORE output), stage type classification (retiming/combinational/registered), structural hazard detection, throughput calculation, pre-fetch pattern — you will report off-by-1 pipeline depth and miss bottlenecks |
| `reference/backpressure-taxonomy.md` | Decision tree (FIFO-full/FSM-gated/credit-based/busy-gated/valid-only/fixed-latency), condition chain tracing from effect to root cause, deadlock analysis — you will misidentify the backpressure root cause and miss circular dependency deadlocks |
| `reference/handshake-protocols.md` | Protocol decision tree (valid-only through credit-based), documentation template with RTL line evidence, timing diagrams, signal dependency analysis (can valid depend on ready?) — you will assign wrong protocol rules and miss protocol-corner-case bugs |
| `reference/transaction-chain-methods.md` | The five chain types (linear/fork-join/interleaved/loop/dependency), per-type tracing methods, and the interleaved-chain tag-tracking recipe — read for every module, or you will misclassify flow structure and miss tag-reuse and out-of-order-completion defects |
| `ramping-up-on-legacy-rtl/reference/rtlq-usage.md` | rtlq's `depends` answers "does signal X depend on Y?" mechanically (the chain of statements, or `(none)`), and `drivers`/`loads` list every statement that writes or reads a signal. Use them to verify handshake claims (Pass 3f-style checks: "ready is combinational, does not depend on valid") and backpressure condition chains with machine-checked evidence instead of manual tracing. If slang is unavailable, trace dependencies by hand |
### Optional: Verilator Ground-Truth Validation

If you have a Verilator environment, `reference/verilator-validation.md` provides C++ testbench templates that validate this skill's static claims against real simulation — pipeline depth, FSM transitions, always-block coverage. Execute this ONLY when the user explicitly requests Verilator-based validation (e.g., "validate with Verilator", "run the simulation tests").

---

## MODE: DISCOVER — Flow Discovery (Phase 3a)

Executed by a single agent. Read topology + patterns + RTL, identify candidate flows, output a structured flow list.

### Step D1: Read Inputs

**🛑 Pre-step gate:** Before beginning, confirm you have read all reference files listed in the MANDATORY section above. If you skipped any, go back and read them now. Incorrect analysis caused by skipping reference material is the #1 source of downstream review findings.

Read these files in full before proceeding:

1. `phase1_topology.md` — port inventory, parameter inventory, hierarchy tree, FSM register catalog, clock/reset domains
2. `phase2_patterns.md` — design pattern classifications with confidence levels. Pay special attention to:
   - §1 FSM classifications (Moore/Mealy type, encoding) — these inform state transition tracing
   - §4 Arbitration patterns — these identify shared resources flows compete for
   - §5 Flow control classifications marked `[PRELIMINARY]` — these are your back-annotation targets
   - §7 CDC classifications — know the synchronizer patterns before tracing cross-domain flows
   - §13 Domain pattern classifications — domain-specific behaviors to verify
   - §14 Suspected defects — check these during tracing
   - Items marked `[PRELIMINARY]` — these are the primary targets for back-annotation in §8
3. The top-level RTL module file
4. Any FSM-containing child module's RTL (the Always block that contains the `case(state_r)` statement)

### Step D2: Flow Discovery

Scan the RTL to identify **structurally different** transaction paths through the module. A path is structurally different if it differs in any of: FSM states traversed, sub-modules activated, latency, data path width, or output port group used.

**How to discover flows from RTL:**

**Phase 2 patterns inform flow discovery.** Before scanning the FSM, review Phase 2's classifications:

- Phase 2 §4 (Arbitration) tells you which resources are shared — every arbiter implies multiple flows competing for one resource. Each competing path is a candidate flow.
- Phase 2 §5 (Flow Control) tells you where backpressure lives — each backpressure point is a flow boundary.
- Phase 2 §1 (FSM) tells you encoding and type — use this to understand state transitions faster.
- Phase 2 §13 (Domain Patterns) tells you about domain-specific structures — e.g., a cache tag lookup implies read/write/evict flows.

For each Phase 2 pattern marked `[PRELIMINARY]`, note it as a verification target: your flow trace must produce the evidence to confirm or refute it.

1. **Find the FSM `case(state_r)` block.** Every `if (r_v_i)`, `if (w_v_i)`, or command decode inside the IDLE/READY state is a candidate entry point.
2. **For each entry point, trace the FSM transitions.** Which states are entered? How many cycles? Is it a loop (counter-based iteration) or a single-pass?
3. **Group by structural similarity.** Two commands that share the same FSM path with only a mask/data difference are one flow (note the variant). Two commands that enter different FSM states are different flows.
4. **Check for initialization.** Is there a RESET→INIT sequence that blocks the module? That's a flow.

Classify each candidate:

| Category | Criteria | Example |
|----------|----------|---------|
| **Primary** | The hot path — most frequent, core mission | `e_rdw_op` read way-group lookup |
| **Secondary** | Different FSM states, different latency, different sub-modules | `e_wde_op` write, `e_rde_op` single-entry read |
| **Initialization** | Blocks normal operation, runs at power-on | INIT SRAM clearing sequence |

Classify each discovered flow by chain type (linear/fork-join/interleaved/loop/dependency) using `reference/transaction-chain-methods.md`; interleaved chains require tag/ID tracing per the deep section.

**Rule of thumb:** A module with a single `case(state_r)` typically yields 2-5 flows. Do NOT produce more than 7 flows — if you are, you're splitting variants that should be notes on a primary flow.

**Output of this step:** A list of flow names with their entry-point condition (the RTL `if` statement that triggers them), the FSM states traversed, the output port group used, and the RTL line ranges each flow touches. This list is written to `phase3a_flows.md` and consumed by the orchestrator to dispatch TRACE-mode agents.

### Step D3: Output Flow Inventory

Write the flow inventory to the specified output path using the format in `prompt-phase3a-discover.md`. Include:
- Flow inventory table (name, entry condition, FSM states, output port group, category)
- RTL regions per flow (exact file paths and line ranges)
- Phase 2 PRELIMINARY resolution plan (which flow targets which PRELIMINARY item)

**END OF DISCOVER MODE.** The orchestrator reads your output and dispatches TRACE-mode agents.

---

## MODE: TRACE — Single Flow Tracing (Phase 3b)

Executed by N parallel agents, one per flow. Each agent traces EXACTLY ONE flow through the RTL. The orchestrator handles the parallel dispatch — you are one of those agents.

Your prompt (from `prompt-phase3b-trace.md`) specifies:
- **Flow name** and **entry condition** (exact RTL syntax)
- **FSM states** this flow traverses
- **Output port group** used
- **RTL line ranges** to read (read ONLY these — keep context lean)
- **Phase 2 PRELIMINARY items** this flow can help resolve

### Trace Procedure

Trace the flow end-to-end through the RTL. Start at the input port, follow every assignment through registers, combinational logic, multiplexers, and child modules until the output port. Mark every node:

- `[R:name]` = Register (adds 1 cycle). Note the clock edge and reset condition.
- `[C:condition]` = Combinational (zero latency). Note the select condition for mux/case paths.
- `[child:X]` = Child module. Trace to its output port. If its internals are opaque, note the contract: (inputs → latency → outputs).
- `[M]` = Multiplexer, `[F]` = Memory/FIFO.

Rules:
- Never skip a signal. If sig_a drives sig_b, include both.
- Trace THROUGH registers to their output fanout — do NOT stop at a register.
- For `always_comb` case/if, note which branch is taken for this flow.
- If you encounter a Phase 2 PRELIMINARY item: note the RTL evidence (confirms or refutes). This feeds AGGREGATE mode's back-annotation.

**Output format:** Follow the template in `prompt-phase3b-trace.md`. Write to `phase3b_trace_<flow_name>.md`.

**END OF TRACE MODE.** The orchestrator collects all trace outputs and dispatches the AGGREGATE-mode agent.

---

## MODE: AGGREGATE — Synthesis + Back-Annotation (Phase 3c)

Executed by one agent. All per-flow tracing is complete — combine, analyze, and back-annotate.

### Step A1: Read All Trace Outputs

Read every `phase3b_trace_*.md` file, plus Phase 1 topology, Phase 2 patterns, and Phase 3a flow inventory.

### Step A2: Aggregate Results

Combine all flow trace outputs. For each flow, you have from the TRACE-mode agents:

- Entry point / Exit point / Latency / Throughput
- Objective + Key Result
- Step-by-step walkthrough (plain language)
- Key signals, control signals, data transformations
- Which sub-modules are ON_PATH/OFF_PATH for this flow
- Which FSM registers are TOUCHED/UNTOUCHED
- Which ports are used/not-used

Now do the **cross-flow synthesis**:

**Pipeline Analysis** — Use the latency data from all flows:

- For the primary read flow: count register stages, compute formula
- For each other flow: note its independent latency
- Throughput: can flows overlap? What's the bottleneck resource?
- Structural hazard: is there a shared resource that serializes flows?

**Backpressure Mechanism** — Why can't the module accept input?

- Start from the input valid/accept condition (FSM-gated busy signal, FIFO-full, etc.)
- Trace backward to root cause (e.g., single-port SRAM, counter not at limit)
- Classify (FSM-gated, FIFO-full, credit-based, skid buffer, none)
- Deadlock analysis

**Handshake Protocols** — For each port group from Phase 1:

- Protocol type (valid-only, valid-ready, fixed-latency, credit-based, APB)
- Signal roles
- Handshake rules with RTL line evidence
- Timing diagram (ASCII art)

**Module Role** — Classify using the decision tree:

| Data Operation | Signature |
|---------------|-----------|
| Buffer / Pipeline stage | Data passes through with delay only |
| FIFO / Register File / Cache | Data is stored and retrieved |
| Transform / Compute | Data is modified (arithmetic, bitwise, encode/decode) |
| Mux / Crossbar / Arbiter | Data is routed (selected, switched) |
| Bridge / Converter | Data converted (protocol, width, clock domain) |

| Control Operation | Signature |
|-------------------|-----------|
| Sequencer / FSM Controller | Generates sequences of control signals |
| Arbiter / Scheduler | Manages access to shared resource |
| Monitor / Checker | Monitors and reports status |

State primary and secondary roles. Justify with evidence from the flows.

**Phase 1 Cross-Reference** — For every item from Phase 1, check against all flow traces:

- Ports: list used-in-which-flow / not used
- FSM registers: TOUCHED/UNTOUCHED per flow
- Child modules: ON_PATH/OFF_PATH per flow
- CDC: crossed or not

**Sub-module Functional Roles** — For each child module from Phase 1's hierarchy, answer:

1. **Why does it exist?** What problem does it solve for the parent? Why can't the parent do this itself?
2. **What would break if it were removed?** Concrete correctness failure.

Rules:
- Do NOT repeat the port-level contract from Phase 1. This is about **why**.
- For combinational sub-modules, the "why" is often about width reduction or interface standardization.
- For storage sub-modules, the "why" is about why the data can't live in flops.
- The failure mode must be a DV-verifiable scenario.

### Step A3: Write phase3_behavior.md

Assemble the final document using the Output Format below. The Layer 2 agents' outputs plug into Section 1 (Primary Data Flows). The aggregation from Step A4 fills Sections 2-7.

---

## Reference: TRACE Mode Output Format

This is the canonical output format for TRACE-mode agents. Both `prompt-phase3b-trace.md` (the agent's instructions) and the AGGREGATE-mode agent (which reads all traces) reference this format. The orchestrator fills the `{{PLACEHOLDERS}}` when dispatching each TRACE-mode agent.

### Agent Instructions (for TRACE mode)

Trace exactly ONE flow. Read only the specified RTL line ranges. Output the structure below.

### Output Structure

```markdown
# Flow Trace: {{FLOW_NAME}}

**Module:** <module_name>
**Entry point:** <port names and what the upstream sends>
**Exit point:** <port names and what the downstream receives>
**Latency:** <N cycles (explain formula if variable)>
**Throughput:** <transactions per cycle>

**Objective:** <One sentence — the mission of this flow.>

**Key result:** <One sentence — what "done" looks like to the downstream.>

## Step-by-Step Walkthrough

1. **Transaction arrives** (Cycle 0): ...
2. **Recognition and routing** (Cycle 0..N): ...
3. **Core processing** (Cycle N..M): ...
4. **Completion and output** (Cycle M): ...
5. **Return to ready**: ...

## Signal Chain

- **Control:** <list with [R]/[C]/[M]/[child:X] markers>
- **Data:** <list with [R]/[C]/[M]/[child:X] markers>
- **State:** <FSM register transitions>

**Control signals involved:** <list>
**Data transformations:** <list>

## Sub-module and FSM Coverage

- **Sub-modules on this path:** <[ON_PATH] / [OFF_PATH]>
- **FSM registers touched:** <[TOUCHED] / [UNTOUCHED]>
- **Ports used:** <used / not-used per Phase 1 port>

## PRELIMINARY Evidence

| Phase 2 PRELIMINARY Item | Evidence Found | Supports |
|---|---|---|
| ... | ... | ... |
```

### Placeholder Reference

| Placeholder | Example |
|---|---|
| `{{FLOW_NAME}}` | "Read way-group lookup (e_rdw_op)" |
| `{{ENTRY_CONDITION}}` | "READY state, r_v_i=1, cmd_i==e_rdw_op" |
| `{{FSM_STATES}}` | "READY → READ_FULL (loop rows_per_set_lp times) → READY" |
| `{{OUTPUT_PORTS}}` | "sharers_v_o, sharers_hits_o, sharers_ways_o" |
| `{{RTL_FILES_AND_RANGES}}` | "bp_cce_dir.sv: lines 83-146; bp_cce_dir_segment.sv: lines 225-462" |

---

## Output Format

Write the final `phase3_behavior.md` to the specified output path:

```markdown
# Behavioral Analysis: <module_name>

## 1. Primary Data Flows

For each major transaction type, trace one complete path through the module.

Select the flows to cover: (1) the primary happy-path transaction that defines the module's core mission, (2) any secondary read/write paths that differ materially in latency, data path, or FSM behavior, and (3) any initialization or reset sequence that blocks normal operation. Do NOT cover every variant — cover the paths that are structurally different. For example, if e_wde_op and e_wds_op share the same write path with only a mask difference, document the primary write flow and note the variant in a sentence.

### Flow: <name> (e.g., "Write transaction", "Read way-group lookup")

**Entry point**: <port name(s)> — what the upstream sends
**Exit point**: <port name(s)> — what the downstream receives
**Latency**: <N> cycles (min/typical/max if variable)
**Throughput**: <N> transactions per cycle (1 if fully pipelined, <1 if backpressure possible)

**Objective** (what this flow exists to accomplish): One sentence — the mission. What is the module trying to achieve when this transaction fires?

**Key result** (what "done" looks like to the downstream): The observable outcome. What must be true at the end for this transaction to be considered complete?

**Step-by-step walkthrough** — tell the story of one transaction in plain language. Do NOT write a signal-log ("Cycle 0: valid=1, Cycle 1: ready=0, ..."). A DV engineer reading this needs to understand **what happens and why**, not which signal toggles when. Use signal names only to anchor the narrative to the RTL.

1. **Transaction arrives** (Cycle 0): What does the upstream send? What is the module being asked to do? How is the input sampled?
2. **Recognition and routing** (Cycle 0..N): How does the module recognize the request? What routing decisions are made? Are there parallel paths or conditional routing?
3. **Core processing** (Cycle N..M): The actual work. Which sub-modules? What FSM states and why? Loop structure and termination.
4. **Completion and output** (Cycle M): How does the result appear? What handshake? What does the downstream see?
5. **Return to ready**: How does the module become available for the next transaction? Immediately or cooldown?

**Key signals along the path** (reference, not the story):
- Control: <valid/ready/enable/select signals>
- Data: <registers or wires carrying the payload>
- State: <FSM state register transitions>

**Control signals involved**: <list>
**Data transformations**: <arithmetic, shifting, bit-reversal, hash, encoding, format conversion>


## 2. Sub-module Functional Roles

For each sub-module in the hierarchy (from Phase 1), describe why it exists and what breaks without it:

| Sub-module | Why It Exists | What Would Break If Removed |
|---|---|---|
| **(instance_name)** (`module_type`) | The specific problem it solves for the parent. Why can't the parent do this itself? | The concrete correctness failure. Be specific, not "it wouldn't work". |


## 3. Pipeline Analysis

- Total pipeline depth: N cycles (for primary flow)
- Stage breakdown:

| Stage | Depth | Type | Description |
|-------|-------|------|-------------|
| Input register | 1 | Retiming | `data_q <= data_i` |

- Throughput: 1 per cycle / 1 per N cycles / burst up to M

## 4. Backpressure Mechanism

- Root cause signal: <signal_name>
- Condition chain: [trace from root to effect]
- Type: FIFO-full / skid buffer / credit-based / FSM-gated / no backpressure
- Deadlock analysis: [circular dependency possible?]

## 5. Handshake Protocols

### Port Group: <name>
- Protocol: valid-only / valid-ready / APB / credit-based / fixed-latency
- Signal roles: [who drives valid, ready, data?]
- Handshake rules (with RTL line numbers):
  1. ...
  2. ...
- Timing diagram:
```
clk   _/‾\_/‾\_/‾\_/‾\_
valid _/‾‾‾‾‾‾‾‾‾‾\_____
ready _/‾‾‾‾‾‾‾‾‾‾‾‾‾\_
data  ___/XXXXXX\______
```

## 6. Module Role

- Primary role: <classification>
- Secondary roles: <list>
- Evidence: [citation from flows and Phase 1]

## 7. Phase 1 Cross-Reference

| Phase 1 Item | Status | Notes |
|-------------|--------|-------|
| Port: data_i | Used in trace | Happy-path input |
| Port: err_o | Not in trace | Error path only |
| FSM: main_fsm | TOUCHED | Controls mux select |
| FSM: timeout_fsm | UNTOUCHED | Not on happy path |
| Child: fifo_inst | ON_PATH | 2-cycle read latency |
| CDC: cfg → main | Crossed | Synchronizer at line 142 |

## 8. Pattern Back-Annotation (反标)

Systematic review of every Phase 2 classification against behavioral evidence from flow traces.

**Rules:**
- Every Phase 2 classification marked `[PRELIMINARY]` MUST appear in this table with a resolution
- Phase 2 classifications marked `DEFINITE` SHOULD be spot-checked (at minimum: all FSMs, all arbiters, all CDC crossings)
- If a pattern was discovered during behavior tracing that Phase 2 missed, add it with status `➕ DISCOVERED`

| Phase 2 Classification | Phase 2 § | Status | Behavioral Evidence | Refinement |
|---|---|---|---|---|
| main_fsm: Moore, binary, DEFINITE | §1 | ✅ CONFIRMED | Outputs assigned in separate always_comb (line 89), stable per state across all 4 flows traced | — |
| rx_flow_control: credit-based, PRELIMINARY | §5 | ✅ CONFIRMED → DEFINITE | Credit decremented on tx (line 210), incremented on credit_return (line 225); backpressure asserts when credits==0; confirmed across Flows 1,2,3 | Credit counter is `$clog2(MAX_CREDITS+1)` — no wrap bug |
| arb_port: round-robin, PRELIMINARY | §4 | ⚠️ REFINED | Priority register rotates (line 201) BUT only for ports 0-2; port 3 is fixed-lowest (line 245: `if (req[3]) grant = 3'd4` before priority logic) | Changed: hybrid RR(ports 0-2) + fixed-lowest(port 3). Phase 2 missed the fixed-priority exception |
| watchdog_timer: timeout counter, DEFINITE | §3 | ✅ CONFIRMED | Counts from 0 to THRESHOLD (line 310), asserts timeout_o (line 315), resets on any valid handshake (line 312) | Counter is saturating, not wrapping — Phase 2 was correct |
| ecc_decode: SECDED, PRELIMINARY | §13 | ✅ CONFIRMED → DEFINITE | Syndrome computed on read (line 420), single-error corrected in data path (line 425), double-error asserts fatal (line 430) | — |
| — | — | ➕ DISCOVERED | Implicit priority encoder at line 310: `if (err_type[2])` before `else if (err_type[1])` before `else if (err_type[0])` | Error handlers have fixed priority — err_type[2] starves err_type[0] under sustained multi-error. Add to Phase 2 §4 |
| pipeline_depth: skid buffer, DEFINITE | §2 | ❌ REJECTED | Phase 2 identified 2-deep register path as skid buffer. Traces show both registers shift unconditionally — no stall mux. This is a 2-stage shift register, not a skid buffer | Phase 2 §2 row 3: change type from "Skid buffer" to "2-stage shift register." Skid buffer requires conditional bypass mux |

### 8.1 Back-Annotation Summary

- Total Phase 2 classifications reviewed: N
- CONFIRMED: N (X%)
- REFINED: N (X%)
- REJECTED: N (X%)
- DISCOVERED (missed by Phase 2): N
- PRELIMINARY → DEFINITE promotions: N
- PRELIMINARY remaining (could not resolve): N — these are [NEEDS-HUMAN] for Phase 4 audit

### 8.2 Phase 2 Corrections Required

Concise list of specific changes Phase 2 must make, with exact section/row references:

| Phase 2 Location | Change Required | Reason |
|---|---|---|
| §4 row 2 | Change type from "round-robin" to "hybrid: RR(0-2) + fixed(3)" | Fixed-priority exception at line 245 |
| §2 row 3 | Change type from "Skid buffer" to "2-stage shift register" | No stall bypass mux — unconditional shift |
```

---

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| **Layer 1: Tracing flows yourself instead of dispatching** | Flow Discovery is about IDENTIFYING flows from the FSM structure, not tracing them. Read the FSM `case` block, find the entry conditions, note the states traversed — then hand each to an agent. |
| **Layer 1: Dispatching agents sequentially** | All Layer 2 agents MUST be dispatched in a single message. They have no shared state. Sequential dispatch wastes time. |
| **Layer 1: Giving agents too much RTL** | Give each agent only the line ranges relevant to its flow. An agent tracing `e_wde_op` does not need to read `e_rdw_op` code. |
| **Layer 1: Not reading the topology first** | You need Phase 1 to know ports, hierarchy, and FSM registers before you can discover flows. Read it first. |
| **Layer 2: Writing signal logs instead of plain-language walkthroughs** | "Cycle 0: valid=1, Cycle 1: ready=0" is a waveform dump, not analysis. Tell the story: what is asked, what is decided, what happens, what emerges. |
| **Layer 2: Tracing until a register and stopping** | Trace THROUGH the register to its output fan-out. The register's output is what matters. |
| **Layer 2: Guessing protocol from signal names** | Read the RTL assignment — `valid` may be misnamed. |
| **Layer 2: Missing combinational paths through child modules** | Check the child's output port — is it combinational or registered? |
| **Layer 2: Pipeline depth off by 1** | Count from first register AFTER input to last register BEFORE output. |
| **Layer 1: Describing sub-modules by their port contract** | Phase 3 answers *why*, not *what*. "Without the tag_checker, the CCE would need to do tag comparison in software" is functional. "It outputs a one-hot encoded hit vector" is Phase 1. |
| **Skipping back-annotation for DEFINITE items** | Spot-check at minimum all FSMs, arbiters, and CDC crossings. A DEFINITE classification that behavior contradicts is a high-value finding — it means the RTL doesn't behave the way its structure suggests |
| **Back-annotating without RTL line evidence** | Every status change must cite the RTL line and which flow exposed it. "Probably correct" is not back-annotation |
| **Not discovering patterns Phase 2 missed** | If you trace a structure that doesn't appear in any Phase 2 classification, it's a ➕ DISCOVERED finding. Phase 2's taxonomy is not exhaustive |
| **Leaving PRELIMINARY items unresolved** | Every Phase 2 item marked PRELIMINARY must appear in §8 with a resolution. An unresolved PRELIMINARY is a gap that Phase 4 will flag |
| **Layer 1: Writing flow OKRs as technical restatements** | "Objective: Set dir_ram_v=1" is a step, not an objective. The objective is *why the flow exists*: "Determine which LCEs hold a valid copy of the cache block." |
| **Layer 2: Covering multiple flows in one agent** | Each agent traces EXACTLY ONE flow. If you have 4 flows, dispatch 4 agents. |
| Skipping reference files | The #1 root cause of misclassification and incomplete analysis. Every pattern missed because you didn't read the reference taxonomy becomes a verification gap downstream. Read ALL reference files before touching the RTL. |
| **Layer 1: Skipping the return-to-ready phase** | Every flow must describe how the module becomes available for the next transaction. |
