# Cross coverage

Cross coverage measures the *combinations* of two or more coverpoints — the
scenarios that only bite when two conditions are true at once (a store while the
MSHR is full, a snoop hitting a Modified line, a grant to a channel that also
requested). Bins on the individual coverpoints belong in
[covergroup-mechanics.md](covergroup-mechanics.md); designing the value spaces those
bins come from belongs in [bins-and-closure.md](bins-and-closure.md). This file is
only about the `cross` construct and, above all, about keeping it from exploding.

Source anchor: IEEE 1800-2017 §19.6 (Defining cross coverage), §19.6.1 (auto cross
bins), §19.6.2 (Defining cross bins), §19.7 Table 19-1 (option members).

## cross basics

A `cross` lists two or more **previously declared coverpoints** (or bare
variables). By default it forms the full Cartesian product of the crossed
coverpoints' bins — these are the *automatically generated cross bins* (§19.6.1).
The number of auto cross bins is the **product** of the crossed coverpoints' bin
counts, so the count grows multiplicatively. Always label the cross so it
round-trips to the vPlan (`cross_<dimA>_<dimB>`).

```systemverilog
// MSHR: request type crossed with FSM state.
covergroup mshr_req_cg with function sample(logic [1:0] req_type, logic [2:0] state);
  cp_req_type : coverpoint req_type {
    bins load  = {2'b00};
    bins store = {2'b01};
    bins evict = {2'b10};
  }
  cp_state : coverpoint state {
    bins idle    = {3'd0};
    bins alloc   = {3'd1};
    bins waiting = {3'd2};
    bins handle  = {3'd3};
  }
  // auto cross: 3 req_type bins x 4 state bins = 12 auto cross bins
  x_req_state : cross cp_req_type, cp_state;
endgroup
```

Rules worth knowing (§19.6):
- A `cross` needs **at least two** items; you cannot cross a coverpoint with itself.
- Items must be coverpoints or variables — you **cannot** put a raw expression in
  the cross list. To cross an expression, first give it a named coverpoint:
  `cp_hit : coverpoint (tag_q == addr_tag);` then `cross cp_hit, cp_state;`
- If a bare variable appears in the cross list, an **implicit coverpoint** is
  created for it. Prefer explicit named coverpoints so the bins (and the name) are
  under your control.

### when to cross vs not

Cross is added **deliberately, never by default** (CORE-V: cross only where the
combination is a genuine scenario). A single coverpoint per dimension plus one
targeted cross usually captures the real interaction; the full Cartesian product
mostly enumerates combinations no one cares about. CORE-V's ADDI instruction, for
example, is three coverpoints with exactly **one** cross added — not every pairing.
Cross a pair when *the bug lives in the combination*: two FSMs interacting, a
control mode changing a datapath's legality, a corner that needs A and B
simultaneously. Do **not** cross for coverage-report vanity.

Source: CORE-V (planning-coverage-model — "cross added only where necessary").

## binsof / intersect

Auto cross bins are all-or-nothing. To select, prune, or forbid *specific*
regions of the product you write **user-defined cross bins** inside the cross body
using `binsof` select-expressions (§19.6.2). The building blocks:

- `binsof(cp)` — the cross products in which coverpoint `cp` hit any of its bins.
- `binsof(cp.bin_name)` — restrict to one named bin of `cp`.
- `binsof(cp) intersect { range_list }` — restrict to `cp`'s bins whose values
  **intersect** the given range (a value filter, not a bin-name filter).
- `!`, `&&`, `||`, and parentheses combine select-expressions.
- `... with (expr)` — keep only products where `expr` (referencing the crossed
  coverpoint names as their sampled values) is true.

Three kinds of user-defined cross bin, each taking a select-expression:
`bins` (a named subset you *do* want to track), `ignore_bins` (products excluded
from coverage), and `illegal_bins` (products that must never occur → runtime
error). Precedence per §19.6.2: **illegal_bins wins over ignore_bins wins over
bins**, and any auto cross bin covered by a user bin is removed from the auto set.

House policy: forbidden products are written as `ignore_bins` here and judged by a
paired assertion — a cross `illegal_bins` is a checker that only fires when the
covergroup samples (`bins-and-closure.md` §illegal vs ignore).

```systemverilog
// Coherence corner: snoop response type x snooped cache state.
x_resp_state : cross cp_snoop_resp, cp_cache_state {
  // a snoop response against an INVALID line is not a real combination — drop it
  ignore_bins na = binsof(cp_cache_state) intersect {INVALID};
}
```

