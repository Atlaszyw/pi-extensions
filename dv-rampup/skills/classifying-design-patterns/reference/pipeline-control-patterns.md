# Pipeline Control, Hazards, and Out-of-Order Structures

Control-plane structures: how a pipeline stalls, kills, forwards, reorders, and recovers from misspeculation. Signal names below are grep-confirmed against CVA6, BOOM, XiangShan, Ibex, Rocket, ZipCPU `skidbuffer.v`, and PULP `common_cells`.

**Read this file when** signals match `stall|kill|flush|squash|redirect|bypass|forward|hazard|scoreboard|rob|issue|rename|commit|retire|replay|mispredict|credit|skid|spill|valid.*ready`, when Phase 2 reports backpressure that is not a simple valid-ready pair, or when a module holds more in-flight transactions than it has pipeline stages.

**This taxonomy is not exhaustive.** Control planes are where designers improvise most. Anything unplaceable goes to unclassified with its recovery mechanism described.

---

## 1. Kill Chains vs Flush Domains

**Recognition**: Two distinct mechanisms that look similar and are not.
- **Per-stage kill**: one combinational signal per pipeline register gating that stage's valid flop — Rocket has `ctrl_killd`, `ctrl_killx`, `ctrl_killm`, each an OR of several causes, feeding `ex_reg_valid := !ctrl_killd` and so on. Ibex names it `instr_valid_clear_o`. Grep `ctrl_kill[a-z]+`, `*_reg_valid`, `*_valid <= !.*kill`.
- **Scoped flush fan-out**: a controller FSM driving *independently scoped* flush outputs, not one global flush — CVA6 emits `flush_if_o`, `flush_unissued_instr_o`, `flush_id_o`, `flush_ex_o`, `flush_bp_o`, `flush_icache_o`, `flush_dcache_o` (with `flush_dcache_ack_i` back), `flush_tlb_o`, each asserted under a different branch of one `always_comb`.

