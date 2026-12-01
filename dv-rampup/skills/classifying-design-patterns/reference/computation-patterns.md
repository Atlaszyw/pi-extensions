# Computation Patterns in RTL

Common computational structures — parallel comparison, encoding, decoding, state decoding, and flag generation.

## 1. CAM-by-RAM (Parallel Tag Comparison)

**Recognition**: Nested generate loop comparing a single tag value against multiple stored tags.
**RTL**:
```systemverilog
for (genvar i = 0; i < tag_sets; i++)
  for (genvar j = 0; j < assoc; j++)
    assign row_hits[i][j] = row_v_i[i] & (row[i][j].tag == tag_i) & |(row[i][j].state);
```

**Complexity**: `tag_sets × assoc` parallel comparators per cycle.
**Key detail**: `|(state)` is reduction-OR — hit requires state to be non-INVALID (e_COH_I assumed all-zeros).

**Design intent and trade-offs**: A true content-addressable memory is one of the most expensive structures in silicon — every entry carries a comparator, a valid bit, and priority-encoder logic, and the cell area is several times a RAM bit. CAM-by-RAM is the cheap approximation: keep the tags in an ordinary RAM/register array and synthesize the *comparison* as parallel combinational logic on the side. The trade-off is pure area-vs-latency: `tag_sets × assoc` comparators run in one cycle (match latency = one comparator delay, the same as a real CAM) but the comparator array does not scale — 64 sets × 8 ways = 512 wide compares per cycle, and every tag width bit multiplies the compare. Alternatives: a hash index (adds a hash function and collision handling but O(1) area), or a direct-mapped index (no compare at all, but misses on conflict). The `|(state)` term is the subtle part of the pattern: the hit condition is *valid-and-matching*, and the valid encoding choice (INVALID == all-zeros) makes the check a reduction-OR instead of a per-entry compare — a deliberate encoding trade that silently breaks if the coherence encoding is ever renumbered so INVALID is not zero.

**Reference implementation**: no true CAM in common_cells; the parallel-match-reduction structure appears in its canonical form in `cc_lzc` — `sel_nodes` (an OR-reduction tree over all `Width` inputs) and `index_nodes` (the winning index per level) are exactly a match-reduction tree over a vector: https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 2. One-Hot to Binary Encoder

**Recognition**: `bsg_encode_one_hot` or equivalent. Converts sparse one-hot to compact binary + valid.
**Input**: N-bit one-hot vector. **Output**: `addr_o` (lg(N) bits) + `v_o`.
**Why it exists**: Width reduction — `assoc_p` bits → `lg_assoc_p + 1` bits. Critical for vector scaling.
**Multi-hot behavior**: `lo_to_hi_p=1` → lowest set bit wins. `lo_to_hi_p=0` → highest set bit.

**Design intent and trade-offs**: The encoder is the width-compression half of the one-hot idiom: one-hot vectors are *terrible* to store (N bits for N things) but *perfect* to OR and AND — so hardware produces them in bulk (match results, sharer masks) and compresses them to indices only at the boundary where a binary ID is needed. The encoding trade: a one-hot vector has no ordering cost (any bit set independently), while binary IDs carry priority — so the encoder's multi-hot policy (lowest wins vs highest wins) is a *semantic* decision, not a logic detail: "lowest index wins" implements one arbitration policy, "highest wins" another, and both must match what the consumers assume. The cost is the encoder tree itself — O(N log N) gate depth from the OR-reduction fan-in, which on wide vectors becomes a critical path. Zero-hot (all bits clear) is the separate case: the encoder must flag it with a valid/empty output rather than encoding "no match" as index 0, which would alias the real winner.

