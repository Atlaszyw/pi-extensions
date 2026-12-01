# Archetype: Bus / Protocol Interface (AXI / ACE / AHB / OBI / custom)

Domain checklist for the 5th pass. Applies to any interface that runs a standard or custom handshake protocol: AXI/ACE master/slave, snoop channels, protocol-conversion bridges.

**Stackable**: a protocol bridge is often simultaneously a FIFO ([archetype-memory-cache.md]) and an FSM ([archetype-control-arbiter.md]).

## Contents
- Protocol compliance (scan the protocol spec first)
- Handshake
- Inter-channel relationships
- Outstanding and out-of-order
- Exceptions and error responses
- Snoop / coherency-protocol specifics
- Reverse-scan hints

## Protocol compliance (do this step first)

Standard protocols (AXI/ACE/AHB…) have their own spec. **Extract the protocol spec's compliance points as features first**, then extract the module-specific ones. A protocol spec usually ships with its own compliance checklist — use it directly.

- Every transaction type (read/write/each burst type)
- Every legal burst length, size, and type (FIXED/INCR/WRAP)
- Illegal combinations the protocol forbids (e.g. the length limit on a WRAP burst)

## Handshake

For each valid/ready (or req/ack) channel:
- valid before ready / ready before valid / same cycle — three timing cases
- **valid, once asserted, must not be withdrawn (until the handshake completes)** — violating this is a bug, so it needs an assertion
- back-to-back transactions (handshake on consecutive cycles)
- single-cycle stall / long stall (ready withheld for a long time)
- Real case (`l2_ace_adapter`): `l2_snoop_req_o`/`l1_snoop_rsp_i`/`l1_snoop_done_i` form several handshakes; the timing relationship of each group is a feature, and `NUM_MUSTER` concurrent handshakes is a feature.

## Inter-channel relationships

Multi-channel protocols (AXI has AW/W/B/AR/R):
- **Ordering of AW and W**: address first / data first / simultaneous — each is a feature
- The relationship between W's last and the B response
- AR/R outstanding depth
- Write-data interleaving (if the protocol allows/forbids it)
- **Illegal inter-channel interleaving** (e.g. B before W.last) — needs an assertion

## Outstanding and out-of-order

- Multiple outstanding transactions (one, the maximum, beyond depth)
- Responses returned out of order (R/B of different IDs interleaved)
- Same ID must return in order (AXI rule) — violating this is a bug
- ID reuse: the next transaction on the same ID is issued before the previous one completes

## Exceptions and error responses

- The condition that produces each error response (SLVERR/DECERR…) and its handling
- Accessing a nonexistent address/register
- Protection violations (if there is an AxPROT check)
- Timeout (if the module has a timeout mechanism)
- Real case: exceptions in the snoop response of an ACE transaction (all combinations of data/no-data, dirty/clean)

## Snoop / coherency-protocol specifics (ACE)

- Every snoop transaction (ReadShared/ReadUnique/MakeInvalid/CleanInvalid…)
- Every combination of snoop response (data transfer or not × state transition)
- **Race/ordering between a snoop and a local transaction** (real case: the entire `ace_snoop_ordering_guard` module does exactly this — each of its ordering rules is a feature)
- A snoop hitting a line currently being evicted (real case: the interaction between `l2_evict_manager` and a snoop)
- Multi-core concurrent snoop (`NUM_MUSTER` masters responding at once)

## Reverse-scan hints

A protocol-interface spec usually spells out the "normal transaction flow" but rarely covers it fully: every legal/illegal inter-channel interleave, the behavior when outstanding is saturated, every trigger condition for an error response, the behavior on a protocol violation. **On the 2nd (reverse) pass, anything where the RTL constrains channel timing (an assertion, a state guard) that the spec never states is a high-risk feature.** Also: protocol compliance is the best fit for formal verification (see [assigning-verification-method]), so tag it as you extract.

## Engineering case references

**"ACE'ing the Verification of a Coherent System Using UVM" (Synopsys, DVCon) — fully verified from source text.** It gives two copy-ready system-level protocol checks (with spec clause numbers): `coherent_resp_isshared_check` (C6.4: when no snoop response carries WasUnique, at least one IsShared must be passed back to the initiating master) and `snoop_resp_wasunique_check` (C1.2.3: across the multiple responses of a single snoop, WasUnique must not be set in two of them). Feature extraction for a protocol interface can follow its three-column organization: "spec clause → check name → description".

**"Deadlock Verification For Dummies" (Eslinger/Levitt/Hupcey, Mentor/Siemens, DVCon) — fully verified from source text.** The SVA liveness assertions that keep a bus channel deadlock-free can be dropped in directly: APB `s_eventually(pready)`, AXI `s_eventually(awready)` (write one each for arready/wready/bvalid/rvalid), req/ack `req |-> s_eventually(ack)`. When a result is inconclusive, split by read/write and add preconditions to converge. See the deadlock section of [archetype-control-arbiter.md] for details.