**Design intent**: Kill is fine-grained — "this one instruction must have no architectural effect" — computed per stage so replay, mispredict, and exception all reuse the same valid-gating point instead of three flush trees. Flush scoping exists because a single flush bit over-flushes: killing an in-flight D-cache line fill on every branch mispredict wastes work and can livelock against fence operations. The cost of kill is debuggability (many OR'd causes behind one signal); the cost of scoped flush is more wires and more boundary cases between domains.

**Verification**: Hit every OR term of each kill signal individually, then combinations firing the same cycle. The classic escape is a late-arriving exception or replay racing past the kill's combinational cone and getting registered anyway — a one-cycle phantom retire. For flush domains, test overlapping requests (branch mispredict while a fence-triggered cache flush is still waiting for its ack); losing a flush request that arrives during a slower flush is the common bug. Also test crack/µop sequencers (`stall_macro_deco`, `fetch_stall_o`) interrupted mid-stream by a flush — a sequencer that ignores `flush_i` keeps emitting stale µops into a redirected pipeline.

**Reference implementation**: no kill/flush module in common_cells (kill chains are CPU RTL — Rocket `ctrl_killd`, CVA6 `flush_*`); the only packaged flush-input contract is `cc_spill_register_flushable`'s `flush_i` (synchronous drain, documented `flush_i |-> ~valid_i`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_spill_register_flushable.sv

## 2. Hazard Detection and Bypass Networks

**Recognition**:
- **Scoreboard RAW check**: a small combinational comparator per source register — CVA6's `raw_checker.sv` takes `rs_i` and an array `rd_i[NR_SB_ENTRIES]` with `still_issued_i[...]`, computes `same_rd_as_rs` split into `_before`/`_after` relative to `issue_pointer_i`, and returns the *nearest* producer. Rocket's cheaper in-order form is scalar booleans: `id_ex_hazard`, `id_mem_hazard`, `id_wb_hazard`, `id_sboard_hazard`.
- **Bypass network**: a prioritized source list resolved by a priority encoder. Rocket builds `bypass_sources` then selects with `PriorityEncoder`. CVA6 has `forward_rs1/rs2/rs3`, `rs1_forwarding_o`, plus a dedicated same-cycle ALU-to-ALU path (`alu_bypass_t`, `is_alu_bypass`). BOOM expresses it at the issue queue instead: `iw_p1_bypass_hint`, `bypassables`.

**Design intent**: A linear CAM against N in-flight producers replaces an O(N²) dependency matrix and is acceptable while the window is small. Rocket's scalar booleans are cheaper still but only work for strictly in-order, one-instruction-per-stage pipelines — they do not generalize to superscalar. Bypass sources must be prioritized nearest-producer-first because several stages can hold a value for the same destination; a dedicated ALU-to-ALU bypass exists solely to shave one cycle off back-to-back dependent ALU ops, paying for an extra network used by one FU class.

**Verification**: The "before vs after the issue pointer" tie-break — which producer is genuinely nearest — is the classic off-by-one. Test multiple live producers of the same register simultaneously, and the `x0`/zero-register special case. For bypass, exhaustive same-cycle multi-producer scenarios and the forward-vs-stall boundary. Note the asymmetry: bypassing when it should have stalled forwards stale data (a correctness escape), while stalling when it could have bypassed is only a performance bug — easy to miss precisely because the data stays correct.

**Reference implementation**: no hazard/bypass module in common_cells (bypass networks are CPU RTL — Rocket `PriorityEncoder`, CVA6 `forward_rs1`); the nearest-producer priority-resolve shape is `cc_lzc` (`Width`, `Mode` = `LZC_TRAILING_ZERO_CNT` — lowest-index-wins encode): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 3. Scoreboards, Reorder Buffers, Issue Slots

**Recognition**:
- **Scoreboard with cancel bit**: entries `{issued, cancelled, sbe}` in `mem_q[NR_SB_ENTRIES]`, with `still_issued = issued & ~cancelled`, tracked by `issue_pointer_q` and per-port `commit_pointer_q`.
- **ROB as structure-of-arrays**: one array per field, not one array of wide structs — BOOM has parallel `rob_val`, `rob_bsy`, `rob_unsafe`, `rob_exception`, `rob_predicated`, `rob_fflags`, indexed by row, with commit gated on `rob_val(head) && !rob_bsy(head) && !mispredict`.
- **Issue slot with wakeup/select**: per-slot valid and uop registers, `killed = IsKilledByBranch(...)`, wakeup by comparing against physical destination (`wu.bits.uop.pdst === prs1`), and a request/grant array with `assert(PopCount(grant) <= issueWidth)`. Age order maintained by **physically compacting the slot array each cycle** (`shamts_oh`), not by an age matrix.
- **Speculative wakeup**: `iw_p1_speculative_child`, `iw_p1_bypass_hint`, re-armed via `rebusy`.

**Design intent**: A `cancelled` bit avoids a combinational shift network across the whole scoreboard on flush — cancelled entries drain out through the normal commit pointer producing no architectural effect, at the cost of one bit plus a guard everywhere issued state is read. Structure-of-arrays keeps each port's write-enable fan-in small instead of read-modify-writing a wide packed struct every cycle. Compaction-based age ordering avoids an explicit N×N age matrix at the cost of a shift network every cycle. Speculative wakeup lets a load-dependent op issue before the load is known to hit, trading a replay path for the load-to-use bubble.

**Verification**: A cancelled entry must never accept a late writeback racing the flush, and commit must treat a cancelled head as a no-op. For the ROB, test multiple commit-blocking conditions racing on the same entry the same cycle — designers guard this with assertions like `assert(!(PopCount(flush_commit_mask) > 1))`, and that assertion silently failing to fire due to a masking bug is exactly the escape class. For speculative wakeup, the signature bug is an op issued optimistically then neither correctly re-parked nor correctly re-issued when `rebusy` fires.

**Reference implementation**: no scoreboard/ROB module in common_cells (ROBs are CPU RTL — BOOM `rob_*` arrays); the closest packaged in-flight-tagged-tracking structure (per-tag entry search, retire-by-ID order) is `cc_id_queue` (`IdWidth`, `Capacity`, `FullBw`, `NumCmpPorts`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 4. Circular Pointers with a Wrap Bit (cross-cutting)

**Recognition**: A pointer into a circular structure declared **one bit wider than the index needs** — BOOM's `ldq_head/ldq_tail = Reg(UInt((ldqAddrSz+1).W))`; XiangShan wraps this in an `FtqPtr` type with `isBefore`/`isAfter` helpers. Grep for `+1).W`, `*Ptr` structs with a flag field, `isBefore|isAfter|IsOlder`.

**Design intent**: The extra MSB distinguishes full from empty (both otherwise show `head == tail`) without a separate fill counter — one bit cheaper, but every comparison must go through a wrap-aware function instead of native unsigned compare.

**Verification**: The wraparound itself, where the pointer transitions through the MSB flip, is the single highest-value corner case in the whole structure. An off-by-one here corrupts full/empty detection only once every `2^N` entries, so constrained-random badly under-hits it — this needs directed tests at the boundary. This same idiom appears in ROBs, load/store queues, fetch target queues, and FIFOs; when you see the extra bit, check every comparison on that pointer.

**Reference implementation**: common_cells `cc_ring_buffer` (`Depth` power of two — `ASSERT_INIT(CheckDepthPow2, cc_pkg::is_power_of_2(Depth))`, `AddrWidth+1` pointers `rptr_q`/`wptr_q` distinguishing full from empty) and `cc_passthrough_stream_fifo` (extended `$clog2(Depth)+1` pointers): https://github.com/pulp-platform/common_cells/blob/master/src/cc_ring_buffer.sv

## 5. Register Renaming

**Recognition**:
- **RAT with per-branch snapshots**: `map_table` (arch→phys) plus a full array of checkpoints `br_snapshots = Reg(Vec(maxBrCount, Vec(numLregs, ...)))` written at every branch and restored in one cycle on mispredict (`map_table := br_snapshots(uop.br_tag)`), with a separate rollback path from a committed shadow table.
- **Free list**: a bitmask `Reg(UInt(numPregs.W))` with `br_alloc_lists(maxBrCount)` recording allocations since each branch; deallocation is the OR of three sources — `com_deallocs`, `br_deallocs = br_alloc_lists(tag) & Fill(n, mispredict)`, `rollback_deallocs`.

**Design intent**: Snapshotting the entire RAT per in-flight branch makes recovery a one-cycle table select instead of an iterative walk backwards through rename history — the classic trade of area (`maxBrCount` full RAT copies) for recovery latency. The free list uses a bitmask for the same reason: one AND-mask frees an entire branch's speculative allocations in a cycle.

**Verification**: Back-to-back nested branches consuming all `maxBrCount` tags — exhaustion must stall dispatch, not alias a tag. A mispredict must restore state exactly as of that branch's rename point, not one instruction off. For the free list, the whole point of the structure is that physical registers neither leak nor double-free across repeated mispredict storms: run long randomized misprediction stress and check the free-bit count returns to a stable baseline. `com_deallocs` racing `br_deallocs` on the same register in the same cycle is the common escape.

**Reference implementation**: no rename module in common_cells (RAT/free-list are CPU RTL — BOOM, XiangShan); the free-list bitmask and its allocate/deallocate AND-OR updates have no packaged equivalent: https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 6. Branch Prediction and Redirect

**Recognition**:
- **BHT**: `{valid, saturation_counter[1:0]}` per row, **direct-indexed with no tag**, prediction is the counter MSB.
- **BTB**: direct-mapped target table, **no tag**, updated only on misprediction, with a small dedicated write-port state machine (`btb_ram_we_update`, `btb_ram_addr_update`).
- **RAS, simple**: shift the whole stack on push/pop, invalidate the bottom entry on pop.
- **RAS, speculative**: separate speculative and committed pointers with snapshot metadata (`ssp`, `tosw`) returned per prediction so a mispredict restores the exact pre-speculative state, plus an independent commit-time repair path.
- **TAGE**: multiple tables of increasing history length, and unlike BHT/BTB these **are tagged**; a saturating `usefulCtr` arbitrates which table wins and which entry is evicted, plus a **periodic global reset FSM** for the useful bits (`usefulResetStart`, `usefulResetSetIdx` sweeping across sets).
- **Redirect/FTQ**: every fetch block carries an `FtqPtr`; recovery is a `Redirect` bundle broadcast to all consumers, each comparing its own held pointer. BOOM's equivalent is a per-uop branch mask (`br_mask`, `br_tag`) checked independently by every structure holding an in-flight uop.

**Design intent**: Predictors are untagged because a misprediction is a performance bubble, not an architectural error — tag overhead is never worth paying, and aliasing is simply accepted. This is worth internalizing: **the same structure that would be a correctness bug in a cache is fine in a predictor.** Updating a BTB only on misprediction halves write-port pressure at the cost of slower retraining. A shift-stack RAS suffices at shallow speculation depth, but once many branches are in flight it must become checkpointable like the RAT. TAGE's useful-bit reset FSM exists because useful counters are sticky and would saturate to all-useful over long runs, degrading allocation; running it as a background sweep amortizes the cost instead of adding a decrement to the hot path. FTQ/branch-mask redirect decouples "which block to discard" from "how each stage discards it," which is what allows speculation past unresolved older branches.

**Verification**: For predictors, verify *performance* properties, not correctness — the real bug to catch is training the table from a wrong-path branch that should never have updated it. BTB aliasing must be tested explicitly since the structure cannot detect it; the escape is a wrong target silently corrected by the redirect path, so a functional bug masquerades as a performance symptom. For a speculative RAS, interleave recursive call/return with mispredicts and verify the exact top-of-stack is restored, not merely a plausible one; also test call depth exceeding RAS depth. For branch-mask squash, the failure mode is a structure checking against "any mispredict" rather than the specific tag — over-squashing kills independent younger instructions, under-squashing lets a wrong-path instruction commit.

**Reference implementation**: no predictor module in common_cells (BHT/BTB/RAS/TAGE are CPU RTL — BOOM, XiangShan, per this file's preamble); the saturating-counter core the BHT's `saturation_counter[1:0]` is built on has no packaged equivalent either: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 7. Load-Store Queue and Memory Disambiguation

**Recognition**:
- **CAM-based LSQ**: per-field arrays (`ldq_order_fail`, `ldq_forward_stq_idx`, `ldq_succeeded`, store-side mirrors), wrap-bit head/tail pointers (see §4), and a content-addressable search each cycle — `lcam_addr`, `lcam_mask`, `lcam_younger_load_mask` — comparing a firing address against every entry, with wrap-aware age helpers. A failed disambiguation sets `order_fail` and forces a replay squash rather than returning wrong data.
- **Split speculative/committed store buffer**: two separate queues with independent pointers (CVA6's `speculative_queue_q[DEPTH_SPEC]` and `commit_queue_q[DEPTH_COMMIT]`), a store entering speculatively but migrating to the commit queue only at commit, and `valid_without_flush_i` distinguishing "record the address for disambiguation" from "actually perform the write." Paired with `kill_req` to abort an in-flight cache request.

**Design intent**: The CAM gives a load visibility into all older in-flight stores without waiting for them to retire, at the cost of deep comparators on the critical address path — which is why real implementations bank or pipeline the compare rather than doing it in one cycle. Splitting the store buffer lets an in-order core speculatively execute loads past unresolved stores for disambiguation purposes while never exposing speculative store *data* to memory, because unlike a load, a store cannot be undone once it reaches memory.

**Verification**: Partial-overlap store-to-load forwarding — byte-granularity overlap that is not a clean full-word match — is the single richest escape source here. Test the matrix of {store older, younger} × {full, partial, no overlap} × {address known, still translating}, and assert `order_fail` fires exactly when it must and never otherwise. For request kill, test `kill_req` asserted on the exact cycle the response might already be arriving, plus one cycle either side.

**Reference implementation**: no LSQ module in common_cells (CAM-based LSQs are CPU RTL — BOOM, CVA6); the parallel search across tagged entries with wrap-aware age helpers is closest in shape to `cc_id_queue` (`IdWidth`, `Capacity`, `NumCmpPorts` — compare ports over tracked tags): https://github.com/pulp-platform/common_cells/blob/master/src/cc_id_queue.sv

## 8. Variable-Latency Handshakes and Elastic Buffers

**Recognition**:
- **Variable-latency FU with kill**: a multi-cycle unit exposes `req.valid/ready` + `resp.valid` **plus a separate `kill` input** wired from the pipeline's kill chain, often delayed to align with when the unit latched the request (Rocket: `div.io.kill := killm_common && RegNext(div.io.req.fire)`).
- **Skid buffer**: `i_valid/o_ready` upstream and `o_valid/i_ready` downstream, with one shadow register that fills **only** when `(i_valid && o_ready) && (o_valid && !i_ready)` — a transfer accepted upstream the same cycle the downstream stalled — and `o_ready = !r_valid`. Parameters commonly `OPT_PASSTHROUGH`, `OPT_OUTREG`, `OPT_LOWPOWER`.
- **Two-stage spill register**: two chained storage stages with `ready_o = !a_full_q || !b_full_q`, `valid_o = a_full_q | b_full_q`, and an explicit `flush_i` carrying a documented contract (`flush_i |-> ~valid_i`). Contrast with a fall-through register, which cuts only the backward `ready` path.
- **Parameterized retiming**: `NumPipeRegs` plus a `PipeConfig` enum (`BEFORE`/`INSIDE`/`AFTER`/`DISTRIBUTED`) driving a generate-for array of individually handshake-decoupled, flush-aware register stages.

**Design intent**: Without an explicit kill, a multi-cycle unit cannot know a mispredict invalidated the op it is midway through — it would later write back a result for an instruction whose tag has been reallocated. The skid buffer exists because registering `ready` on a plain pipeline register breaks the valid/ready protocol unless exactly one cycle of skid capacity catches the in-flight transfer; this is why it appears at nearly every bus-bridge and NoC hop boundary. Skid (1-deep, fills only under backpressure), spill (2-deep, both directions registered), and fall-through (ready-path only) are three points on one latency/throughput/timing-closure curve. Parameterized retiming is manual redistribution of register boundaries, exposed as a build-time parameter so the same RTL closes timing on different nodes without touching datapath logic.

**Verification**: For the kill path, test kill arriving on the request-acceptance cycle, one cycle later, and after `resp.valid` — the escape is a killed op still asserting `resp.valid` into a slot already reallocated to a different instruction. For skid buffers, the breaking sequence is single-cycle backpressure then immediate drain while a new `i_valid` also asserts; verify no transfer is dropped or duplicated across the stall boundary. For any module with a documented usage contract like `flush_i |-> ~valid_i`, check every instantiation site upholds it — violating a module's own contract is a common integration escape. For parameterized pipelines, regression both `NumPipeRegs = 0` and maximum depth: the classic bug is a configuration-dependent valid/data misalignment that appears only for combinations nobody tested, since parameterized IP is usually verified at one configuration point.

**Reference implementation**: common_cells `cc_spill_register` (wrapper, `data_t`, `Bypass`; the two-stage `a_full_q`/`b_full_q` FFLARNC registers with `ready_o = !a_full_q || !b_full_q`, `valid_o = a_full_q | b_full_q`), `cc_fall_through_register` (`data_t`; `ready_o = ~fifo_full`, `valid_o = ~fifo_empty` — cuts only the backward ready path), and `cc_stream_register` (the plain stalled stage, `ready_o = ready_i | ~valid_o`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_spill_register.sv
