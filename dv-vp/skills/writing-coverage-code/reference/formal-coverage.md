# Formal Coverage: `cover` / `assume` / `assert` on the same HVP

Formal contributes coverage too. Its results are **discrete states** — an assertion is
*proven* (unbounded), *bounded* to depth N, or *falsified*; a cover is *covered*
(a witness trace exists) or *unreachable*. These are **not percentages**
(synopsys-toolchain.md, §Working with VC Formal). Yet they still land as "green" cells
on the *same* HVP table as the simulation covergroups — this file shows the three
concurrent-assertion statement kinds formal uses, how liveness and vacuity are handled,
and how VC Formal back-annotates.

All SVA below is IEEE 1800-2017 §16 (concurrent assertions). For the operator mechanics
(`|->` / `|=>`, `$rose` / `$past`, repetition, `disable iff`) see
[sva-essentials.md](sva-essentials.md); for `bind` and compile flags see
[wiring-and-tools.md](wiring-and-tools.md). Examples target a cache MSHR / allocator.

## cover / assume / assert

The three statement kinds are exactly the formal trichotomy **Generate / Check / Cover**
([assigning-verification-method] §2):

- **`assume property`** = *Generate* — an environment **constraint**. The tool treats it
  as always true and only explores input traces that satisfy it.
- **`assert property`** = *Check* — a **safety** obligation the tool must prove holds on
  every reachable trace.
- **`cover property`** = *Cover* — a **reachability** goal; the tool searches for one
  witness trace that reaches the scenario.

**`assume` — constraint, and the over-constraint danger.** Assumes shrink the input space.
Too tight, and the legal design behavior becomes unreachable: the tool reports *proven*,
but what it proved is a world you unintentionally shrank ([assigning-verification-method]
§3). Every assume is a claim about the real environment — keep them minimal and reviewable.

```systemverilog
// Protocol constraint: request holds stable until accepted (input-side handshake).
assume_req_stable: assume property (
    @(posedge clk) disable iff (!rst_n)
    (req && !gnt) |=> (req && $stable(req_id))
);

// Reset constraint: no request may be driven while the block is in reset.
assume_no_req_in_reset: assume property (
    @(posedge clk) (!rst_n) |-> (!req)
);
```

**`assert` — safety.** Design invariants that must hold on every cycle of every trace.
These are the properties formal is strongest at (control, arbitration, mutex).

```systemverilog
// Safety: the allocation vector is always one-hot-or-zero (no double allocation).
assert_alloc_onehot0: assert property (
    @(posedge clk) disable iff (!rst_n)
    $onehot0(alloc_vec)
);

// Safety: a full MSHR FIFO never accepts a push (no overflow).
assert_no_overflow: assert property (
    @(posedge clk) disable iff (!rst_n)
    fifo_full |-> !push
);
```

**`cover` — reachability.** Ask whether an interesting scenario is *possible* at all.
A cover that comes back *unreachable* is a red flag: either the RTL cannot do it, or an
`assume` over-constrained it away.

```systemverilog
// Reachability: the MSHR can fill completely and then drain again.
cover_full_then_drain: cover property (
    @(posedge clk) disable iff (!rst_n)
    fifo_full ##[1:$] !fifo_full
);
```

### The same statements under a simulator

The generated SVA file is compiled into **both** flows, so what each statement kind does
when the engine is a simulator rather than a prover is load-bearing:

- **`assert property`** — checked against the traces the stimulus actually produced. Same
  statement, far weaker claim: passing means "no counterexample in these runs," not *proven*.
- **`cover property`** — recorded as a hit count and merged into the same `.vdb` as the
  covergroups (`wiring-and-tools.md`, §Tool flags).
- **`assume property`** — **not** a constraint in simulation; nothing is choosing inputs to
  satisfy it. Tools generally check it like an assertion, so a testbench that violates its
  own protocol assumption gets reported — but confirm this against your simulator's manual
  rather than relying on it, and never let a simulation-green `assume` stand in for having
  reviewed the constraint.
- **`restrict property`** — formal-only by definition: it narrows the verification space for
  a prover and is **ignored by simulation** (IEEE 1800-2017 §16.14). Use it to scope a proof
  without polluting the simulation run. Unlike `assume`, it makes no claim about the real
  environment — which is exactly why it needs the same review scrutiny: it silently shrinks
  what "proven" covers.

```systemverilog
// Formal-only scoping: prove the arbiter for up to 4 concurrent requesters.
// A simulator ignores this statement entirely.
restrict_le4_req: restrict property (
    @(posedge clk) disable iff (!rst_n)
    $countones(req_vec) <= 4
);
```

## Liveness

A **safety** property says "something bad never happens" and always has a finite
counterexample. A **liveness** property says "something good eventually happens" — its
violation is an infinite trace, which bounded model checking cannot exhibit directly.

**Unbounded liveness** uses the strong operator `s_eventually` (IEEE 1800-2017 §16.12).
It almost always needs a matching **fairness assumption**, or an adversarial trace that
starves the request forever will (correctly) falsify it:

