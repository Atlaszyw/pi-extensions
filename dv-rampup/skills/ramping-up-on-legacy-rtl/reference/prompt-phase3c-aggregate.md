# Phase 3c: Aggregation + Pattern Back-Annotation — Subagent Prompt

## Skill to Load
`analyzing-module-behavior`

## Operation Mode: AGGREGATE

Execute the aggregation and synthesis procedures (Steps A4-A5 from the doer skill). All per-flow tracing is already complete — your job is to combine, analyze, and back-annotate.

## Input Files
- Module RTL source: `<file_path>` (for spot-checking aggregation claims only — do NOT re-trace)
- Phase 1 output: `docs/ramp-up/<module_name>/phase1_topology.md`
- Phase 2 output: `docs/ramp-up/<module_name>/phase2_patterns.md`
- Phase 3a output: `docs/ramp-up/<module_name>/phase3a_flows.md`
- Phase 3b traces: `docs/ramp-up/<module_name>/phase3b_trace_*.md` (read ALL trace files)
- `reference/annotation-vocabulary.md` — the four resolution states and the two index lines you must emit

## What to Do

### Part 1: Cross-Flow Synthesis

**Pipeline Analysis** — Use latency data from all flows:
- For the primary flow: count register stages, compute depth formula
- For each other flow: note its independent latency
- Throughput: can flows overlap? What's the bottleneck resource?
- Structural hazard: is there a shared resource that serializes flows?

**Backpressure Mechanism** — Why can't the module accept input?
- Start from the input valid/accept condition
- Trace backward to root cause (FSM-gated, FIFO-full, credit-based, etc.)
- Deadlock analysis: any circular dependency?

**Handshake Protocols** — For each port group from Phase 1:
- Protocol type (valid-only, valid-ready, fixed-latency, credit-based, APB)
- Signal roles and handshake rules with RTL line evidence
- Timing diagram (ASCII art)

**Module Role** — Classify using the doer skill's decision tree (Data Operation + Control Operation tables). State primary and secondary roles with evidence from flows.

**Phase 1 Cross-Reference** — For every Phase 1 item, check against all flow traces:
- Ports: used-in-which-flow / not used
- FSM registers: TOUCHED/UNTOUCHED per flow
- Child modules: ON_PATH/OFF_PATH per flow
- CDC: crossed or not

**Sub-module Functional Roles** — For each child module from Phase 1:
- Why does it exist? What problem does it solve for the parent?
- What would break if it were removed? (concrete, DV-verifiable failure mode)

### Part 2: Pattern Back-Annotation (反标) — §8

Systematic review of every Phase 2 classification against behavioral evidence from the flow traces.

**Rules:**
- Every `P<section>-<n>` ID in Phase 2's `PRELIMINARY-INDEX` line MUST appear in your §8 table with a resolution. Work from that line, not from your reading of the tables — the line is the authoritative set.
- Phase 2 classifications marked `DEFINITE` MUST be spot-checked (at minimum: all FSMs §1, all arbiters §4, all CDC crossings §7)
- Patterns discovered during tracing that Phase 2 missed get a `D<n>` ID, not a `P` ID — they were never in Phase 2's set
- Every resolution must cite RTL line evidence AND which flow exposed it

**Resolution states** — exhaustively these four, spelled exactly as written, per
`reference/annotation-vocabulary.md` Part C:

- `DEFINITE` — behavioral evidence confirms Phase 2's classification
- `REFINED` — partly right; put the correction in §8.2
- `REJECTED` — wrong; put the replacement in §8.2
- `NEEDS-HUMAN` — no flow trace can settle it; it becomes a Phase 4 question

There is no `CONFIRMED` state and no compound state such as `CONFIRMED → DEFINITE`.
A resolution is one of the four words above and nothing else.

**Back-annotation table format** (fictional module; the states below are the
complete set, one row each):

| ID | Phase 2 Classification | Phase 2 § | State | Behavioral Evidence | Refinement |
|---|---|---|---|---|---|
| P5-1 | `rx_credit`: credit-based | §5 | DEFINITE | Credit decrements at foo_arb.sv:210, backpressure at credits==0; Flows 1,2,3 | — |
| P5-2 | `tx_stall`: busy-gated | §5 | REFINED | Gate is FIFO occupancy, not FSM state (foo_arb.sv:88); Flow 2 | §8.2 row 1 |
| P10-1 | error output is sticky | §10 | REJECTED | Cleared every cycle at foo_arb.sv:145; Flow 4 | §8.2 row 2 |
| P14-1 | `depth_p` dual-use | §14 | NEEDS-HUMAN | No flow reaches the second use | — |

Spot-checked Phase 2 `DEFINITE` items go in the same table with no `P` ID (they
were never PRELIMINARY) — leave the ID cell empty and state the evidence.

**§8.1 Back-Annotation Summary:**
- Counts per state: DEFINITE / REFINED / REJECTED / NEEDS-HUMAN, plus DISCOVERED
- The counts must equal the rows in your own table — Phase 4 recomputes them

**§8.2 Phase 2 Corrections Required:** exact section/row references with specific changes.

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase3_behavior.md`

## Output Format

Follow the doer skill's Output Format exactly: §1 Primary Data Flows, §2 Sub-module Functional Roles, §3 Pipeline Analysis, §4 Backpressure Mechanism, §5 Handshake Protocols, §6 Module Role, §7 Phase 1 Cross-Reference, §8 Pattern Back-Annotation (§8.1 Summary, §8.2 Corrections).

## The index lines (MANDATORY, last two lines of the file)

```
BACKANNO-INDEX: P5-1=DEFINITE,P5-2=REFINED,P10-1=REJECTED,P14-1=NEEDS-HUMAN
DISCOVERED-INDEX: D1,D2
```

Exact prefixes, one space after each colon, no spaces inside the lists, exactly
one of each line. Write `none` for an empty `DISCOVERED-INDEX`; never omit the
line. `BACKANNO-INDEX` must name every ID from Phase 2's `PRELIMINARY-INDEX` and
no others — a `D` item in this line breaks Phase 4's set difference.

## Design-Engineer Lens

In back-annotation, verify the design-intent hypotheses raised in Phase 2 against trace evidence — a library entry's stated intent is a claim the module's behavior must confirm or refute.

## Gate-Check Criteria
- Output file exists with all required sections (§1-§7 + §8)
- Every ID in Phase 2's `PRELIMINARY-INDEX` line has a §8 row and appears in your `BACKANNO-INDEX`
- Every state is one of `DEFINITE` / `REFINED` / `REJECTED` / `NEEDS-HUMAN` — no `CONFIRMED`, no compound
- At least one resolution is not `DEFINITE`. This is a heuristic, not a theorem: Phase 2 classified from structure alone, without a single flow trace, so behavioral evidence refining nothing at all is more likely to mean the back-annotation rubber-stamped Phase 2 than that Phase 2 was flawless. If you genuinely resolved everything to `DEFINITE`, say so explicitly and name the evidence for the three you were least sure of, so the reviewer can check the claim instead of the count.
- §8.1 counts equal the rows in your own table
- §8.2 corrections are specific (exact Phase 2 section/row + specific change), and every `REFINED` / `REJECTED` row points at the §8.2 row that carries its correction