**Reference implementation**: common_cells `cc_onehot_to_bin` (`OnehotWidth`, derived `BinWidth = OnehotWidth == 1 ? 1 : $clog2(OnehotWidth)`; per-bit `|(tmp_mask & onehot_i)` OR-reduce — each output bit j is the OR of the set indices' bit j, so a multi-hot input yields the *bitwise OR of the set indices* (`{1,2}` → `3`), which is neither lowest- nor highest-set-bit-wins; the §2 lowest/highest policy holds only under the one-hot contract, which `ASSERT_FINAL(more_than_2_bits, $onehot0(onehot_i))` enforces): https://github.com/pulp-platform/common_cells/blob/master/src/cc_onehot_to_bin.sv

## 3. Binary to One-Hot Decoder

**Recognition**: `bsg_decode` or shift-based pattern. Converts binary ID to enable vector.
**RTL**: Binary ID → `{N{1'b1}} << id` → one-hot enable.
**Purpose**: Per-LCE gating, per-bank selection, per-way enable.

**Design intent and trade-offs**: The decoder is the expansion half: binary IDs are cheap to store and compare, but every *fan-out* operation — selecting one of N banks, enabling one of N ways, gating one of N subunits — is a one-hot mux in hardware. The decoder converts the compact ID into the one-hot enable in a single level of decode logic (N AND gates, each combining the ID bits that select its index). The trade-off is the opposite of the encoder's: a decoder is cheap (O(N) gates, one level) but its *output* is the wide vector, so a decoded one-hot enable bus costs N wires and N clock-gate/AND cells wherever it fans out — which is why the pattern appears at the boundary of a binary-structured control path. The shift-based form (`'1 << id`) relies on the tool folding the barrel shifter into a decoder; the case-based form is explicit. The verification detail: an out-of-range binary ID (beyond N) produces an all-zero enable in the shift form — the "no target selected" condition that the priority-mux/broadcast rules elsewhere treat as a bug.

**Reference implementation**: common_cells `cc_clk_mux_glitch_free` — `s_sel_onehot = '0; s_sel_onehot[async_sel_i] = 1'b1;` (binary `async_sel_i` → one-hot `s_sel_onehot` select, then used to gate each clock's enable path): https://github.com/pulp-platform/common_cells/blob/master/src/cc_clk_mux_glitch_free.sv

## 4. Coherence State Decoder (MOESIF)

**Recognition**: Combinational logic mapping `bp_coh_states_e` enum to control flags.
**States**: Invalid, Shared, Exclusive, Forward, Modified, Owned.
**Flags**: `cached_shared`, `cached_exclusive`, `cached_modified`, `cached_owned`, `cached_forward`.
**RTL**: Pure combinational case/if on state enum value.

**Design intent and trade-offs**: State decoders exist because the protocol's *semantics* (does this state permit a write? does a hit in this state require forwarding?) must be computed from the compact state encoding, and the flags are the protocol's derived truths. The engineering trade here is the encoding choice feeding the decoder: a flat binary enum makes each flag a case comparison (slow, explicit), while a *bit-per-property* encoding (one bit = shared-capable, one bit = modified, etc.) makes each flag a wire — the decoder vanishes and the protocol semantics are directly encoded in the state value. The flat-enum-with-decode version is more readable and extensible (new states need no renumbering); the bit-encoded version is faster and makes an illegal-state check trivial (any state with incompatible bit combos is structurally illegal). The pattern's bug surface: flag assignments that contradict the protocol (e.g. a state tagged both owned and invalid), and decode outputs for *illegal* state values — which is why the decoder's default must produce all-zeros (or fire an assertion) rather than a random flag set.

**Reference implementation**: common_cells has no coherence logic; the structural template is the per-state → per-output combinational assignment block in `cc_cdc_reset_ctrlr` — each `case (initiator_state_q)` branch assigns the phase/isolate/clear flags combinationally, the same state→flag decode shape: https://github.com/pulp-platform/common_cells/blob/master/src/cc_cdc_reset_ctrlr.sv

## 5. Upgrade Flag Detection

**Recognition**: Comparison of incoming state vs existing state → `upgrade_flag`.
**Logic**: Incoming state is "stronger" than existing → upgrade needed (invalidate → shared → exclusive → modified).

**Design intent and trade-offs**: Upgrade detection is a *lattice comparison*: coherence states form a partial order by permission strength, and an upgrade request is "the requester already holds a weaker permission and wants a stronger one without a full refetch". The comparison is a strength-ordered encode → compare, or a table lookup, whichever the protocol's state count justifies. The trade-off against the alternative — treat every upgrade as a miss and refetch — is latency and coherence traffic: an upgrade skips the data fetch (the requester still has the line) at the cost of the comparison logic and the subtle rule that the *transition* must be legal (S→M is legal; M→S downgrade is a different path). The pattern's defect surface: a strength ordering that disagrees with the protocol (states compared by enum value instead of a strength table — wrong for MOESIF where M > O > E/S is not numeric order), and upgrades issued when the line is invalid (upgrade vs miss decision misclassified).

**Reference implementation**: the comparison-flag shape (input vs bound → derived flag) is common_cells `cc_heaviside` — `mask_o = (1 << (x_i + 1)) - 1`, a combinational "where does the input land relative to a boundary" mask generator; the strength-lattice itself is protocol-specific, with no common_cells equivalent: https://github.com/pulp-platform/common_cells/blob/master/src/cc_heaviside.sv

## 6. Replacement Flag Detection

**Recognition**: Check if any way in a tag set is INVALID → `replacement_flag`.
**Logic**: `~|row_hits[i]` for some tag set → empty slot available → no eviction needed.

**Design intent and trade-offs**: Replacement detection answers "is there an empty way, or must I evict?" — and the entire cost is one reduction-OR: `|row_hits[i]` collapses the way-valid vector to "any hit", and the INVALID==0 encoding makes "any invalid" the complement of "all valid". The encoding choice is the whole story here: if the invalid state were not all-zeros, the check would need a per-way equality compare against the invalid encoding instead of a reduction, roughly doubling the logic. The trade-off against counting: a reduction answers "any/none" in one gate level; an occupancy count (`$countones`) answers "how many" and enables smarter policies (evict from the least-occupied set) at the cost of a popcount tree per set. The pattern's verification surface: the empty-set case (all ways valid → eviction needed → replacement flag must assert *exactly when the victim selection runs*), and the single-cycle relationship between the match decode and the replacement decision.

**Reference implementation**: the "any bit set" reduction with its complement is `cc_lzc`'s `empty_o` — `~sel_nodes[0]` over the whole input, i.e. `~|in_i` in tree form; the popcount alternative is `cc_popcount` (`InputWidth`, `PopcountWidth = $clog2(InputWidth+1)`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 7. Owner Detection

**Recognition**: Scan one-hot sharers vector for owner bit, encode back to binary LCE ID.
**RTL**: `bsg_encode_one_hot` on per-state sharer mask (e.g., `OWNED` mask).
**Priority**: Lowest-index LCE wins if multiple owners (protocol violation, but hardware is robust).

**Design intent and trade-offs**: Owner detection is the reverse-direction transform of §2: the protocol tracks ownership as a one-hot mask (OR-able across events — "who holds this line in a given state"), but the forwarding response needs a binary ID to address the owner. Encoding the one-hot owner bit back to an ID is the same encoder tree, and the priority policy on multiple owners is the pattern's core trade-off: the protocol *guarantees* at most one owner, so the encoder's lowest-wins policy is "robustness for a case that should never happen" — it turns a protocol violation into a defined-but-wrong answer instead of an X or a deadlock. The deliberate design choice is to spend nothing on the impossible case: no error detection on multi-owner, just the deterministic encoder policy. The verification consequence: a multi-owner sequence (which functional tests can generate by protocol error injection) produces silently-wrong forwarding, so coverage must confirm the single-owner invariant holds *before* the encoder, not after.

**Reference implementation**: common_cells `cc_onehot_to_bin` — the one-hot mask → binary ID step (`OnehotWidth`, `BinWidth = $clog2`, OR-reduce per bit with lowest-set-bit priority); `cc_lzc` (`Mode` = `LZC_TRAILING_ZERO_CNT`/`LZC_LEADING_ZERO_CNT`, `empty_o`) is the same operation with explicit priority direction: https://github.com/pulp-platform/common_cells/blob/master/src/cc_onehot_to_bin.sv

## 8. Address Reconstruction

**Recognition**: Tag from SRAM + set bits from original address + zero block offset → full physical address.
**RTL**: `addr_o = {sram_entry.tag, original_set_bits, {offset_width{1'b0}}};`
**Purpose**: Reconstruct a cache block's physical address from directory metadata for eviction or forward.

**Design intent and trade-offs**: Reconstruction is the *inverse* of address decoding: the decoder splits a full address into (tag, set, offset) on the way in, and the miss/eviction path must reassemble the full address to fetch or forward the line — no storage of the full address anywhere, just the algebra of the split. The trade-off is between storing the full address per entry (wasteful — the set and offset bits are recoverable) and reconstructing it (free, but the concatenation must exactly invert the split, bit for bit, across every parameter: tag width, set count, offset width, and their alignment). The pattern's defect surface is parameter alignment: a reconstruction whose field widths or shifts disagree with the decode side produces addresses that alias — and it only bites when the parameters that define the split change (e.g. set count) while the reconstruction constants do not. The zero-offset is itself a policy: reconstructing the block address (offset 0) versus the exact word address (offset from a stored sub-block field) is a semantic choice the forwarder must match.

**Reference implementation**: the inverse direction is common_cells `cc_addr_decode` (`addr_i` → `idx_o` + `dec_valid_o`/`dec_error_o` via the `addr_map_i` rule table, with optional `en_default_idx_i`/`default_idx_i` mapping); `cc_mem_to_banks` shows the split-side field arithmetic (address → bank/row fields) that reconstruction must invert: https://github.com/pulp-platform/common_cells/blob/master/src/cc_addr_decode.sv

## 9. Reduction Operators
**Recognition**: `|(vector)`, `&(vector)`, `^(vector)` — reduces vector to single bit.
**Common uses**: `|(state)` = "any non-INVALID state", `&(valid_vector)` = "all valid", `^(parity_group)` = parity bit.

**Design intent and trade-offs**: Reduction operators are the zero-commitment aggregation primitives: one RTL operator, synthesized as a balanced tree with O(N) gates and O(log N) depth (never a serial chain — every synthesizer builds a tree). Each has a distinct semantic price. OR-reduction (`|`) answers "any", the cheapest of the three and the one that benefits most from an all-zeros encoding of "none" (see §1, §6). AND-reduction (`&`) answers "all", and its companion is the *identity-element contract*: a disabled segment must contribute `1'b1` or it poisons the whole tree (see interface-patterns §7). XOR-reduction (`^`) answers parity, and it is the only one that is *error-sensitive* — a double bit error is invisible, so parity consumers must pair it with an expected-value compare. The trade-off between reduction and popcount/onehot-check is gate count: `|` is one OR tree, `$countones == 1` is a half-adder tree, and the *error-detecting* variants (parity, ECC) cost proportionally more — the chosen operator encodes the chosen invariant's strength.

**Reference implementation**: common_cells `cc_popcount` (a `for` loop accumulate — per its own source comment, "the heuristics of modern logic synthesizers work much better with a flat high level description using a for loop", i.e. the tool synthesizes the tree; `PopcountWidth = $clog2(InputWidth+1)`); `cc_onehot` (explicit half-adder + carry-OR tree for the "exactly one" check); parity/ECC form: `cc_ecc_encode` (`DataWidth`, SECDED Hamming with extended parity — the `parity_t` bit-per-parity-position XOR computations): https://github.com/pulp-platform/common_cells/blob/master/src/cc_popcount.sv
