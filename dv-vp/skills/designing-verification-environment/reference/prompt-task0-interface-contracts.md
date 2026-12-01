# Task 0: Interface Contract Extraction — Subagent Prompt

## Operation Mode

Extract one contract per DUT interface. Do **not** choose VIP, do not design
agents, do not write any DV MAS chapter. This task produces the shared input
that tasks 1a, 1b and 1c each read; its only job is to make the interface facts
explicit and evidenced so three downstream agents do not each re-derive them
and disagree.

## Inputs to Read

1. `docs/ramp-up/<module>/phase1_topology.md` — §1 Port Inventory gives the port
   groups, directions and widths. It records **no RTL line numbers for ports**;
   line numbers appear there only for FSM registers (§5) and CDC synchronizers
   (§3).
2. `docs/ramp-up/<module>/phase3_behavior.md` — §5 Handshake Protocols is the
   only per-interface section: one `### Port Group:` block per interface,
   each carrying that interface's signal roles and its handshake rules with RTL
   line numbers. §4 Backpressure Mechanism and §6 Module Role are written **once
   for the whole module**, not per interface. **There is no ordering section.**

Read nothing else. In particular, do not read the RTL: Phase 1 and Phase 3
already read it, and a fourth reading that disagrees with them is a defect, not
a cross-check.

## What to Produce

One record per interface, with exactly these fields:

- **Interface name** — the port-group name from `phase1_topology.md`, verbatim
- **Ports** — every port in the group, with direction and width
- **Protocol** — the handshake rule **as measured in `phase3_behavior.md` §5**
- **Role** — master / slave / both, from the `Signal roles:` line of **this
  interface's** `### Port Group:` block in `phase3_behavior.md` §5: the side
  that drives the request is the master — its `valid` where the protocol has
  one, otherwise whichever side drives address/command, since APB and
  fixed-latency protocols have no `valid` at all. `both` is for an
  interface where each side originates traffic in its own direction — if the
  `Signal roles:` line names the DUT as driving one `valid` and the far side as
  driving another, that is `both`, not a choice between them. §6 classifies the
  module as a whole and cannot decide a single interface — read it to
  sanity-check your answer, never as the source. No §5 block for this
  interface means `[NEEDS-DESIGNER:D<nn>]`.
- **Transaction boundary** — what marks the start and the end of one
  transaction on this interface: which signal, under which condition
- **Backpressure** — how the far side stalls this interface. §4 describes the
  module's backpressure once; use it only where it names this interface's
  signals. Write `none` **only when a phase-document sentence says this
  interface cannot be stalled**, and cite that sentence. §4 being silent about
  this interface is `[NEEDS-DESIGNER:D<nn>]`, not `none`.
- **Ordering** — what ordering this interface guarantees, and between which
  pairs of transactions. **No phase-3 section records ordering.** Look for an
  explicit statement in §1's flow walkthroughs or §3's throughput line that
  transactions complete in issue order or may reorder; cite it if you find one.
  If neither states it, the answer is `[NEEDS-DESIGNER:D<nn>]` — a bare `none`
  would assert "no ordering guarantee, verified", which these inputs cannot
  support.
- **Evidence** — for Protocol and Transaction boundary, the RTL file and line
  range **as cited by `phase3_behavior.md` §5's "Handshake rules (with RTL line
  numbers)"**. That template asks for line numbers, but no upstream gate
  enforces it. So if §5 covers this interface and its handshake rules carry no
  RTL line number, do **not** supply one: write this cell as
  `[NEEDS-DESIGNER:D<nn>]` and record that Phase 3 gave the protocol without
  line evidence. A filled Protocol with a placeholder Evidence is a legal,
  expected combination — it is not a gap to close by inference. Then name the
  `phase1_topology.md` section the port group came from — §1 Port Inventory for
  an ordinary group, plus §5 or §3 *with their line numbers* when the interface
  is tied to an FSM register or a CDC crossing. **Do not attribute a line range
  to §1**: the Port Inventory has no line column, and inventing one to fill this
  cell is the exact failure this field exists to prevent. You are transcribing
  evidence, not gathering it.

## The one trap

**Do not infer the protocol from port names.** A group containing `awvalid`,
`awready`, `awaddr` looks like AXI and may be a trimmed private protocol that
omits `awlen`, reorders nothing, or asserts `ready` before `valid` in a way
AXI forbids. Take the protocol from the handshake rules Phase 3 actually
measured. If Phase 3 did not cover an interface, say so in that record's
Protocol field as `[NEEDS-DESIGNER:D<nn>]` and add the appendix row — do not
fill it from the port names.

