# Storage Design Patterns

Classification of data storage structures in RTL — SRAMs, register files, FIFOs, counters, and lookup tables.

## 1. 1RW Synchronous SRAM

**Recognition**: Black-box `bsg_mem_1rw_sync_mask_write_bit` or equivalent. Single address, single data-in, single data-out, write-enable, write-mask.
**Latency**: Read = 1 cycle (address latched this edge, data valid next edge). Write = 0 cycles (data latched same edge).
**Bitmasked write**: Only bytes/entries with mask=1 are written; others preserved. No read-modify-write needed.
**Port contention**: 1RW means ONE operation per cycle. Read OR write, not both.

**RTL signature**:
```systemverilog
// Issue read
dir_ram_v = 1; dir_ram_addr = set_id; dir_ram_w_v = 0;
// Next cycle: data_o valid

// Issue write
dir_ram_v = 1; dir_ram_addr = entry_addr; dir_ram_w_v = 1;
dir_ram_w_mask = ...; dir_ram_w_data = ...;
// Data latched this cycle
```

**Verification concerns**:
- Write-priority vs read-priority when v_i=1 and w_i=1 simultaneously (implementation-dependent)
- Write mask: off-by-one bit in mask width
- Address range: reading/writing beyond `els_p` bounds

**Design intent and trade-offs**: A memory macro trades ports and latency for density. A 1RW SRAM is the smallest RAM you can buy — one address port means the physical cell array is single-ported and the bit cells are at minimum area, so a cache tag/data array or directory of thousands of entries fits where a register file would not. The costs are the deal-breakers: only one access per cycle (read AND write to different addresses in one cycle requires 2RW or a read-port+write-port pair — roughly double the cell area), 1-cycle read latency (the address must be registered into the array; there is no combinational read), and a hard macro whose behavior (write-priority vs read-priority, collision semantics, mask granularity) is set by the compiler, not by your RTL. The engineering rule: use a RAM when the structure is *large and accessed one entry per cycle*; use a register file when the same cycle needs several independent ports; and when a single port must serve N banks, bank the RAM (striping) and accept the interleave logic. Common_cells has no memory macro of its own — it leaves RAM to the compiler and keeps `mem_q` register arrays in its modules, which synthesizers infer as SRAM when the access pattern is regular.