```systemverilog
// Unbounded liveness: every request is eventually granted.
assert_req_eventually_gnt: assert property (
    @(posedge clk) disable iff (!rst_n)
    req |-> s_eventually gnt
);

// Fairness: the grant is not withheld forever by a competing client.
assume_grant_fair: assume property (
    @(posedge clk) disable iff (!rst_n)
    s_eventually gnt_enable
);
```

**Bounded liveness** replaces "eventually" with "within N cycles". A finite bound turns
the liveness obligation into a **safety** property that a bounded engine discharges to a
definite proof depth — usually the practical sign-off form:

```systemverilog
// Bounded liveness (safety form): every request is granted within 8 cycles.
assert_req_gnt_within_8: assert property (
    @(posedge clk) disable iff (!rst_n)
    req |-> ##[1:8] gnt
);
```

Choosing the bound N is the bounded-proof sign-off question — a bounded proof to depth N
is sign-off-equivalent to a full proof only if all interesting behavior appears within N
cycles. Derive N from latency/FIFO-fill analysis and a margin (see the bounded-proof
6-step in [assigning-verification-method] reference/formal-vs-sim-decision.md).

**Liveness does not fail in simulation — so never sign it off there.** An `s_eventually`
obligation still outstanding when the run ends has neither passed nor been refuted: there is
no finite counterexample for a simulator to report. A green regression containing
`s_eventually` assertions is therefore *not* evidence they hold. Either discharge them in
formal, or use the bounded form above — which is a safety property, does produce a finite
counterexample, and does fail a regression. Exactly how a given tool treats the leftover
attempts at `$finish` (silent, "incomplete", or a warning) varies between simulators; check
it once on yours, and keep regression sign-off on the bounded form regardless of the answer.

## Vacuity & paired cover

An implication `A |-> B` passes **vacuously** whenever the antecedent `A` is never true:
there is nothing to check, so the tool reports *proven*. A vacuous pass is worthless — and
it is exactly the symptom an over-constraining `assume` produces. The countermeasure is the
**pairing rule**: *every Check must have a paired Cover* ([assigning-verification-method]
§2). The cover proves the antecedent (and ideally the full trigger scenario) is reachable,
so the assert's pass is real.

```systemverilog
// Pair for assert_req_gnt_within_8: prove its trigger is actually reachable,
// so the assertion's "proven" is not vacuous.
cover_req_then_gnt: cover property (
    @(posedge clk) disable iff (!rst_n)
    req ##[1:8] gnt
);
```

This is why formal *must* carry coverage: proving every assertion is not enough. As
reported in [assigning-verification-method] §3, proving all assertions found only ~80% of
bugs; the remaining ~20% surfaced only during the coverage-convergence phase, because the
cover analysis flushed out the over-constraints and the missing assertions that a green
assert wall had hidden.

## Back-annotation to HVP

VC Formal's discrete verdicts collapse onto the simulation percentage scale by
**nullification** (Intel's mechanism, [assigning-verification-method] §3):

> A cover's score is nullified by the health of its check. If any associated assert fails,
> or the proof depth is insufficient, the cover score drops directly to zero.

This maps *proven + covered* → full credit, *bounded-to-N + covered within N* → credit,
and *falsified / vacuous / unreachable* → zero — conservatively, so insufficient depth
gives no illusion of partial trust. The result is a percentage isomorphic to simulation:
a feature **proven by formal** and a feature **covered by simulation** become the *same
kind of green on the same HVP table* (synopsys-toolchain.md, §Working with VC Formal).

The formal cover properties bind to HVP `source =` by name exactly like covergroups; the
assert pass/fail summary enters as external `-userdata` at annotate time
(synopsys-toolchain.md, §Commands). One HVP `measure`, two engines feeding it:

```
feature MSHR_ALLOC;
  # simulation covergroup — filled by the sim coverage DB
  measure Group cg;
    source = "group instance: mshrcov_cov_pkg::mshr_alloc_cg";
  endmeasure
  # formal cover property — same DB, bound by name
  measure Group fcov;
    source = "group : mshr_sva.cover_full_then_drain";
  endmeasure
endfeature
```

```bash
# assert verdicts arrive as external userdata; covergroups & formal covers from the .vdb
hvp annotate -lca -plan planfile.hvp.xml \
  -dir merged_cov.vdb \
  -userdata regression_status.txt assertion_status.txt \
  -plan_out planfile.ann.xml
```

The name is the join key. Because the emitted property/cover names derive verbatim from
the vPlan `Link_to_Coverage`, the HVP `source` pattern binds them automatically — see the
naming → `source=` contract in [wiring-and-tools.md] and synopsys-toolchain.md
(§How the naming convention determines whether mapping can be automated).

## Sources

- **[assigning-verification-method]** (this suite) — Generate/Check/Cover trichotomy;
  the pairing rule (every Check needs a Cover); nullification; the over-constraint failure
  modes and the reported ~80% / ~20% bug-finding split.
- **[assigning-verification-method] reference/formal-vs-sim-decision.md** — bounded-proof
  sign-off 6-step for choosing the liveness bound N.
- **synopsys-toolchain.md** ([verification-planning] reference) — proven/bounded/covered
  are not percentages; `hvp annotate` / URG `-userdata`; `source =` binding; same green.
- **IEEE 1800-2017 §16** — concurrent `assume` / `assert` / `cover property`, `s_eventually`.