## Placeholders

Use `reference/placeholder-conventions.md`. Unresolvable fields here are almost
always `[NEEDS-DESIGNER:D<nn>]` (behaviour Phase 3 never exercised) rather than
`[NEEDS-TEAM]`.

**Your ID band is `01`–`09`.** Mint no number outside it. Every ID you mint gets
a row in the `## 占位符待汇总` section of your output file, in the 附录 A column
format that reference file gives. Task 3 assembles 附录 A by merging those
sections and cannot invent 缺什么 / 找谁 / 为什么需要 on your behalf.

Your IDs travel further than your own file: tasks 1a and 1b quote contract
fields verbatim, so a `D0<n>` you mint reaches the body of the final document
through chapters you do not write. That is a carry-forward, not a collision —
they reuse your ID and write no second row for it.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/00_interface_contracts.md`

## Output Format

```markdown
# Interface Contracts: <module>

## <interface name>

| Field | Value |
|---|---|
| Ports | <name dir width>, ... |
| Protocol | <handshake rule as measured> |
| Role | <master / slave / both> |
| Transaction boundary | start: <condition>; end: <condition> |
| Backpressure | <mechanism> / none (<phase doc section that says so>) |
| Ordering | <guarantee> (<phase doc section>) / [NEEDS-DESIGNER:D<nn>] |
| Evidence | phase3_behavior.md §5 cites <rtl file>:<a>-<b>; port group from phase1_topology.md §1 Port Inventory<, and §5 FSM `<reg>` at line <n> / §3 CDC at line <n> when applicable> |

(repeat for every port group)

## Coverage against Phase 1

| Phase 1 port group | Contract above | Note |
|---|---|---|
| <group> | yes | — |

## 占位符待汇总

| ID | 层 | 缺什么 | 找谁 | 为什么需要 | 阻塞哪一节 |
|---|---|---|---|---|---|
| D0<n> | 接口契约 | <one line> | <which role answers it> | <what breaks without it> | <chapter> |
```

## Gate-Check Criteria

- Output file exists and is non-empty.
- Every port group listed in `phase1_topology.md` appears in the coverage table,
  and every row says `yes`.
- Every contract's Protocol/Evidence pair is in exactly one of three legal
  states, and nothing else: (a) Protocol filled, Evidence citing
  `phase3_behavior.md` §5 with the RTL file and line range that section itself
  cites; (b) Protocol filled, Evidence `[NEEDS-DESIGNER:D<nn>]` — §5 documented
  the protocol but gave no line number; (c) Protocol
  `[NEEDS-DESIGNER:D<nn>]` — §5 does not cover this interface at all. State (b)
  is legal and must not be "repaired" into state (a) by supplying a range.
- Every contract has a Transaction boundary naming both a start and an end
  condition. "the transaction" alone is a FAIL.
- Every port carried in `phase1_topology.md` §1 appears in the Ports field of
  **exactly one** contract, with its direction and width. A port in two
  contracts, or in none, is a FAIL.
- Every Role is exactly one of `master`, `slave`, `both`, or a
  `[NEEDS-DESIGNER:D<nn>]` placeholder — the bare word, no prose around it.
- Every Backpressure field is a mechanism statement, a `[NEEDS-DESIGNER:D<nn>]`
  placeholder, or the literal `none` **followed by the phase-document section
  saying this interface cannot be stalled**. A bare `none` is a FAIL — it is
  indistinguishable from "I could not find this".
- Every Ordering field is a `[NEEDS-DESIGNER:D<nn>]` placeholder, or a guarantee
  **followed by the phase-document section that states it** — and that holds for
  a guarantee of `none` or "may reorder" just as much as for a positive one. No
  phase-3 section records ordering, so an uncited ordering claim of any kind was
  invented. FAIL it.
- **No** Evidence field attributes a line range to `phase1_topology.md` §1. §1
  has no line column, so such a citation was invented. This one is decidable
  from the contract file alone — check it first.
- No contract names a VIP, an agent, a driver or a monitor. Those are task 1a's
  decisions and appearing here means this task overstepped.
- `## 占位符待汇总` is present and has exactly one row per distinct ID used
  anywhere in the contracts — no ID without a row, no row for an ID you never
  used. Write the heading with an empty table if you minted none.
- Every ID you minted is in the `01`–`09` band.
