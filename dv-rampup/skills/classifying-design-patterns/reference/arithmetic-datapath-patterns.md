# Arithmetic and Datapath Patterns

Structures for adders, multipliers, dividers, fixed- and floating-point datapaths.

**Read this file when** the module name or its signals match `mul|mult|div|sqrt|fma|mac|alu|fp_|float|fixed|quant|round|sat|norm|lzc|clz|cordic`, when a port carries a fractional or exponent field, or when Phase 1 reports a width relation that looks arithmetic (see Width Laws below).

**Width laws are the strongest signal in this domain.** A structure's output width is dictated by what it computes, so a width relation identifies the structure even when every signal is named `a`, `b`, `t0`. Check these first:

| Observed width relation | Implies |
|---|---|
| `out_w == in_w + 1` | Adder with carry-out, or a single CSA stage |
| `out_w == a_w + b_w` | Multiplier (always, regardless of internal architecture) |
| `out_w == in_w + $clog2(n_operands)` | Accumulator / adder tree over `n` operands |
| `out_w == $clog2(in_w + 1)` | Population count, or leading-zero counter (the `+1` exists to represent the all-zero case) |
| Two outputs of equal width, one conceptually shifted by 1 | Carry-save adder — see §2 |
| Internal exponent field one bit wider than the IEEE format | Berkeley hardfloat "recoded" format — see §8 |

**This taxonomy is not exhaustive.** Arithmetic structures are heavily parameterized and vendor-specific. Anything you cannot place here goes to the unclassified section with its width relations recorded — a structure identified only by its width law is still a useful finding.

---

## 1. Adder Architectures

**Recognition**: All compute `a+b`; the architecture shows in how carries are formed.
- **Ripple-carry**: `generate for` chain of full adders threading a carry array `c[0]..c[N]`, or a bare `assign {cout,sum} = a+b+cin;`
- **Carry-lookahead**: explicit `g[i]=a[i]&b[i]`, `p[i]=a[i]^b[i]`, group terms `G = g_hi | (p_hi & G_lo)`
- **Carry-select**: two duplicated adder blocks per segment computing `sum_cin0`/`sum_cin1`, muxed by the real incoming carry
- **Carry-skip**: per-block AND-reduction `&p[i*B +: B]` driving a bypass mux
- **Parallel-prefix** (Kogge-Stone, Brent-Kung, Han-Carlson, Sklansky): `log2(N)` generate stages of the prefix operator `(G,P) ∘ (G',P') = (G | P·G', P·P')`; signals like `g_stage[k][i]`, module names containing `ks_`, `bk_`, `pg_`, `prefix`. Kogge-Stone combines bit `i` with bit `i-2^k` for *every* `i` each stage (max fan-out, min depth); Brent-Kung uses a forward reduction then a sparser inverse tree (less wiring, more depth).

**Design intent**: A pure delay-vs-area-vs-wiring choice. Ripple-carry appears only off the critical path or at small widths. Kogge-Stone buys minimum logic depth with heavy wiring and is chosen for high-performance ALU/FPU paths; Brent-Kung gives up depth to relieve routing congestion. Carry-select buys speed with roughly double the block area and no prefix wiring; carry-skip is the cheapest incremental gain over ripple.

**Verification**: Bugs cluster at *block boundaries*, not at random values. For blocked architectures (CLA, select, skip) drive a carry that propagates exactly across a block seam (bit 3→4, 7→8 for 4-bit blocks). All-propagate patterns (`a = ~b`) exercise the longest carry chain and the skip path. A single mis-wired prefix node fails only a narrow set of carry patterns, so random vectors are a weak check — compare bit-exact against a reference adder over exhaustive small widths.

