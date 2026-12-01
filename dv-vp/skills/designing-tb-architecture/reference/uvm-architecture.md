# UVM Architecture Reference + Worked Decision Doc

The copy-paste layer under [designing-tb-architecture]. Part 1 is what each UVM component is and does (so you know where each decision lands); Part 2 is a fully filled-in decision doc for `l2_evict_manager` to mimic. Still no RTL/TB code here — this produces the decision document.

## Contents
- Part 1: UVM component roles
- Part 2: worked decision doc (l2_evict_manager)
- Where each vPlan field lands in the TB

## Part 1: UVM component roles

Standard UVM structure (per the UVM Cookbook / Verification Academy). One interface → one agent.

| Component | Role | Active vs passive |
|---|---|---|
| **sequence / sequence_item** | The stimulus intent and the transaction object | — |
| **sequencer** | Arbitrates sequences onto the driver | active only |
| **driver** | Converts a transaction into pin wiggles on the interface | active only |
| **monitor** | Watches pins, reconstructs transactions, broadcasts them via an analysis port | always present (active + passive) |
| **agent** | Container bundling driver + sequencer + monitor for one interface | configurable active/passive |
| **scoreboard** | Checks correctness: compares actual (from monitors) against expected | in the env |
| **predictor / reference model** | Computes the expected response from the stimulus, feeds the scoreboard | in the env |
| **coverage collector (subscriber)** | Samples covergroups off monitor transactions | in the env or agent |
| **env** | Container grouping agents + scoreboard + predictor + coverage | one per block |

Key reuse rule (Freescale/UVM): at higher integration levels the reusable assets are the **monitors and scoreboards** — make them independent of whether the agent drives or just watches. A block-level active agent becomes a **passive** monitor-only agent when the block is integrated upward.

## Part 2: worked decision doc (l2_evict_manager)

A filled-in instance of the [designing-tb-architecture] 7-section skeleton. Copy the shape, swap the module.

**1. Interface list & agent partitioning**

| DUT interface | Agent | Direction |
|---|---|---|
| backend evict (`backend_evict_i/valid/ready`) | `evict_req_agent` | active — drives evict requests (from tag_array) |
| snoop channel × NoMstPorts (`snoop_req_o` / `snoop_resp_i`) | `snoop_agent[N]` | reactive — responds to snoop requests as the masters |
| ACE downstream (`ace_req_o` / `ace_resp_i`) | AXI/ACE **VIP** (slave mode) | reactive — models LLC/memory; don't hand-build, use VIP |
| status/notify outputs (`evict_snoop_notify`, `evict_ongoing`, `is_backup_evict`) | folded into `evict_req_agent` monitor | passive — observed only |

**2. Stimulus strategy**

- Constrained-random on the backend-evict agent: randomize address, dirty/clean, backup-vs-normal, write-clean-vs-writeback.
- Directed tests for pass-6 destructive scenarios: reset-in-flight during SEND_WRITEBACK, snoop-hits-evicting-line, all-masters-snoop-simultaneously.
- **Error-injection infrastructure** (pass-8 unit-level features): a hook to force `data_resp_i.ce/ue` — build it now, it can't be added cheaply later.

**3. Checker strategy**

| What | Mechanism |
|---|---|
| Evict transaction correctness (WB snoop=011 / WriteClean snoop=010) | scoreboard vs reference model |
| ACE protocol compliance downstream | ACE VIP built-in checks |
| Timing contract "notify 2-3 cyc before AC snoop" | SVA assertion (see [../../planning-coverage-model/reference/coverage-sva-patterns.md]) |
| ECC ce/ue correct handling | ECC reference model + scoreboard |
| Snoop-response / writeback ordering | scoreboard ordering check |

Every coverpoint from the coverage model must appear here with a checker behind it — no coverpoint without a self-check.

**4. Reference model choice**

- Coherence/eviction: a transaction-level model tracking cacheline state (MESI) and predicting snoop set + writeback need. Model to the granularity the scoreboard needs, no finer.
- ECC: an independent golden encode/decode model (separate from the DUT's ECC).
- No cycle-accurate model needed — transaction-level suffices for eviction ordering.

**5. Coverage collection points**

- FSM/state covergroups → in the passive monitor of `evict_req_agent`.
- Snoop response × cache-state cross → in a collector that sees all snoop agents.
- Sample on transaction completion / state transition, never on the raw clock.

**6. Infrastructure**

- Reset sequence with reset-in-flight injection (needed by the pass-6 Q4 feature).
- Config knobs: `NoMstPorts`, `BankId` — the TB must sweep these (pass-2 parameters).
- Single clock domain here; if a variant crosses domains, see [../../extracting-verification-features/reference/archetype-cdc.md].

**7. Reuse boundary**

- Make `snoop_agent` and the coherence scoreboard passive-capable so the L2 subsystem env can reuse them.
- The ACE VIP is already reusable; keep its config external.

## Where each vPlan field lands in the TB

Consistency check (also enforced by [auditing-vplan-traceability]): every feature must have a producer, a checker, and a collector.

| vPlan field | TB landing |
|---|---|
| Test_Type = Constrained-Random | a sequence on the relevant agent |
| Pass_Fail = Check against RM | scoreboard + predictor |
| Pass_Fail = Assertion Check | an SVA property |
| Coverage_Method = Functional Coverage | a covergroup in a monitor/collector |
| Method = formal | not in this TB — a formal testbench (see [assigning-verification-method]) |
| TB_Component | the agent/scoreboard named here — this is the column the lint checks for gap-no-tb |

## Engineering case: out-of-order / multi-model scoreboarding

**"Versatile UVM Scoreboarding" (Andersen, Jensen, Steffensen, SyoSil ApS, DVCon Europe 2014+) — fully verified from source text; released open-source under Apache 2.0 (Accellera UVM Forum "119-versatile-uvm-scoreboard").** The canonical counter-model to the Cookbook's predictor-centric scoreboard, for when the simple compare-vs-predictor isn't enough:

- **Separate compare from predict.** It rejects the `expect()`-function pattern (which interleaves comparison with queue modeling and can only check the DUT). Instead: the **REF (predictor)** models the DUT at transaction level; the **SCB (comparator)** does *not* model the DUT — it only queues transactions and compares streams. This lets the predictor be written in SC / Python / or even be a silicon log.
- **Out-of-order & multi-stream matching**: an M×N structure of queues × producers; queues hold meta-transactions keyed by a checksum in an associative array (fast search). Comparison is a swappable Strategy: out-of-order 1:1, strict in-order, or in-order-within-producer (the default).
- **Reuse across levels & models**: the same scoreboard is reused module→SoC, and across RTL/gate/SC/Python reference models and FPGA/ASIC logs (non-UVM connectivity via UVM Connect).
- Take-away for the decision doc §3/§7: if the DUT reorders transactions or you want the predictor in another language, design the scoreboard as separated REF+SCB with an out-of-order compare strategy, and make it passive-capable for upward reuse.

## Further reading

- UVM Cookbook (Verification Academy / Siemens) — component roles, agent/scoreboard/predictor patterns, active/passive reuse.
- UVM 1.2 User's Guide (Accellera) — the base-class contract.
- SyoSil versatile scoreboard (Apache 2.0) — a real, reusable out-of-order scoreboard implementation.