Selective cross with explicit named bins and logical combination:

```systemverilog
// op x size, but only the meaningful products of a bus that supports RD/WR/CAS.
x_op_size : cross cp_op, cp_size {
  // CAS only ever issues an 8-byte access on this bus: drop every other CAS size
  ignore_bins cas_not8 = binsof(cp_op.cas) && !binsof(cp_size.b8);
  // the interesting corner we DO want tracked: sub-word writes
  bins small_wr = binsof(cp_op.wr) && (binsof(cp_size.b1) || binsof(cp_size.b2));
}

// the judge for the product excluded above — evaluated every clock, not only on sample
a_cas_is_8b: assert property (@(posedge clk) disable iff (!rst_n)
    (req_fire && op == CAS) |-> (size == B8))
  else $error("CAS issued with non-8-byte size");
```

### cross with expressions

The `with` clause filters the product by a predicate over the crossed coverpoints'
sampled values — ideal for *relational* corners the bin structure cannot express:

```systemverilog
// Only the address/length combinations that stay inside a 16-byte boundary.
x_burst : cross cp_addr_lo, cp_len {
  bins in_bounds = binsof(cp_addr_lo) intersect {[0:15]} with (cp_addr_lo + cp_len <= 16);
}
```

`intersect` and `with` compose: `intersect` narrows by value range, `with` then
narrows by the relation between the crossed values.

## Controlling explosion

The auto cross bin count is the **product** of the per-coverpoint bin counts, so a
4-bin × 8-bin × 6-bin cross is 192 bins before you write a line of stimulus — most
of them unreachable or uninteresting. Fight it in this order (biggest lever first):

1. **Reduce per-coverpoint bins.** The product shrinks fastest here. Bin each
   dimension into *equivalence classes* (see [bins-and-closure.md](bins-and-closure.md)),
   not one bin per value. Turning a 256-value coverpoint into 4 range bins turns a
   256×N cross into 4×N.
2. **`binsof(...) intersect {...}` to keep only the meaningful sub-region** —
   define a single `bins` over the products that matter and let the auto bins for
   the rest fall away. This is the primary tool for a *selective* cross.
3. **`ignore_bins` for both impossible and forbidden combinations.** Either way the
   product leaves the closure target; the forbidden case additionally gets a paired
   assertion, which does the catching that a cross `illegal_bins` only appears to do.
4. **Don't add the cross at all** when the interaction isn't real — the cheapest
   bin is the one you never wrote (see *when to cross vs not*).

```systemverilog
// req(16 bins) x grant(4 bins) = 64 auto products, but only a few are legal.
x_req_grant : cross cp_req, cp_grant {
  // impossible: a grant to a channel while no channel requested
  // (judged by a_no_grant_without_req; excluded here so it leaves the denominator)
  ignore_bins grant_no_req = binsof(cp_grant) && binsof(cp_req.none);
  // the products actually worth closing: contended grants (2+ requesters)
  bins contended = binsof(cp_req.multi);
}
```

Report-only knob, **not** a size reducer: `option.cross_num_print_missing` (§19.7
Table 19-1) caps how many *uncovered* cross products the report lists. It keeps the
URG/coverage report readable when a cross is large; it does **not** change the
coverage percentage or the number of bins — only what gets printed. Use it to tame
the report after you have already pruned the model with steps 1–3, never as a
substitute for them.

Methodology backstop: reserve real covergroups (with their ignore/illegal/cross
bins) for the genuine corners, and push bulk "did we see enough traffic" checks to
cheaper counters — that division of labor is how CORE-V-style plans keep cross
coverage from dominating build and closure cost.

## Sources

- IEEE 1800-2017 §19.6 Defining cross coverage; §19.6.1 auto cross bins; §19.6.2
  cross bins (`binsof`, `intersect`, `!`/`&&`/`||`, `with`, ignore/illegal
  precedence); §19.7 Table 19-1 (`cross_num_print_missing`).
- CORE-V (via [planning-coverage-model]): cross added only where necessary; ADDI =
  3 coverpoints + 1 cross; reserve covergroups for ignore/illegal/cross bins.
- Related: [covergroup-mechanics.md](covergroup-mechanics.md) (coverpoint/bin
  syntax), [bins-and-closure.md](bins-and-closure.md) (equivalence-class binning
  that keeps each cross dimension small).
