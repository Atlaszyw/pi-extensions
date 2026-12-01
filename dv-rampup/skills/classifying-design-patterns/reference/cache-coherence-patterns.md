# Cache, Coherence, and Memory-Subsystem Patterns

Tag arrays, replacement, directories, MSHRs, write buffers, DRAM scheduling, and cache ECC. Signal shapes below are grep-confirmed against CVA6, BlackParrot, OpenPiton, cv-hpdcache, BaseJump STL, OpenTitan, and an open DDR3 controller.

**Read this file when** signals match `tag|way|set|assoc|lru|plru|rrpv|victim|evict|coh|mesi|moesi|shar|dir|mshr|miss|pending|wbuf|wbuffer|store_buf|refill|snoop|bank|row_open|refresh|ecc|secded|syndrome`, or when Phase 1 reports an array whose first dimension is an associativity parameter.

## Width laws that identify the structure outright

**Replacement policy is identifiable by bit count per set, before reading any logic:**

| Bits per set | Policy | Note |
|---|---|---|
| `ways - 1` | Tree pseudo-LRU | heap-indexed binary tree |
| `ways` | Access-bit / NRU pseudo-LRU | one bit per way, cleared when all set |
| `ways*(ways-1)/2` | Matrix true-LRU | 6 bits for 4-way, 28 for 8-way |
| `2 * ways` | RRIP family | 2-bit re-reference counter per way |
| 0 | Random (LFSR) | no per-set state at all |

Miscounting here misidentifies the policy, and the verification implications differ completely.

**Naming lineage**: `_p`/`_lp`/`_i`/`_o`/`_n`/`_r` suffixes mark BSG-derived RTL (BlackParrot, BaseJump); `_d`/`_q` marks ETH/OpenHW or lowRISC lineage. Knowing the lineage predicts the rest of the conventions before you read the logic.

**This taxonomy is not exhaustive.** Coherence protocols in particular are heavily customized. Record unplaceable structures with their state encoding and transient-state mechanism described.

---

## 1. Set-Associative Tag Array and Way Selection

**Recognition**: A `genvar` loop of per-way tag comparators producing a one-hot hit vector, usually with an accompanying `$onehot0(hit_way)` assertion. The coherence state is commonly a **field inside the tag-array struct** (`.tag` and `.state` on the same packed element), not a separate array — so a hit test reads `tag_match & (state != INVALID)` rather than a separate valid bit. Data may be **banked by way**, letting a hit read one bank when the way is known early.

**Design intent**: Parallel comparison across all ways is what keeps hit latency at one cycle. Co-locating state with tag means one SRAM read yields both. The costs: comparators scale linearly with associativity, and way-banked data trades a wider output mux for narrower SRAMs.

**Verification**: Prove the hit vector is one-hot-or-zero — two ways matching means a duplicate or aliased tag write, a classic escape. Test back-to-back fills that could double-write a tag, an invalidate racing a fill into the same set, and a no-hit on an invalid way whose stale tag bits still match.

**Reference implementation**: common_cells has no cache/tag-array module — the parallel rule-compare → selected-index decode shape is closest to `cc_addr_decode` (`NoRules`/`NoIndices` rule table, `dec_valid_o`/`dec_error_o`); canonical open-source tag arrays: CVA6, cv-hpdcache: https://github.com/pulp-platform/common_cells/blob/master/src/cc_addr_decode.sv

## 2. Replacement Policy

**Tree pseudo-LRU** — a field exactly `ways-1` bits wide with heap-style index arithmetic (`2**i - 1` offsets), usually as a paired encode/decode module and stored in a **separate stat/status memory** from the tag memory, updated by a masked SRAM write. The decode side produces a mask touching only the `log2(ways)` nodes on the path to the accessed way.

**Access-bit NRU** — `ways` bits per set. Update is a single OR (`plru | updt_way`), and when the OR makes all bits 1, the state resets to just the current way. Victim search prefers invalid ways, then any way whose bit is 0.

**Matrix true-LRU** — `ways*(ways-1)/2` bits, one order bit per way pair. Exact ordering, quadratic growth, so it only appears at low associativity and latency-critical levels.

**Random** — an LFSR with no per-set state, typically as `repl_way = all_ways_valid ? rnd_way : invalid_way`.

