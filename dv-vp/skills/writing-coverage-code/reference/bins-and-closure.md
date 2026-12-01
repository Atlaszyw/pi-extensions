# Bins and coverage closure

A coverpoint's bins *are* its specification of "what counts." The bin partition is
the difference between a green report that means something and one that lulls. This
file covers how to derive bins from a value space, when a value is `illegal_bins` vs
`ignore_bins`, how to keep the bin count from exploding, how `goal`/`weight`/`at_least`
shape closure, and how to read a code-vs-functional coverage asymmetry back to a
specific vPlan scan pass.

Companion references:
- `covergroup-mechanics.md` — full bins syntax (transition, wildcard, default, `with`, sampling).
- `cross-coverage.md` — cross bins and taming N×M cross explosion.
- `anti-patterns.md` — the failure modes named here (false green, untethered goals, `auto_bin_max` floods), with fixes.

## Bins from value spaces

### Equivalence classes first, boundaries second

Two-step method for any scalar value space (address, count, ID, opcode, length):

1. Partition into **equivalence classes** — contiguous ranges over which the design is
   expected to behave identically. One bin per class.
2. Pull every **boundary / corner value** out of its class into its own bin: min, max,
   the neighbour just inside each (`min+1`, `max-1`), zero, the reset value, wrap points,
   and any hardware threshold (FIFO full/empty, alignment boundary). Boundaries are where
   RTL off-by-one bugs live; a mid-range random hit will not find them.

CORE-V's functional-coverage practice makes this explicit: each field's min, max, and
just-inside neighbours get their own bins rather than trusting a wide random range to land
on them. [Source: CORE-V]

Address space (32-bit) cut into classes plus isolated corners:

```systemverilog
covergroup addr_cg with function sample(logic [31:0] addr);
  option.per_instance = 1;
  cp_addr: coverpoint addr {
    // --- equivalence classes (one bin each) ---
    bins low_page  = {[32'h0000_0000 : 32'h0000_0FFF]};
    bins heap      = {[32'h0000_1000 : 32'h7FFF_FFFF]};
    bins high_half = {[32'h8000_0000 : 32'hFFFF_EFFF]};
    // --- boundary / corner values (isolated) ---
    bins zero      = {32'h0000_0000};
    bins top       = {32'hFFFF_FFFF};
    bins page_wrap = {32'h0000_0FFF, 32'h0000_1000}; // last, then first of next page
  }
endgroup
```

Count / occupancy space (FIFO depth `0..DEPTH`). The corners are empty, full, and
almost-full — the values that gate the full/empty flags:

```systemverilog
covergroup occ_cg with function sample(int unsigned occ);
  cp_occ: coverpoint occ {
    bins empty       = {0};
    bins low         = {[1:3]};
    bins mid         = {[4:DEPTH-2]};
    bins almost_full = {DEPTH-1};
    bins full        = {DEPTH};
  }
endgroup
```

### illegal_bins vs ignore_bins

Same syntax, opposite contract:

- `illegal_bins` — the value must **never** occur. If it is sampled, the simulator raises
  a runtime error and the test fails.
- `ignore_bins` — the value is **legal but should not count**. Silently excluded from both
  numerator and denominator, no error.

**House default: write both categories as `ignore_bins`, and trap the forbidden value with
a checker.** The coverage model says what to score; the *"must never occur"* obligation is
carried by a paired `assert property` (or a UVM report), not by a bin.

> When designing coverpoints, specify any illegal values or values to be excluded for
> coverage as `ignore_bins`. Do not use `illegal_bins`. Covergroups should be confined to
> collecting functional coverage information and not linked directly to error reporting.
> Illegal values should be trapped either using assertions or using the UVM report handler.
> — Mehta, *SVA and Functional Coverage* §26.19

The technical reason is the same separation of duty this suite applies everywhere else —
**coverage measures, checkers judge** — and it has a concrete failure mode. An
`illegal_bins` only fires if the covergroup happens to sample on the offending cycle, so it
is a checker wearing a coverpoint's sampling condition: it silently inherits every `iff`
guard, every subscriber tap point that filters transactions, and every `stop()` window as a
hole in the check. An assertion evaluates every clock, reports at the point of failure with
a waveform, and survives being lifted into formal.

A 4-bit transaction ID with 12 legal values, 3 reserved-but-harmless, 1 forbidden:

```systemverilog
covergroup id_cg with function sample(logic [3:0] id);
  cp_id: coverpoint id {
    bins legal[]      = {[0:11]};   // 12 bins, one per legal ID
    ignore_bins resvd = {[12:14]};  // reserved in this config -> don't score
    ignore_bins bad   = {15};       // forbidden -> not scored here; the assert below judges it
  }
endgroup

// The forbidden value is trapped every cycle, not only when the covergroup samples.
a_id_never_15: assert property (@(posedge clk) disable iff (!rst_n)
    id_valid |-> (id != 4'd15))
  else $error("forbidden transaction ID 15");
```

**When `illegal_bins` is still the right call:** as a deliberate stopgap where no checker
observes the value and none is planned — a bring-up model, or a value whose only observation
point is inside the coverage collector. Write it knowing it is a checker in the wrong file,
and open a vPlan row for the real assertion.

