# Archetype: Datapath / Compute Unit / ECC / Pipeline

The domain checklist applied in pass 5. Applies to ALUs, MACs, vector units, ECC encode/decode, and any pipeline doing numeric/bit operations.

**Stackable**: pipelined datapaths often carry a control FSM ([archetype-control-arbiter.md]).

## Contents
- Numeric boundaries
- Overflow / saturation / rounding
- Bit-level integrity (ECC / check codes)
- Pipeline hazards
- Backpressure
- Precision and special values
- Reverse-scan hints

## Numeric boundaries

For every operand input/output:
- **Every bit toggled** (all 0s, all 1s, each bit individually set/cleared) — this is the standard dimensional decomposition covering the data space (pass 7)
- **Minimum / maximum / zero / -1** (when signed)
- **Sign boundaries** (signed operations: positive/negative/zero, the special case of the most-negative value `-2^(n-1)`)
- **Carry/borrow chains**: addition carry propagating to the most significant bit, consecutive carries

## Overflow / saturation / rounding

- **Overflow / underflow**: result exceeds the output bit width — wrap around? saturate? flag bit?
- **Saturation boundaries**: exactly at saturation, further operations after saturating
- **Rounding modes** (if any): the boundary of each rounding scheme (the rounding direction of 0.5)
- **Silent vs reported overflow**: overflow occurs but is not reported (silent corruption, the number-one target of pass 6's destructive questioning)

## Bit-level integrity (ECC / check codes)

For an ECC encoder/decoder:
- **No error**: correct data passes through, no false positive
- **Single-bit error (correctable, ce)**: every bit toggled individually is correctable
- **Double-bit error (uncorrectable, ue)**: detected, reported, not miscorrected
- **ce + ue boundary**: behavior at the boundary of the error-correction code's capability
- **Check bits themselves in error**: the error lands on a check bit rather than a data bit
- Real-world example (`ecc_bch_t2`): `dec_ce_o`/`dec_ue_o` are each a feature; the two configurations `ENABLE_ECC=0/1` (the parameter space captured in pass 2); encode/decode correctness across each value of `DATA_WIDTH`
- Each injection position (data bit i, check bit j) is a dimension — use dimensional decomposition (pass 7) rather than exhaustively enumerating all combinations

## Pipeline hazards

For a pipelined datapath:
- **Fill and drain of each stage**
- **Data forwarding / bypass** (if any): back-to-back dependent operations
- **Pipeline bubbles**: invalid cycles inserted in the middle
- **Pipeline flush**: flush while running, in-flight data correctly discarded
- **Back-to-back across stages**: new data every cycle

## Backpressure

- When the downstream stalls, the pipeline freezes correctly (no data dropped, none duplicated)
- Correct recovery after the stall is released
- **Stall with in-flight data**: stall while multiple stages are in flight, every stage freezes

## Precision and special values

- Fixed point: fractional-bit alignment, truncation
- Special values (if floating point): 0, ±inf, NaN, denormals
- Bit-width conversion: narrow to wide (sign/zero extension), wide to narrow (truncation/saturation)

## Reverse-scan hints

A datapath spec usually gives "the mathematical definition of the operation" but rarely writes out fully: the exact behavior on overflow, the boundary direction of rounding, the capability boundary of the ECC, the handling of pipeline hazards, data retention under backpressure. **Pass 6's destructive questioning is at its most powerful here** — "under what circumstances is the result wrong but no error is reported" directly hits the three high-risk feature classes of silent overflow, ECC miscorrection, and backpressure data loss. Use pass 7's dimensional decomposition for the data space (each bit toggled, boundary values); **do not enumerate the Cartesian product**.

## Engineering case references

**"Formal Verification of Floating-Point Hardware with Assertion-Based VIP" (Ram/Elkins/Pratama, Xilinx; Stamenkovic/Beyer/Marchese, OneSpin, DVCon) — fully verified from source text (includes a real bug in the public OpenCores fpu100 design).** With the OneSpin branding stripped away, the reusable playbook for floating-point/arithmetic datapaths:

- **Two real escape bugs, used directly as features**: (1) `-0 - (+0)` miscomputed as `+0` (should be `-0`; signed zero is the easiest to miss); (2) `NaN × number` produces the right result (NaN) but **incorrectly sets the overflow + inexact flag** — a misset exception flag is a pure bit-level integrity bug; a correct functional result does not mean the flags are correct.
- **End-to-end assertions beat a reference model**: the paper explicitly abandons equivalence checking (SEC/CEC) against a C/SystemC reference model, switching to the direct assertion `(start, expected=ieee_add(a,b,rm)) |-> result_valid && ieee_check_result(expected, actual, flags)`. `ieee_check_result` is smarter than `==` — it does not raise false errors where the standard leaves the result unspecified. **Conclusion: for arithmetic features, prefer end-to-end assertions; do not rush to build a reference model.**
- **Two dimension groups that must be fully covered**: 4 rounding modes (TowardZero / TiesToEven / TowardPositive / TowardNegative) × 5 exception flags (invalid / div-by-zero / inexact / underflow / overflow). Underflow's tininess can be judged before or after rounding, which is an independent feature.
- **Special-value dedicated assertions**: qNaN/sNaN operations, addition of opposite-sign inf, `0×inf`, denorm handling (may flush-to-zero, or forbid the UNF flag in the assertion).
- **Coverage metric with four states**: observed (injecting an error makes at least one assertion fail) / reached / constrained (over-constrained, unreachable) / dead. Coverage counts as effective only at >90% observed — echoing "a coverage point must come with a self-check."
- Not covered: saturation, and iterative operations such as division/square root (formal convergence is difficult).

**"Pragmatic Formal Verification of Sequential Error Detection and Correction Codes (ECCs) used in Safety-Critical Design" (Aman Kumar, Infineon, arXiv:2404.18270 / DVCon-style) — fully verified from source text.** Real DUV: Infineon QEDTEC ECC (4-bit-detect / 3-bit-correct, 128 data + 25 ECC bits), both combinatorial and a pipelined variant (6 enc + 3 detect + 2 correct cycles); JasperGold replaced a 6-week non-exhaustive Specman-e sim. This is the copy-ready playbook for **formally signing off multi-bit / sequential ECC** (complements the FP paper, doesn't duplicate it):

- **Inject bit errors in the property precondition** by Hamming distance: `$countones(cw_o ^ cw_i) == N`. Then assert the flag/correction behavior.
- **Copy-ready properties** (adapt bit widths): one-hot error flags `1 |-> $onehot({no_err,err_1,err_2,err_3,err_4})` (found a real one-hot bug); N-bit-error detect `($countones(cw_o^cw_i)==4) |-> (err_4 && !err_1 && !err_2 && !err_3 && !no_err)`; error-free syndrome `(cw_i==cw_o) |-> (syn_o==0)`; bit-position `($countones==1 && cw_o[6]!=cw_i[6]) |-> syn_o==6`; correction `(fixed data && $countones==3 && err_3) |-> (dec_data_o==enc_data_i && dec_ecc_o==enc_ecc_o)`.
- **Syndrome linearity as a complexity lever**: prove `syn(x) ^ syn(y) == syn(x^y)` as a helper → syndrome is data-independent → collapse the input space from `2^128 × C(153,4)` to `1 × C(153,4)` by fixing the data word. This is the trick that makes exhaustive ECC proof tractable.
- **Sequential ECC**: equivalence-check the pipelined RTL against a cycle-inaccurate combinatorial SV function — `(data_i==K) |-> ##5 ({ecc_gen_func(data_i),data_i}==cw_o)`. Two missing-constraint bugs surfaced: decoder must start in IDLE, and no enc/dec overlap (`enc_start_i |-> !dec_data_valid_i[*5]`).
- Angle the FP paper lacks: ISO 26262 / functional-safety sign-off, and formal **replacing** non-exhaustive simulation for ECC.

**VC Formal DPV / HECTOR (Synopsys), FPgen (IBM)** are datapath formal engines and an FP test-generation framework (title/abstract-level only, not fully read), usable as further references for datapath coverage modeling. When choosing a method for datapath features, prefer formal (see [assigning-verification-method]).
