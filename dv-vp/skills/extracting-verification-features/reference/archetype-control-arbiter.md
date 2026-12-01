# Archetype: Control / Arbiter / FSM / Scheduling

The domain checklist applied in pass 5. Applies to arbiters, schedulers, state machines, and control paths.

**Stackable**: almost every module contains an FSM, so this one is often used stacked with other archetypes.

## Contents
- FSM completeness
- Arbitration fairness
- Livelock / deadlock
- Priority inversion
- Concurrent requests
- Reverse-scan hints

## FSM completeness

For every state machine (pass 2 already grep'd out `typedef enum`):
- **Each state-behaviour** is a feature (reaching it, staying in it, leaving it)
- **Each transition behaviour** is a feature (the trigger condition that fires it, and the guard condition that blocks it)
- **Each transition that must not happen**: state A must never go directly to C — there must be an assertion
- **Illegal state encodings**: recovery when a one-hot encoding is broken, or when a binary encoding falls into an undefined value (the behavior of the `default` branch, already located in pass 2)
- **State dead ends**: states you can enter but cannot leave
- Real-world example (`l2_evict_manager`, 5 states): what happens if WAIT_SNOOP never receives a response (timeout? stuck forever?) — a high-risk feature

## Arbitration fairness

For every arbiter (round-robin, priority, weighted…):
- **Fairness**: does round-robin actually rotate, with no requester starved
- **Single request**: grant immediately when there is only one req
- **All requests**: all requesters req at the same time — is the rotation order correct
- **Withdrawal after grant**: req withdrawn before it is granted
- **lock/hold**: other requests are correctly blocked during the lock period
- Real-world example (`rr_arb_tree`): the advance of the `req_i`/`gnt_o` rotation pointer under various request patterns is a feature; `lock` behavior is a feature

## Livelock / deadlock

- **Deadlock**: two resources wait on each other (A waits for B's response, B waits for A's grant)
- **Livelock**: state keeps changing but makes no progress (two requests repeatedly yield to each other)
- **Starvation**: some request never gets serviced (see fairness)
- This class is best suited to formal verification (see [assigning-verification-method]) — simulation struggles to exhaust the triggering sequences

## Priority inversion

- A high-priority request blocked by a resource held by a lower priority
- The arbitration decision when priorities are equal
- Behavior when priorities change dynamically (if supported)

## Concurrent requests

- Multiple requests arriving in the same cycle
- A request arriving mid-service
- **Back-to-back requests** (a new request on consecutive cycles)
- Throughput and fairness under a request storm (sustained full load)

## Reverse-scan hints

The spec for control/arbitration logic usually spells out "the normal scheduling policy" but almost never writes down: recovery from illegal state encodings, the mechanism for avoiding deadlock/livelock, the bound on starvation, the handling of priority inversion. **These are the classic region where the spec is silent yet the RTL has an implementation** — during the pass 2 reverse scan, focus on the `default` branch, state guard conditions, and any implicit assumption of "never happens / must happen within N cycles." For this class of module, fairness, deadlock-freedom, and livelock-freedom are **the main battleground of assertions and formal**; note the method leaning when extracting.

## Engineering case references

**"Deadlock Verification For Dummies – The Easy Way Using SVA and Formal" (Eslinger/Levitt/Hupcey, Mentor/Siemens, DVCon) — fully verified from source text.** The authoritative playbook for deadlock features:

- **Two deadlock classes must be raised separately**: Case A "get in but can't get out" (needs CTL `AG EF`; neither simulation nor pure SVA can test it); Case B "can linger indefinitely unless pushed by an external force" (SVA liveness `assert property (s_eventually(state != STUCK))` can test it). Testing only one misses the other.
- **SVA liveness assertions you can copy directly**: an arbiter does not linger in the grant state `s_eventually(~gnt[0])` (one per gnt bit); snoop does not deadlock `l2_l1snoopreq && id==01 |-> s_eventually(l1_l2snoopack && id==01)` (directly matched to the L2 snoop channel); multi-cache state `wr_hit0 && shared0 && wr_hit2 |-> s_eventually(invalid2)`.
- **The iron rule of ordering**: **first verify functional correctness with safety assertions/VIP, then do deadlock (liveness) analysis.** Liveness is harder to solve than safety; doing deadlock work before the function is clean is a waste.
- **reset is an escape path**: when analyzing Case A you must constrain reset away (otherwise "you can always reset" makes any state a non-Case-A deadlock), but that masks the real deadlock.

**"Forward Progress Checks in Formal Verification: Liveness vs Safety" (Ankit Garg, NVIDIA, DVCon) — fully verified from source text (a real industrial case; NVIDIA's internal forward-progress formal on FSM/FIFO/arbitration/glue logic, with a real bug distribution).** Fills in the arbitration fairness and convergence engineering the previous paper lacked:

- **Weak vs strong liveness (the easiest mistake to make)**: `A |-> ##[0:$] B` is **weak** — it passes even if B never happens, which is the same as testing nothing. You must write `A |-> s_eventually(B)` or `strong(##[0:$] B)`. Scan all liveness assertions; any without `strong`/`s_` are fake assertions.
- **The direct way to write arbitration fairness / no-starvation**: `assert (req==x |-> strong(##[0:$] grant==x))`; credit mechanism `assert (credit==0 |-> strong(##[0:$] reload_credit))`. **Starvation = a low-priority req blocked indefinitely by a high priority; this liveness check is exactly its check.**
- **FSM return to initial state**: `assert (State != initial_state |-> strong(##[1:$] State==initial_state))` — both livelock (two non-reset states oscillating) and deadlock are covered by it.
- **The safety backstop checklist**: FIFO `full |-> ~write_done` / `empty |-> ~read_done`; timeout `timeout_happened && state==reset_state |=> timeout_reset`; ordering `txn_b_started |-> txn_a_finished`.
- **Convergence techniques (liveness is harder to solve than safety)**: Assume-Guarantee (a helper proven acts as an assumption that shrinks the COI), Case Splitting (split by FSM state), Abstraction (memory/counter/reset). **Treat a bounded-proven liveness as fail every time**; do not mix safety+liveness in one run.
- Real data: liveness found about 4× as many bugs as safety — do not do safety only.

Structurally, simulation cannot verify deadlock/livelock/starvation (it cannot distinguish "genuinely locked" from "wrong stimulus") — this feature class should be assigned to formal in [assigning-verification-method].