**RRIP** *(inferred — no open-source SystemVerilog reference was located; recognize it structurally)*: a 2-bit `rrpv` counter **per way**, victim is the way at maximum value, insertion sets a near-maximum value rather than 0, and a hit promotes to 0. The distinguishing feature is "insert distant, promote on hit."

**Design intent**: Tree PLRU buys `ways-1` bits instead of true LRU's quadratic cost, accepting that it can evict a recently-used way whose sibling subtree was not visited. NRU costs one more bit than the tree but has a much shorter update path and naturally yields a *set* of candidates, which designs exploit to prefer clean or invalid ways. Matrix LRU buys exactness at quadratic cost. Random costs nothing per set and is chosen where a wrong eviction is merely a refetch — as in a write-through cache with no dirty writeback.

**Verification**: For tree PLRU, **the heap index arithmetic is the single most common off-by-one source in a cache model** — get it wrong and you corrupt an unrelated way's history. Drive all `2^(ways-1)` history patterns through encode and compare against a reference tree walk; verify decode touches only the path nodes and never a sibling subtree; verify that after accessing way W, W is not the predicted victim. For NRU, hit the saturation edge specifically: access the last remaining 0 bit and confirm the next update resets to just that way. For matrix LRU, verify no cyclic ordering (A>B>C>A) is reachable from the update rule. For random, verify the invalid-way priority actually overrides the LFSR — that priority, not the randomness quality, is the correctness property.

**Reference implementation**: common_cells `cc_plru_tree` (`Entries`, one-hot `used_i` → one-hot `plru_o` — the tree-pseudo-LRU of this entry, heap-indexed `ways-1`-bit state): https://github.com/pulp-platform/common_cells/blob/master/src/cc_plru_tree.sv

## 3. Coherence Directory

**Recognition**: The fingerprint of a **full-map plus duplicate-tag hybrid** is a triple of parallel arrays:

```systemverilog
logic [num_lce_p-1:0]                    sharers_hits;        // presence bit per sharer
logic [num_lce_p-1:0][lg_assoc_lp-1:0]   sharers_ways;        // which way in that sharer's cache
bp_coh_states_e [num_lce_p-1:0]          sharers_coh_states;  // per-sharer state
```

A plain full-map directory needs only the first; a plain duplicate-tag design does not need the presence vector. Storage is one entry per (set, way), often **segmented per cache type** so each segment sizes to that cache's associativity.

**Coherence state encoding is worth checking closely.** A typedef whose values are non-sequential bit patterns is a **property encoding**, not an arbitrary enum — for example `I=000, S=001, E=010, F=011, M=110, O=111`, where bit 2 means potentially-dirty, bit 1 means owned, bit 0 means exclusive. Downstream logic then tests properties (`state[2]` for dirty) rather than comparing against state names, which is easy to misread as a magic-number bug when it is deliberate.

**Design intent**: Storing each sharer's *way* rather than just its presence lets the directory send a precise point-to-point invalidate instead of a broadcast probe. Segmenting by cache type avoids over-provisioning every segment for the worst-case associativity. The cost is `num_sharers × log2(assoc)` bits per set on top of the presence vector, plus a decode stage to route to the right segment.

**Verification**: The load-bearing invariant is that a sharer's presence bit is set **iff** some way in that sharer's corresponding tag row is in a non-invalid state. An inconsistency sends an invalidate to the wrong cache or omits one entirely — a silent coherence violation, and one that is very hard to catch without a directory-versus-cache cross-check scoreboard. Also verify that reserved or unused combinations of a property-bit encoding are unreachable from the transition logic.

*(A snoop filter, where present, is the presence-vector half of this pattern with the way and state fields removed — a bit vector per set with no coherence state, used only to gate whether a probe is forwarded.)*

**Reference implementation**: none in common_cells (the library has no coherence/directory logic — see computation-patterns §4); the parallel tagged-entry search this entry's presence-vector compares resemble is `cc_id_queue` (`IdWidth`, `Capacity`, `NumCmpPorts`); canonical open-source directories: OpenPiton, BlackParrot: https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 4. MSHR — Miss Status Holding Registers

**Recognition**: Two very different shapes.

- **Single-entry blocking**: one `mshr_t mshr_q` register (not an array), with collision detection against the one live miss. Crucially there are usually **two separate comparisons** — a full line-address match and an **index-only match**.
- **CAM-based multi-entry**: an array of per-entry state (`state_mem[N]`) plus a same-cycle combinational compare across *all* entries producing `hit`/`hit_index`, guarded by `state != INVALID`. Plus priority encoders for the first empty and first pending slot, and often a **per-entry counter sized to the max sharer count** for tracking outstanding invalidation acks.