**Reference implementation**: no standalone adder module in common_cells; the carry-propagate add appears as the counter update `counter_d = counter_q + delta_i` inside `cc_delta_counter` (`Width`, `delta_i`, `down_i`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 2. Carry-Save Adder and Compression Trees

**Recognition**: **Two same-width outputs instead of one** — `sum[i] = a[i]^b[i]^c[i]` and `carry[i] = maj(a[i],b[i],c[i])`, with the carry vector shifted left one position before being consumed. This dual-output shape is the signature; nothing else in a datapath produces it. A 4:2 compressor takes 4 same-column inputs plus a neighbor carry-in. Somewhere downstream there must be a final **carry-propagate adder** ("vector merging adder") that collapses the last sum/carry pair into a single binary result.
- **Wallace**: greedy — as many compressors per stage as possible, operand count falls ~2/3 per stage, irregular wiring
- **Dadda**: minimum compressors needed to stay within the height sequence `⌊1.5·d⌋` (2,3,4,6,9,13,19...) — same delay, fewer cells

**Design intent**: Turns N-operand summation from O(N) sequential carry-propagate adds into O(log N) depth, by refusing to propagate carries until the very end. Used wherever more than two operands are on the critical path: multiplier partial products, MAC trees, popcount.

**Verification**: The carry vector must be re-aligned by *exactly* one bit at the final CPA — an off-by-one there is the classic Wallace/Dadda bug and survives narrow directed tests. Check tree-edge stages padded with constant zeros do not truncate a real bit. Verify the final CPA width is `operand_width + ⌈log2(num_operands)⌉`; undersized, it silently drops carry-out.

**Reference implementation**: no CSA in common_cells; the compression-tree shape is synthesized from flat for-loops — `cc_popcount` (`InputWidth`, per its own source comment "the heuristics of modern logic synthesizers work much better with a flat high level description using a for loop") and the XOR-reduction trees of `cc_ecc_encode` (`DataWidth`, per-parity-bit XOR) are the packaged reduction shapes: https://github.com/pulp-platform/common_cells/blob/master/src/cc_popcount.sv

## 3. Booth-Encoded Multiplier

**Recognition**: Multiplier bits scanned in **overlapping 3-bit windows** `{b[2i+1], b[2i], b[2i-1]}` (radix-4), selecting from `{0, ±1×, ±2×}` of the multiplicand. Partial-product row count is `⌈(N+1)/2⌉`, about half a naive AND-array's `N` rows. Look for an extra **correction row** of mostly constant bits plus per-row `neg`/`sign` bits — this fixes two's-complement sign extension of negative partial products and is a strong tell.

**Design intent**: Halving the partial-product rows shrinks the compression tree's depth and area directly. At any non-trivial width this is preferred over an AND-array multiplier.

**Verification**: Cover every signedness combination the core supports. The most-negative operand `-2^(N-1)` stresses the correction row. Odd operand widths need a padding bit for the final Booth group — an off-by-one visible only at odd widths.

**Reference implementation**: no multiplier module in common_cells (multiplication is synthesized from the `*` operator); the correction-row add the partial-product tree feeds is the same `counter_d = counter_q + delta_i` add core as `cc_delta_counter`: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 4. Dividers and Square Root

**Recognition**:
- **Restoring / non-restoring**: iterative shift-subtract, one quotient bit per cycle, remainder register ~`2N` wide. Non-restoring branches on the *sign of the partial remainder* and needs a **final correction step** (add the divisor back once if the last remainder is negative).
- **SRT (radix-4/8/16)**: redundant quotient digit set (`{-2..2}`), a small table or PLA (`qds`, `q_sel`) indexed by a few MSBs of remainder and divisor, remainder kept in **carry-save form** (`rem_sum`/`rem_carry`, never merged per cycle), and a second quotient register (`QM`, quotient-minus) for on-the-fly conversion.
- **Newton-Raphson**: a seed ROM indexed by leading mantissa bits, then `x <= x*(2 - d*x)` — **full multiplier instances inside a 2-4 state FSM**. The multiplier in the loop is what distinguishes it from digit recurrence.
- **Non-restoring square root**: mirrors the divider but subtracts `{partial_root, 2'b01}`; root width `⌈N/2⌉` for an N-bit radicand.

**Design intent**: Digit recurrence is minimum hardware and O(N) latency, for infrequent divides. SRT raises the radix and avoids a full carry-propagate add each cycle, buying multiple quotient bits per cycle where divide throughput matters. Newton-Raphson converges quadratically and reuses a multiplier that a high-performance FPU already has — but is approximate by construction and needs a rounding fixup.

**Verification**: Divide-by-zero must produce the architecturally defined result, never X. The non-restoring final correction is a classic omission, failing only for particular sign combinations. For SRT, the **QDS table decision boundaries** are the highest bug-density region — exercise every entry and boundary explicitly; random remainders will not find them. For Newton-Raphson, check every seed-table entry individually: one wrong entry yields a silent 1-ULP error only for inputs mapping to it (this is the Pentium FDIV class of bug). Square root: negative operands must flag invalid; perfect squares terminate with zero remainder.

**Reference implementation**: no divider module in common_cells — the only division in the library is elaboration-time `cc_pkg::ceil_div` (with `$fatal(1, "Division by zero!")`); digit-recurrence dividers are user RTL: https://github.com/pulp-platform/common_cells/blob/master/src/cc_pkg.sv

## 5. Fixed-Point Format, Saturation, Overflow

**Recognition**: Parameters `Q_INT`/`Q_FRAC`, `INT_W`/`FRAC_W`, `localparam SCALE = 1 << FRAC_W`. Saturation compares against `{1'b0,{W-1{1'b1}}}` / `{1'b1,{W-1{1'b0}}}` and muxes a clamp value, with signals named `sat`, `clip`, `ovf_pos`, `ovf_neg`. Signed overflow detection is `~(a[MSB]^b[MSB]) & (sum[MSB]^a[MSB])` — **not** the unsigned carry-out.

**Design intent**: Fixed point avoids FPU area and power when dynamic range is bounded at design time. Saturation is chosen over wraparound wherever a clipped value is a far smaller error than a flipped sign — audio, control loops, image pipelines.

**Verification**: Scale-factor agreement across every module boundary; a mismatched `FRAC_W` between two connected blocks is a common integration escape. Test exactly at MAX/MIN, and the "most-negative has no positive counterpart" corner (`abs(MIN)` itself overflows). Confirm the overflow condition is the sign-based check and not a carry-out on a datapath that is actually signed.

**Reference implementation**: no fixed-point/saturation module in common_cells; the overflow-flag shape (transient MSB vs `StickyOverflow` sticky flag) is `cc_delta_counter`'s `logic [Width:0]` accumulator with `overflow_o`: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 6. Rounding

**Recognition**: Truncation is a bare bit-slice with no adder. Round-half-up adds `1 << (SHIFT-1)` immediately before a right shift. **Round-to-nearest-even** has explicit `guard`/`round`/`sticky` signals (often `grs`) and the decision `round_up = G & (R | S | L)` — the `L` term (LSB of the truncated result) is what makes it ties-to-even rather than ties-away. IEEE-754 / RISC-V mode encodings: `RNE=000, RTZ=001, RDN=010, RUP=011, RMM=100, ROD=101`.

**Design intent**: Truncation is cheapest but statistically biased, and the bias accumulates through long filter or accumulation chains. RNE is unbiased and is the IEEE-754 default wherever repeated rounding occurs.

**Verification**: Random stimulus essentially never produces an exact tie (`G=1, R=0, S=0`) — the tie case **must be directed**, and must be tested for both odd and even truncated-LSB to confirm the direction. Verify the sticky bit ORs *every* bit shifted out; undercounting the sticky range after a large alignment shift is a common bug.

**Reference implementation**: no rounding module in common_cells — the guard/round/sticky logic is user RTL (the shift-out range it ORs is a plain bit-slice); the nearest packaged mask-compute is `cc_heaviside` (`mask_o = (1 << (x_i + 1)) - 1`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_heaviside.sv

## 7. Floating-Point Structure

**Recognition**:
- **Align/normalize**: exponent-difference subtractor → barrel shifter right-shifting the smaller significand → guard/round/sticky from the shifted-out range; post-add a leading-zero counter drives renormalization and exponent adjust.
- **Special values**: `zero = (exp==0)&&(frac==0)`, `subnormal = (exp==0)&&(frac!=0)`, `inf = (exp==all1)&&(frac==0)`, `NaN = (exp==all1)&&(frac!=0)`, quiet-vs-signaling in the fraction MSB.
- **Exception flags**: a 5-bit vector in the order **{invalid, div-by-zero, overflow, underflow, inexact}** (`NV, DZ, OF, UF, NX`).
- **hardfloat recoded format**: internal exponent is `expWidth+1` bits — FP32 becomes 33 bits internally. Module names follow `addRecFN`, `mulRecFN`, `fNToRecFN`/`recFNToFN` at the boundaries.
- **FMA**: three operands, one rounding stage for both operations, and a notably wider internal aligner.

**Design intent**: The align/normalize/exception structure is mandated by IEEE-754. Recoding trades a one-bit-wider exponent for deleting an entire class of subnormal special-case logic that a standard implementation handles with a gated LZC+shift path. FMA exists precisely to avoid the double-rounding error of separate multiply-then-add.

**Verification**: Full special-value cross-product per operation (`{±0, ±inf, qNaN, sNaN, min/max denormal, min/max normal}` against itself). Consuming an sNaN must raise invalid. Normal-op-normal can legally produce a denormal (gradual underflow) and must not be flushed incorrectly. With recoding, every `recFNToFN`/`fNToRecFN` boundary needs a round-trip check. Exception flags OR-accumulated across a pipeline need sticky-behavior checks when multiple ops are in flight. For FMA, specifically test cases where separate rounding would differ from fused — that difference is the entire point.

**Reference implementation**: no FPU in common_cells — the recoded format and `addRecFN`/`mulRecFN` module naming come from Berkeley hardfloat (external); the LZC that drives renormalization is `cc_lzc` (`Width`, `Mode` = `LZC_LEADING_ZERO_CNT`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 8. CORDIC

**Recognition**: Three registers `x`, `y`, `z` updated only by shifts and add/subtract — `x ±= y>>>i`, `y ±= x>>>i`, `z ∓= atan_table[i]` — with direction from the sign of `z` (rotation mode) or `y` (vectoring mode). An angle ROM holding `atan(2^-i)`. **The absence of any multiplier instance in the iteration loop is the key tell** distinguishing CORDIC from table or polynomial trig.

**Design intent**: Chosen specifically to compute trig and vector rotation *without* a multiplier, for area- and power-constrained designs — FPGA DSP, DDS, motor control. The costs are O(N) serial latency unless unrolled, and a fixed gain `K≈0.607` needing pre- or post-scaling.

**Verification**: Quadrant/pre-rotation correction for inputs outside the native convergence range (near ±90°). Confirm the gain scaling is actually applied — a systematic gain bug hides if the reference model shares the same omission. Test near-zero and near-boundary angles where precision is tightest.

**Reference implementation**: no CORDIC module in common_cells; the iterative add/sub core its iteration loop is built from is `cc_delta_counter` (`Width`, `delta_i`, `down_i`, `clr_i`/`load_i`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 9. Leading-Zero Counter, Popcount, Comparator Tree

**Recognition**:
- **LZC/CLZ**: recursive halving — `if (upper==0) count = N/2 + LZC(lower) else LZC(upper)` — often a self-instantiating parameterized module named `clz`, `lzc`, `lzd`; or a descending `casez` chain. Output width `⌈log2(N+1)⌉`.
- **Popcount**: recursive pairwise adder tree, output width `$clog2(N+1)`.
- **Comparator/argmax tree**: `generate for` halving the array per stage, `log2(N)` deep; argmax threads a `(value,index)` pair through each node.

**Design intent**: All three replace an O(N) serial chain with an O(log N) tree. LZC sits on the FPU normalization critical path; popcount serves ECC syndrome decode and sparsity counting; argmax trees serve max-pooling and priority selection where per-cycle throughput matters.

**Verification**: For LZC the **all-zero input** is the classic escape — there is no leading one at all, and an under-specified LZC returns `N-1` or a max count instead of a distinguishable sentinel, after which the normalization shifter turns a legitimate zero into garbage. Test single-bit-set at both MSB and LSB. For popcount, verify the output can represent `N` itself — an 8-bit popcount needs 4 output bits to hold the value 8. For comparator trees, tie-breaking on duplicate values must match spec (first/last/arbitrary is a frequent spec ambiguity turned bug), and floating-point comparisons need a consistent NaN policy at every node or NaN wins or loses depending on tree shape.

**Reference implementation**: common_cells `cc_lzc` (`Width`, `Mode` = `LZC_LEADING_ZERO_CNT`/`LZC_TRAILING_ZERO_CNT`, `empty_o` sentinel for the all-zero input, recursive-halving `sel_nodes`/`index_nodes`) and `cc_popcount` (`InputWidth`, `PopcountWidth = $clog2(InputWidth+1)`, for-loop accumulate); the index-encode step of an argmax tree is `cc_onehot_to_bin` (`OnehotWidth`, OR-reduce with lowest-set-bit priority): https://github.com/pulp-platform/common_cells/blob/master/src/cc_lzc.sv

## 10. MAC Arrays, Systolic Arrays, Quantization

**Recognition**:
- **MAC**: `acc <= acc + a*b`. Accumulator width should be `a_w + b_w + ⌈log2(max_accumulations)⌉`.
- **Systolic array**: 2D `generate` instantiating a PE across rows and columns, with `a_in/a_out`, `psum_in/psum_out` threaded between neighbors. Which operand stays put names the dataflow (weight-, output-, row-stationary).
- **Requantization**: `(int32_acc * requant_mult) >>> requant_shift`, a fixed-point multiply-then-shift. A zero-point adder (`+ zp`) is present **only** on asymmetric-quantized paths; symmetric quantization omits it entirely. Followed by the saturation pattern of §5 clamping to INT8/INT16.

**Design intent**: Systolic arrays are chosen when data reuse across a 2D MAC grid is high (matmul, convolution), trading load/drain scheduling complexity for near-full PE utilization and reduced memory bandwidth. Quantization replaces floating point with INT8/INT4 for area, power, and throughput; symmetric quantization is cheaper (no zero-point adder), which is why frameworks typically use symmetric for weights and asymmetric for activations.

**Verification**: Accumulator guard bits must be checked against the *maximum* accumulation length, not the typical one — undersized accumulators fail only on the longest sequences. Verify pipe fill and drain at the first and last row/column, and at weight-reload boundaries, where the state differs from steady state. For requantization, check the rounding direction of the shift: a plain arithmetic right shift truncates toward −∞ unless a rounding bias is added first, and this is a very common accuracy escape. Test the INT8 saturation boundary and confirm whether the zero point is applied before or after clamping — the order changes the result at the boundary.

**Reference implementation**: no MAC/systolic module in common_cells; the accumulator core (up/down with clear and load, the `acc <= acc + a*b` register) is `cc_delta_counter` (`Width`, `StickyOverflow`, `delta_i`, `clr_i`/`load_i`): https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv

## 11. Sign Extension (cross-cutting)

**Recognition**: `{{(OUT_W-IN_W){data[IN_W-1]}}, data}` for sign extension versus `{{(OUT_W-IN_W){1'b0}}, data}` for zero extension. Appears at every width-mismatch boundary — operand widening, Booth partial-product rows, accumulator widening.

**Design intent**: Required whenever a signed value moves to a wider bus; the choice must match the operand's declared signedness at that exact point in the pipeline.

**Verification**: Test the most-negative value of the narrower width (`8'h80` widened to 16 bits must be `16'hFF80`, not `16'h0080`). A Verilog-specific escape: losing the `signed` attribute across a `wire` reassignment or concatenation silently reverts part of an expression to unsigned. It produces wrong results *only* for negative operands, so unsigned-biased test suites miss it entirely.

**Reference implementation**: no module — sign extension is an inline concatenation idiom at width-mismatch boundaries; the internal widening it feeds is visible in `cc_delta_counter`'s `logic [Width:0]` accumulator extending a `Width`-wide value: https://github.com/pulp-platform/common_cells/blob/master/src/cc_delta_counter.sv
