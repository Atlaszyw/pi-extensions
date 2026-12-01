# RTL reverse-scan handles (Pass 2)

The executable checklist for Pass 2 of the nine-pass scan method. Goal: **find behaviors that exist in the RTL but have no spec origin** — this is the main production ground for escape bugs, and the spec forward-scan is structurally unable to find them.

Each category below gives a grep pattern (verified against real SystemVerilog). grep only handles **locating**; after locating you must read the code and reverse-look-up the spec origin.

**These patterns are documentation, not your workflow.** `vplan-tools/scan_rtl.sh` already implements all of them in one pass, plus a seventh class (`cdc`) that this document does not cover — run it instead of pasting these by hand. They are written out here so you can see what is being matched and why, judge whether a hit is a real candidate, and extend the set when a module needs a pattern nobody anticipated.

## Contents
- FSM states and transitions
- Fallback branches (default / missing else)
- Parameter configuration space
- Error and exception paths
- Registers uninitialized after reset
- Timing contracts (hidden in comments)
- Reverse-lookup workflow

## FSM states and transitions

```bash
grep -nE "typedef enum" <file>.sv        # find state definitions
grep -nE "_d\s*=|state_d|next_state" <file>.sv   # find state transitions
```

For each state and each transition, reverse-look-up the spec:
- Does the spec describe the reason this state exists?
- Does the spec describe the conditions for entering/leaving it?
- **Is there any state or transition the spec doesn't mention at all?** → high-risk `[RTL-only]`

Measured example (`l2_evict_manager`, 5 states: IDLE/SEND_SNOOP/WAIT_SNOOP/SEND_WRITEBACK/SEND_EVICT): **a state is not a feature** — the *behaviour* it performs is. Each behaviour proposition (enter the state, leave it, the transition's trigger condition, the guard condition that blocks a transition) becomes a feature only after the behaviour-to-proposition rewrite in `feature-summary.md`. Raw FSM mechanics (`state_d`, `next_state`, state encodings) are implementation details and belong in the `Cov` column, not the feature list.

## Fallback branches (default / missing else)

```bash
grep -nE "default\s*:" <file>.sv         # case fallback
grep -nE "\bif\b" <file>.sv              # check each for a matching else
```

Fallback behavior is almost always left out of the spec, yet it decides behavior under illegal/unexpected inputs:
- `default: state_d = IDLE;` — return to IDLE on an illegal state encoding; did the spec write this? Is it safe recovery or is it masking a bug?
- an `if` with no `else` — implies "hold the previous value"; is that implied behavior correct?
- **Note**: grep `default\s*:` may miss ones written as `default:` (no space); use `default\s*:` to cover both, and it's still advisable to eyeball the case blocks once.

## Parameter configuration space

```bash
grep -nE "^\s*(parameter|localparam)" <file>.sv
```

Each parameter defines a **configuration space**, and every legal value must be covered (Pass 7 will split it into dimensions):
- Measured example: `NoMstPorts` (number of Master ports), `BankId`. The boundary values of NoMstPorts (1, max) are features; the behavioral differences across BankId values are features.
- Ask: does the spec specify the legal value range? What happens out of range?
- `localparam` derived values: are there any divisibility assumptions or bit-width assumptions — will a non-divisible configuration overflow?

## Error and exception paths

```bash
grep -niE "\.(ce|ue)\b|error|timeout|illegal|invalid|assert|overflow|underflow" <file>.sv
```

- **Note**: this grep will hit a lot of **comments** (in the measured run the first several hits were all comments). Check each one for whether it's code or a comment — a comment hit is actually useful, since it often points to an error-handling contract the spec didn't detail.
- Measured example: `data_resp_i.ce/ue` (ECC correctable/uncorrectable errors). Behavior on ce? Behavior on ue? Both at once? Did the spec write it all out?
- For each error path: trigger condition, handling action, whether it's reported — each is a feature.

## Registers uninitialized after reset

```bash
grep -nE "always_ff.*rst" <file>.sv      # locate the reset block
# then read if(!rst_ni) begin ... end, and list the registers assigned in the block
# then grep all _q registers, and compare which ones don't appear in the reset block
grep -noE "\w+_q\b" <file>.sv | sort -u
```

A register **given no initial value** in the reset block = X after reset = X-propagation risk:
- Measured example: the reset blocks are at lines 122 and 169. List all `_q`, and check each one for whether it's assigned in some reset block.
- The uninitialized ones: intentional (written immediately after reset) or an omission? Each is a feature (reset behavior + X-propagation check).

## Timing contracts (hidden in comments)

```bash
grep -nE "cycle|pulse|beat|before|after|early|late|latency" <file>.sv
```

RTL comments often hide timing contracts the spec didn't write:
- Measured example (`l2_evict_manager` port comment): `pulse on IDLE→non-IDLE transition, 2-3 cycles earlier than AC snoop`. This is a precise timing contract — "2-3 cycles earlier" is a verifiable feature that the spec may not write.
- Every timing relationship (pulse width, lead/lag cycle count, beat count) is a feature, and is a natural target for an assertion.

## Reverse-lookup workflow

For each grep hit:

```
1. Read the code and understand what this behavior does
2. Search the spec for the corresponding description (keywords + signal names)
3. Origin found → record the section number, a normal feature
4. No origin found → mark [RTL-only], high-risk
   ├─ possibly a spec omission → record "spec to be added"
   └─ possibly added by the designer on their own → record "ask the designer"
5. Both go into the vPlan, confront each one during review
```

**Criterion**: in a solidly done Pass 2, `[RTL-only]` entries typically make up 10-30% of total features. If there isn't a single one, most likely the reverse-lookup wasn't done seriously, rather than the spec truly being perfect.

## Cross-group interaction seams

The reverse-scan above is per-file and per-arc. Interactions **between** feature
groups — a handshake consumed by another group, an FSM transition that triggers
behaviour in a second group, a datapath that crosses module boundaries — are
invisible to any single-file scan. The `seam-scan.md` reference owns those;
run it after merge.