**Design intent**: The single-entry form has no CAM and closes timing trivially, but secondary-miss merging degenerates into "stall everything touching this line — or even this set — until the one MSHR drains," giving up memory-level parallelism entirely. The CAM form's associative compare is precisely what lets a second request to a pending line **merge** into the existing entry rather than allocating or stalling. Its cost is O(N) comparators plus priority encoders, all of which must fit in the tag-compare cycle.

**Verification**: For the single-entry form, the **index-only match** exists to stop two different lines in the same set from being filled into conflicting ways at once — testing only same-line collisions and missing the same-index-different-tag case is a common escape. Also test the replay path for a request that was told to wait and whose cache state changed underneath it before it re-issued. For the CAM form, verify: a true secondary miss merges and does not allocate a second entry; a false hit never occurs against an entry whose state is invalid (that guard is the exact line most likely to be weakened in a refactor); the invalidation-ack counter reaches the count implied by the directory's sharer popcount before the entry retires — an off-by-one there completes a coherence transaction before every sharer has actually invalidated; and entry exhaustion backpressures rather than corrupting the empty-slot index.

**Reference implementation**: none in common_cells — no MSHR module; the closest packaged in-flight-tagged-transaction tracker (per-entry state array + same-cycle compare, merge-before-allocate semantics) is `cc_id_queue` (`IdWidth`, `Capacity`, `FullBw`, `NumCmpPorts`); canonical open-source MSHRs: cv-hpdcache, BlackParrot: https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 5. Pending and Transient State

**Recognition**: A signal named `pending` that is a **counter, not a flag**, indexed per way-group, with `pending_o = (count != 0)`. In the BlackParrot case the counter is explicitly **non-saturating**, and the authors added their own overflow and underflow assertions. Transient/speculative metadata lives in a *separate* array with independently writable sub-fields (`spec`, `squash`, `fwd_mod`, `state`) rather than one flat transient-state enum.

**Design intent**: A counter is required because multiple outstanding transactions can touch the same way-group concurrently in a directory protocol — a single flag would lose track of how many remain in flight. Splitting speculative metadata into independent fields lets different pipeline stages update different aspects in the same cycle without a read-modify-write hazard on the whole struct.

**Verification**: The non-saturating counter is dangerous by the authors' own admission — hammer the overflow and underflow boundaries specifically. **Those built-in assertions are the escape-bug detector; finding them weakened or removed in a derivative design is itself a red flag when auditing.** Also verify protocol-illegal combinations (squash asserted on a way-group with no speculative access outstanding) are unreachable.

**Reference implementation**: the non-saturating pending counter (`count != 0` occupancy flag) is `cc_delta_counter` (`Width`, `delta_i`, `down_i`, `clr_i`/`load_i`) or `cc_credit_counter` (`NumCredits`, `credit_left_o != 0` semantics) in packaged form: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 6. Write Buffers, Store Buffers, Victim Registers

**Recognition**:
- **Write-combining buffer**: a tiny fixed depth (2–3 entries named `el0`/`el1`, not a generic FIFO) whose entry struct carries a **per-byte** mask/dirty/valid field — byte granularity is what allows sub-word stores to merge without a read-modify-write. Load bypass compares against **all buffered entries plus the entry being enqueued this cycle**.
- **Speculative/commit store buffer**: two parallel same-shaped circular buffers, one literally speculative and one committed, plus a `page_offset_i`/`page_offset_matches_o` pair — 12 bits of untranslated page offset, the signature of a VIPT-safe partial match made before the physical tag is known.
- **Victim register**: often just `evict_cl_q` plus `evict_way_q` inside the miss-handler FSM, held for one writeback, rather than a standalone multi-entry victim buffer.

**Design intent**: Stores drain through the small buffer so they do not contend with loads for the cache array port; depth is deliberately tiny because it only absorbs store-to-array latency, not queueing — which is why overflow is guarded by a hard assertion rather than backpressure. Splitting speculative from committed stores lets a flush discard a whole sub-queue instead of needing per-entry rollback.

