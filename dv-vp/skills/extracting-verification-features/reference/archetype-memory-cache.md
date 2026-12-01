# Archetype: Storage / Cache / FIFO / DMA / Coherence

The domain checklist applied in pass 5. Applies to tag/data arrays, victim buffers, FIFOs, DMA, cache controllers, and coherence logic.

**Stackable**: a cache controller is often simultaneously a bus interface (apply [archetype-bus-protocol.md]) and an FSM (apply [archetype-control-arbiter.md]).

## Contents
- Full/empty/boundary
- Allocation and reclamation
- Hit/miss/replacement
- Data integrity and coherence
- Address and alignment
- Out-of-order and concurrency
- Reverse-scan hints

## Full/empty/boundary (the most classic escape point)

For every storage structure (FIFO, buffer, queue):
- **Write when full, read when empty** — each is a feature, and each has both a correct and an error expectation
- **Boundary flip of full/empty**: the exact cycle going from N-1 to full, or from 1 to empty — are the flag bits correct
- **Simultaneous read and write at the full/empty boundary**: a push and a pop arrive at the same time, depth stays unchanged, are the flag bits correct?
- **Almost-full/almost-empty** thresholds: does the flip at threshold ±1 happen correctly?
- Real-world example (`l2_victim_buffer`): two slot classes, normal slots + backup slots, with `victim_valid_o`/`fill_ready_o`/`backup_fill_ready_o`. Both slot classes full at once, priority consumption (backup first) — a feature.

## Allocation and reclamation

- The full allocate-use-reclaim lifecycle, each transition a feature
- **Double allocation**: the same resource allocated twice
- **Reclaim without allocation**: freeing a slot that was never allocated
- **Allocate-reclaim race**: alloc and dealloc of the same slot in the same cycle
- Real-world example: `is_backup_evict_i` distinguishes which slot an `evict_done` belongs to — getting the reclaim attribution wrong causes a slot leak or a premature release, a high-risk feature

## Hit/miss/replacement

- hit / miss are each a feature
- **Replacement policy** (LRU/random/…), each decision path
- **Way conflict**: the selection among multiple ways within the same set
- **Dirty-line replacement vs clean-line replacement** — the paths differ (a dirty line must be written back)
- **Replacing a line that is currently being accessed** (replacement-vs-access race)

## Data integrity and coherence

- **ECC**: correctable (ce) / uncorrectable (ue) / no error, each a feature; ce+ue simultaneously; data correctness after correction (see [archetype-datapath.md])
- **Coherence state machine** (MESI/MOESI…): the behavioural transitions between states — what causes a move, what is legal/illegal from each state, and the guard conditions that block a transition
- **Coherence race**: a snoop and a local access hit the same line at the same time
- **Writeback ordering**: the completion order of dirty-data writeback versus the snoop response (the real-world `l2_evict_manager` comment explicitly mentions "coordinating the completion order of the snoop response and the data writeback" — that is a high-risk feature)

## Address and alignment

- Aligned access / unaligned access (if supported)
- Cross-line/cross-page boundary access
- Address aliasing (different addresses mapping to the same set/way)
- Address boundaries (lowest/highest address, wrap around)

## Out-of-order and concurrency

- Multiple outstanding transactions
- Responses returning out of order
- The ordering of reads and writes to the same address (RAW/WAR/WAW hazards)
- Real-world example: `hazard_hit_o` — the behavior when the buffer detects an address hazard is a feature

## Reverse-scan hints

The spec for storage-class modules usually only writes "the normal read/write path" and almost never writes: the precise behavior at the full/empty boundary, the allocation/reclamation race, the replacement-vs-access race, all of the coherence transitions. **These are exactly the high-risk features that the pass 2 RTL reverse scan digs out and that have no traceable source in the spec.**

## Engineering case references

**"ACE'ing the Verification of a Coherent System Using UVM" (Luo et al., Synopsys + MindSpeed, DVCon) — fully verified from source text.** A firsthand case of coherence verification, with things you can borrow directly:

- **Two golden invariants** (system-level checks, must be listed as features): (1) the dirty state of a cacheline **can exist in only one** master's cache; (2) the unique state **can exist in only one** cache. These are the core assertions of coherence correctness.
- **Data-source ambiguity** (the checker's hard point): the expected data of a ReadOnce may come from — the local cache copy (speculative), the snooped master's cache (hit), slave memory (miss), the ACE bus (not allocated). The scoreboard must decide "where this expected data should come from this time," which is where the real complexity of a coherence checker lies.
- **Snoop start/end phases**: the cacheline state of the snooped master changes dynamically between the "snoop start phase" and the "snoop end phase" (local store, writeback/evict, other outstanding snoops) — each phase window is a feature.
- **The 7 permutation dimensions of stimulus**: cache state, transaction type, burst length/size, snoop mechanism + snooped state + response, speculative fetch, snoop filtering, interconnect scheduling. The pass 7 dimensional decomposition can be listed directly from this.

Matched to the L2 ACE cache (this project's source module is precisely ACE coherence).