The move that is always wrong is dropping `illegal_bins` to `ignore_bins` and writing no
assertion: that converts a loud failure into a false green (see `anti-patterns.md`).

### Avoiding bin explosion

The array-bin form decides the count — pick it deliberately:

- `bins b = {[0:255]};`   → **one** bin for the whole range (an equivalence class).
- `bins b[4] = {[0:255]};` → **fixed 4** bins, values distributed among them.
- `bins b[] = {[0:255]};`  → **256** bins, one per value — usually explosion.

An *unconstrained* coverpoint auto-creates bins up to `option.auto_bin_max` (default 64);
a wide bus then yields 64 meaningless buckets that read as coverage without meaning. Set
explicit bins, or cap `auto_bin_max` on purpose. Prefer a few equivalence-class bins with
isolated corners over `bins[]` on a large range.

Use a `with` predicate to bin by a *property* instead of enumerating — e.g. only
power-of-two (naturally aligned) addresses (IEEE 1800-2017 §19.5.1):

```systemverilog
cp_align: coverpoint addr {
  option.auto_bin_max = 8;                                      // if you must auto-bin, cap it
  bins aligned[] = {[1:1024]} with ((item & (item-1)) == 0);    // keep only 2^k values
}
```

For the N×M cross case, see `cross-coverage.md`.

## goal vs weight

Three per-object options, three different jobs (IEEE 1800-2017 §19.7, Table 19-1):

- `option.goal` (default 100) — **the finish line.** The target percentage at which this
  coverpoint / cross / instance is declared fully covered. Lowering it says "I accept less
  than every bin."
- `option.weight` (default 1) — **the vote.** How much this object contributes to the
  parent's aggregate percentage. `weight = 0` still *collects* the object but excludes it
  from the roll-up.
- `option.at_least` (default 1) — **the bar per bin.** Minimum hits before a bin counts as
  covered; a bin with fewer hits stays open.

`goal` moves the finish line for *this* object; `weight` changes how much *this* object
matters to its parent's number. They are independent.

```systemverilog
covergroup fsm_cg with function sample(logic [2:0] state, logic [2:0] dbg_sel);
  option.per_instance = 1;
  option.goal = 100;              // group is "done" only at 100%

  cp_state: coverpoint state {
    option.weight   = 3;          // core intent: counts triple in the roll-up
    option.at_least = 5;          // a state needs >=5 hits before it is "covered"
    bins active[] = {[0:5]};
  }

  cp_debug: coverpoint dbg_sel {
    option.weight = 0;            // collected for waves, excluded from the coverage %
    bins all[] = {[0:7]};
  }
endgroup
```

Rule of thumb: reach for `weight` to prioritize / deprioritize, never for `goal`, to move a
number. A `goal` below 100 without a written justification is an *untethered goal* — a way
to declare victory early (see `anti-patterns.md`).

Two cautions about the defaults [Source: Mehta §26.19]:

- **`at_least = 1` is rarely the right sign-off bar.** One hit proves the state was
  *entered once*. It does not prove the design can leave it, re-enter it, or survive it
  under back-pressure — a state that is entered and then deadlocks still scores as covered.
  For state, occupancy, and arbitration points, raise `at_least` deliberately rather than
  inheriting the default.
- **Do not lean on `weight` / `goal` for anything load-bearing.** Beyond the methodological
  risk of distorting the report, Mehta reports these two options are not implemented
  consistently across simulators — so a number tuned by `weight` may not reproduce on
  another tool. If your sign-off depends on the exact weighting, confirm it on your own
  simulator first; the more durable fix is almost always to repair a weak coverage model
  rather than reweight its score.

## Closure diagnosis

At closure, code coverage and functional coverage should converge together. When they
diverge, the *direction* of the asymmetry names the defect and the vPlan scan pass to
reopen. [Source: Doulos, code vs functional coverage]

| Symptom | Reading | Fix — reopen |
|---|---|---|
| code ~100% / functional ~50% | RTL is fully exercised, but half the functional bins never fill. The feature was captured **too coarsely** — one vPlan feature lumped sub-behaviours its coverpoint cannot distinguish or drive. | **Pass 7** (feature refinement): split the coarse feature into finer ones so the coverage model targets the unreached scenarios. |
| code ~50% / functional ~100% | Every functional bin is green, yet half the RTL never toggled. The coverage model has a **blind spot** — logic it does not observe at all. | **Pass 2** (RTL reverse-scan): re-scan the RTL for behaviours the spec never mentioned and add coverpoints for the un-modeled logic. |

Two things to hold onto:

- **Functional 100% is never "done" on its own.** If code coverage lags, the model is
  blind, not the design clean. `code ~50% / functional ~100%` is the more dangerous of the
  two because the report looks finished.
- **Both asymmetries are model / feature-list defects, not stimulus defects.** Adding random
  seeds will not close either — you go back to the scan pass that produced the wrong model.

Diagnostic ordering: read code vs functional first (which metric lags), then within the
lagging metric read *which* bins are empty, then trace those bins to their vPlan feature and
reopen the pass named above.