**Verification**: Byte-mask merge correctness — two partial-word stores to the same line in different byte lanes must both survive. The load-bypass path must include the entry **being enqueued in the same cycle**; missing that bypass is a classic RAW escape where a load sees stale data one cycle after the store that should have forwarded to it. For the split store buffer, a flush must clear the speculative queue without disturbing a commit-queue drain in progress, and the page-offset match must be tested against real intra-page aliasing (a false negative breaks memory ordering; a false positive over-stalls loads). For the victim register, check the race where a refill overwrites a way while the evicted dirty line has not yet been written back.

**Reference implementation**: no byte-mask merge buffer in common_cells — the closest packaged fixed-depth buffering shape is `cc_fifo` (`Depth`, `FallThrough`, `data_t`, `usage_o` occupancy); the load-bypass compare is user RTL: https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 7. DRAM Controller — Bank, Row, Refresh

**Recognition**: A per-bank open-row tracker is the fingerprint of any open-page scheduler regardless of vendor:

```verilog
reg [BANKS-1:0]     row_open_q;                // is a row open in this bank
reg [ROW_W-1:0]     active_row_q [0:BANKS-1];  // which row
```

Plus JEDEC command opcodes as localparams (ACTIVATE / READ / WRITE / PRECHARGE / REFRESH), and a refresh counter derived from a constant shaped like `64000 * MHZ / 8192` — literally the tREFI formula (64 ms across 8192 rows) baked into RTL. The three-way branch on access is the giveaway: row hit goes straight to read/write, row miss precharges first, no open row activates.

**Design intent**: Open-page holds a row active across consecutive accesses to amortize activate latency — a large win for spatially local traffic, at the cost of a precharge round trip on a row miss and worse worst-case latency for random access. A close-page policy would precharge immediately after each access instead. Note that a row cannot be held open indefinitely regardless, because refresh eventually forces it closed.

**Verification**: Exercise all three cases — row hit, row miss, row empty — per bank. The refresh-versus-open-row interaction is a classic scheduler livelock: refresh must force-close every open row, and the state machine must resume its *original* target state afterwards rather than getting stuck. Also verify bank interleaving: back-to-back requests to different banks must not serialize behind an activate meant for the other bank.

**Reference implementation**: no DRAM controller in common_cells; the address → bank/row-field split this entry's per-bank tracker consumes is `cc_mem_to_banks`/`cc_mem_to_banks_detailed` (`AddrWidth`, `NumBanks`, `MaxTrans`); canonical open-source controllers: the open DDR3 controller cited in this file's preamble: https://github.com/pulp-platform/common_cells/blob/master/src/cc_mem_to_banks.sv

## 8. Cache ECC — SECDED

**Recognition**: Module names following `prim_secded_[inv_]<total>_<data>_(enc|dec)` (e.g. `39_32`, `72_64`). Encode is one XOR-reduction per parity bit against a precomputed mask constant. Decode produces a syndrome narrower than the data, a separately computed overall parity, a one-hot failing-bit position, and correction as `dout = din ^ err_bit_pos`.

**The SECDED fingerprint is two distinct error outputs** — correctable and uncorrectable — rather than one flat error bit. Parity/EDC-only designs have one; true SECDED always has both. An `_inv` variant additionally XORs a constant mask so that no legal codeword is all-zero or all-one.

**Design intent**: Soft errors are dominated by single-bit upsets, so correcting inline stops a fault from escalating to a machine check. The inversion exists because an all-zero data word would otherwise produce an all-zero codeword, indistinguishable from every wire being stuck at zero. Cost is roughly 11–22% storage overhead plus syndrome decode on every read.

**Verification**: Inject every single-bit flip across the **full codeword, including the parity bits themselves** — flipping a parity bit must also be correctable — and confirm the right bit is corrected. Inject every double-bit combination and confirm the uncorrectable flag fires and the data is *not* silently "corrected" to something wrong. With an `_inv` variant, verify the inversion mask is applied on encode and the matching un-inversion on decode; applying one without the other is a common integration bug.

**Reference implementation**: common_cells `cc_ecc_encode`/`cc_ecc_decode` (`DataWidth`, `parity_t = ecc_get_parity_width(DataWidth)`; encode = one XOR-reduction per parity bit against mask constants; decode = `syndrome_o` + `single_error_o`/`double_error_o` — the correctable/uncorrectable dual outputs of this entry): https://github.com/pulp-platform/common_cells/blob/master/src/cc_ecc_encode.sv