**Reference implementation**: the register-array form that synthesizers map onto 1RW SRAM is `mem_q` in `cc_fifo` (`data_t [FifoDepth-1:0] mem_n, mem_q`, single write port via `write_pointer_q`, read via `read_pointer_q` — a 1RW access pattern); banked-memory striping lives in `cc_mem_to_banks`/`cc_mem_to_banks_detailed` (`NumBanks`, `AddrWidth`, `DataWidth`, `MaxTrans`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 2. Register File with Read-Write Forwarding

**Recognition**: Simultaneous read and write to same address → write data bypassed to read port.
**RTL signature**:
```systemverilog
assign data_out = (r_addr == w_addr && w_en) ? w_data : reg_array[r_addr];
```

**Why not just write-then-read**: SRAM read has 1-cycle latency. Forwarding gives zero-cycle bypass, critical for back-to-back read-after-write.

**Design intent and trade-offs**: A register file is the "I need N reads and M writes in the same cycle" answer: each port is a separate decoder and write path into the same flop array, so two reads + one write cost roughly three times the decode and write-port area of one port but still one array. The read-after-write hazard is the structural price: because the flop array commits writes at the clock edge but reads want answers *in the same cycle* the write is issued, a same-address read must bypass — the comparator (r_addr==w_addr && w_en) is one more per-port comparator and a mux on the read data path, and it lengthens the read path by the comparator+mux. The alternative — writing first, reading next cycle — costs a full cycle of latency that protocols with back-to-back RAW dependencies cannot afford. The forwarding compare is exactly the kind of "works for every address pair, fails for none" logic that needs a directed test: read-before-write, read-after-write, and same-address read+write must all be binned, and the write-priority policy must match the comparator.

**Reference implementation**: none of the common_cells modules implement a register file with forwarding; the closest packaged form of "zero-latency bypass of the latest value" is the fall-through FIFO — `cc_fall_through_register` (a depth-1 `FallThrough=1'b1` FIFO that forwards `data_i` to `data_o` combinationally while empty) and `cc_fifo` with `FallThrough=1'b1` (same-cycle visibility of a pushed word): https://github.com/pulp-platform/common_cells/blob/master/src/cc_fall_through_register.sv

## 3. FIFO

**Recognition**: `wr_ptr`, `rd_ptr`, `full`, `empty`, `almost_full`, `almost_empty`.
**Sync FIFO**: One clock domain. Simple pointer comparison.
**Async FIFO**: Two clock domains. Gray-coded pointers crossing domains via synchronizers.

**Key verification**:
- `full=1` → `wr_en` must be ignored (overflow detection)
- `empty=1` → `rd_en` must be ignored (underflow detection)
- Almost-full/empty thresholds: +1 or +2 from full/empty?

**Design intent and trade-offs**: The FIFO exists because a producer and a consumer with *decoupled, bursty* rates must not stall each other — a register array plus valid bits would force the producer to track which slots are free and the consumer to scan for valid data (O(N) logic), whereas a FIFO's pointers encode occupancy in ⌈log₂N⌉ bits: full/empty are pointer compares, occupancy is one subtract. Two pointer schemes compete. **Pointer-per-slot (status counter)**: one counter counts push−pop, so full/empty/usage are exact and depth need not be a power of two — but the counter adds an increment/decrement dependency and `cc_fifo` takes this route precisely to support arbitrary depths (its pointer wrap compares are dead code when depth is a power of two). **Extended-pointer (MSB flag)**: pointers carry one extra bit; full = equal lower bits + different MSB, empty = fully equal — the `cc_ring_buffer` route, which requires power-of-two depth (asserted at elaboration) but needs no counter. The FIFO-vs-register-array decision is therefore: FIFO when order matters and you only ever touch the ends (1 read + 1 write port); ring buffer with random *re*-reads when a consumer must revisit entries; register array with full addressing when the consumer needs arbitrary access. Fall-through mode (`FallThrough=1'b1`) trades zero-cycle visibility of the head for a mux on the data path. The classic bugs live in the flags: full/empty computed from pointer equality alone (no extra MSB) conflates full and empty, and off-by-one thresholds on almost-full.

**Reference implementation**: common_cells `cc_fifo` (`Depth`, `FallThrough`, `DataWidth`/`data_t`, status-counter occupancy `usage_o`, asserts `full_write`/`empty_read`; a `Depth==0` pass-through branch exists (`gen_pass_through`) but is *rejected* at elaboration by `ASSERT_INIT(depth_0, Depth > 0)` — the designer chose to refuse the degenerate configuration, so Depth is arbitrary only over `Depth >= 1`); `cc_ring_buffer` (`Depth` must be a power of two — `ASSERT_INIT(CheckDepthPow2, cc_pkg::is_power_of_2(Depth))` — extended `AddrWidth+1` pointers to distinguish full from empty, restricted random-access read port); the async variant is `cc_cdc_fifo_gray` (see cdc-patterns.md §3): https://github.com/pulp-platform/common_cells/blob/master/src/cc_fifo.sv

## 4. Counter (Clear, Up, Down)

**Recognition**: `cnt_r` register with `cnt_inc`, `cnt_clr`, sometimes `cnt_dec`.
**Simultaneous clear+up**: Clear usually wins (counter → init_val, not init_val+1).
**Termination**: `cnt == max_val` → stop incrementing. Saturation vs wrap depends on implementation.

**RTL signature**:
```systemverilog
bsg_counter_clear_up #(.max_val_p(N), .init_val_p(0)) counter
  (.clk_i, .reset_i, .clear_i(cnt_clr), .up_i(cnt_inc), .count_o(cnt));
```

**Design intent and trade-offs**: A counter is a pointer that never points anywhere — it encodes *how far* (a bounded progression) instead of *where* (an index into a buffer), trading a compare per use for the ability to resume after interruptions. That distinction drives the three decisions. **Counter vs pointer**: when the value is only ever compared to a bound and re-armed, a counter is smaller than a full pointer plus wrap logic — but if the same value indexes a memory, it is a pointer and must wrap exactly at the depth, so the wrap width must match the memory depth (the counter-wraparound defect class). **Clear vs increment priority**: on simultaneous `clr_i`+`en_i`, clear must win (reset-to-init beats count-on), because the clear is a *protocol* event (transaction aborted) while increment is a *data* event — the priority order is part of the module's contract and must be verified with a directed same-cycle test. **Saturation vs wrap**: saturation (stop at max, report overflow) keeps downstream compare logic simple and is the *sticky* behavior for timeout/watermark counters, but loses count events beyond the bound; wrap keeps counting mod 2^W but forces every consumer to re-derive the bound. `StickyOverflow` in common_cells names exactly this choice.

**Reference implementation**: common_cells `cc_counter` (`Width`, `StickyOverflow`; `clr_i`/`en_i`/`load_i`/`down_i`/`d_i`, `overflow_o`) — a thin wrapper over `cc_delta_counter` (`delta_i`, single-bit direction select `down_i` — up is the default direction, no `up_i` port; transient overflow is the `[Width]` MSB): https://github.com/pulp-platform/common_cells/blob/master/src/cc_counter.sv

## 5. Generate-ROM (Lookup Table)

**Recognition**: Hard-coded wire array computed at elaboration time.
**RTL signature**:
```systemverilog
for (genvar i = 0; i < N; i++)
  assign table[i] = lg_rows_lp'(i * CONST);
```

**Why not a parameter array**: `localparam` array uses registers in some tools. Generate-based ROM appears as wires in netlist (zero area, zero latency).

**Design intent and trade-offs**: A lookup table is the "this function is too expensive to compute" escape hatch — log, sine, parity positions, bank offsets. The generate-ROM is the *elaboration-time* variant: because every entry is a constant, synthesis folds the "table" into the consuming logic as literal wires — zero storage, zero latency, and each entry's logic exists only where it is used. The trade-off is the trap of the pattern: a generate-ROM is only legal if every entry is a *constant function of the genvar and parameters*; the moment entries depend on runtime inputs it silently becomes a multiplexed ROM or a full register array depending on how the tool treats it — same RTL, different hardware. And the address decoder for the table is then whatever the consumer builds around it. The elaboration-time computation itself should live in a named function (a `cc_pkg`-style constant function) so the ROM's math is testable independent of the netlist. Area-wise the generate-ROM beats a RAM for small N (no array, no decode register) and loses for large N (every entry instantiates its literal instead of sharing storage).

**Reference implementation**: the closest common_cells form is the constant-function computing at elaboration in `cc_pkg` (`ecc_get_parity_width`, `ecc_get_cw_width`, `idx_width`, `cnt_width`, `is_power_of_2` — all `automatic` functions evaluated as constants) feeding derived widths; the generate-assigned lookup structure appears in `cc_lzc`'s `index_lut` (`for (genvar j...) assign index_lut[j] = (NumLevels)'(unsigned'(j));` — a wire array of constants, exactly a generate-ROM): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 6. Pipeline Accumulation Registers

**Recognition**: Array of registers that accumulate results row-by-row during multi-cycle operations.
**RTL signature**:
```systemverilog
sharers_hits_n[(cnt<<1)+j] = row_result[j];  // offset by counter
```

**Key insight**: The `<<1` (multiply by 2) is hard-coded for `tag_sets_per_row=2`. If this parameter changes, the accumulation logic breaks (guarded by `$error` check in bp_cce_dir_segment).

**Design intent and trade-offs**: An accumulation register array is a *transpose*: the producer delivers results row-by-row (one row per cycle), but the consumer needs them column-by-column, so the registers buffer the full matrix until every row has arrived. The design intent is throughput — the producer never stalls; it streams rows and the array absorbs them — at the cost of N×M registers and the addressing logic that maps (row, column) → register index. The hard-coded `<<1` is the pattern's characteristic defect shape: the index arithmetic encodes an assumption about the matrix shape (`tag_sets_per_row=2`) in a constant, so retargeting the parameter to 3 silently corrupts every accumulation. Two mitigations, both visible in the wild: compute the stride from the parameter (`cnt * tag_sets_per_row_lp` so synthesis folds it) and guard the assumption with an elaboration-time `$error` (the bp_cce_dir_segment guard). Verification must include the *shape boundary*: N=1 and N=2 rows, where the stride arithmetic and the last-row completion both change.

**Reference implementation**: the accumulator core (up/down accumulation with clear and load, exactly the row-summing register) is common_cells `cc_delta_counter` (`Width`, `StickyOverflow`, `delta_i` step, `clr_i`/`load_i`); the hazard it guards is the same class `cc_fifo`'s `ASSERT_INIT(depth_0, Depth > 0)` guards — a parameterized assumption made explicit: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv
