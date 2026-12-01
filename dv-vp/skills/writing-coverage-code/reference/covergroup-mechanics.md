# Covergroup mechanics

The syntactic machinery of `covergroup`/`coverpoint`/`bins`: what each bin form
means, which options change the number, how the group gets sampled. This is the
*how do I write it* file; the *how do I design it* decisions (which value classes
deserve a bin, `goal` vs `weight` policy, closure) live in `bins-and-closure.md`,
cross products in `cross-coverage.md`, and *when* to fire the sample in
`sampling-and-selfcheck.md`.

**Source:** all syntax anchors to IEEE 1800-2017 §19 (Functional coverage):
coverpoints and bins §19.5, cross §19.6, coverage options §19.7 (Table 19-1
instance options, Table 19-2 type options), covergroup definition and clocking
event §19.3, embedded covergroups in classes §19.4, and the predefined coverage
methods (`sample`, `get_coverage`, `get_inst_coverage`) in §19. Event-control
`iff` is §9.4.2. No construct below is vendor-specific.

The examples share one FSM enum (an MSHR / cache miss-status handling register):

```systemverilog
typedef enum logic [1:0] {IDLE, LOOKUP, ALLOC, EVICT} mshr_state_e;
```

## Coverpoints & bins

A **coverpoint** samples one expression; its **bins** are the buckets that
expression is scored into. With no explicit bins the tool auto-creates bins (up to
`option.auto_bin_max`, default 64 — see Options for why that is usually wrong for
wide points). An `iff` guard suppresses sampling on cycles you do not want scored
(IEEE 1800-2017 §19.5).

```systemverilog
covergroup mshr_fsm_cg @(posedge clk);
  // Auto bins: one bin per enum value. `iff (rst_n)` drops reset cycles.
  cp_state: coverpoint state iff (rst_n) {
    bins reachable[] = {IDLE, LOOKUP, ALLOC, EVICT};   // explicit, one bin each
  }
endgroup
```

**Explicit + range bins.** Name the functional partitions of the value space; a
range `{[lo:hi]}` collapses many values into one bin (IEEE 1800-2017 §19.5).

```systemverilog
covergroup fifo_occ_cg @(posedge clk);
  // Occupancy of a depth-16 write buffer, computed from the pointers.
  cp_level: coverpoint (wr_ptr - rd_ptr) {
    bins empty       = {0};
    bins low         = {[1:3]};        // range bin
    bins mid         = {[4:12]};
    bins almost_full = {[13:15]};
    bins full        = {16};
  }
endgroup
```

**Array bins and the `with` filter.** `bins b[]` makes one bin per value in the
set (unbounded); `bins b[N]` distributes the set across exactly `N` bins. A
`with (expr)` clause keeps only candidate values for which `expr` is true — the
keyword `item` is the candidate value (IEEE 1800-2017 §19.5).

```systemverilog
covergroup line_cg with function sample(bit [31:0] addr, bit [3:0] burst_len);
  cp_set: coverpoint addr[13:6] {           // 256 cache-set index
    bins set[]     = {[0:255]};             // 256 bins, one per set
    bins even_set  = {[0:255]} with (item % 2 == 0);  // filtered subset
  }
  cp_burst: coverpoint burst_len {
    bins len[4]    = {[1:16]};              // 16 lengths distributed into 4 bins
  }
endgroup
```

**Default and wildcard bins.** `default` catches every value no named bin claimed
(it does not contribute to the covered count the way named bins do — use it to
observe leakage, not to reach goal). `wildcard bins` treat `x`/`z`/`?` positions as
don't-care, matching a set of encodings at once (IEEE 1800-2017 §19.5).

```systemverilog
covergroup grant_cg @(posedge clk);
  cp_opcode: coverpoint opcode {
    bins read  = {LOAD, LOAD_EX};
    bins write = {STORE, STORE_EX};
    bins other = default;                  // anything unclaimed above
  }
  cp_grant: coverpoint grant_onehot {      // 4-bit one-hot arbiter grant
    wildcard bins way0 = {4'b???1};        // LSB set -> way 0 granted
    wildcard bins way1 = {4'b??1?};
    wildcard bins way2 = {4'b?1??};
    wildcard bins way3 = {4'b1???};
  }
endgroup
```

## Transition bins

A transition bin `(a => b)` scores the *edge* from value `a` to value `b` on
consecutive samples. Chains `(a => b => c)` cover a whole path; comma sets
`(1,5 => 6,7)` expand to the product of transitions. Repetition operators on a
trans-item: `[* n]` / `[* n:m]` consecutive, `[-> n]` goto (n occurrences, gaps
allowed, ending on the value), `[= n]` non-consecutive. `default sequence` is the
transition analog of `default` (IEEE 1800-2017 §19.5).

```systemverilog
covergroup mshr_edge_cg @(posedge clk);
  cp_edge: coverpoint state iff (rst_n) {
    bins alloc_path   = (IDLE => LOOKUP => ALLOC => IDLE);  // full allocate flow
    bins evict_path   = (LOOKUP => EVICT => IDLE);
    bins stall_alloc  = (LOOKUP [* 2:4] => ALLOC);          // 2-4 stall cycles then ALLOC
    bins retry_evicts = (LOOKUP => EVICT [-> 2] => IDLE);   // reach EVICT twice, then IDLE
    bins from_lookup  = (LOOKUP => IDLE, LOOKUP => ALLOC);  // either edge out of LOOKUP
    bins other_edges  = default sequence;                   // any unlisted transition
  }
endgroup
```

Transition bins prove an FSM *exercised* an edge; *forbidding* an edge is a
different job, and belongs in an assertion (see `sva-patterns-cookbook.md`) rather
than in the coverage model — see `illegal/ignore bins` below.

## illegal/ignore bins

`ignore_bins` removes values/transitions from the coverage model entirely — they
leave both the numerator and the denominator, so an unreachable-by-design encoding
never drags the score down. `illegal_bins` also excludes the value, but sampling
one raises a runtime error: it is an active assertion that this value must never
occur (IEEE 1800-2017 §19.5). Choosing between them is a design decision — see
`bins-and-closure.md` (`illegal` vs `ignore`).

```systemverilog
covergroup req_cg with function sample(bit [2:0] opcode, mshr_state_e st);
  cp_opcode: coverpoint opcode {
    bins load     = {3'b000};
    bins store    = {3'b001};
    bins cas      = {3'b010};
    ignore_bins reserved = {[3'b100:3'b111]};  // encodings unused in this config
    illegal_bins never   = {3'b011};           // decoder must never emit -> error if hit
  }
  cp_state: coverpoint st {
    bins legal[]  = {IDLE, LOOKUP, ALLOC, EVICT};
    illegal_bins evict_to_alloc = (EVICT => ALLOC);  // spec-forbidden FSM edge
  }
endgroup
```

An `illegal_bins` hit is reported as a coverage error even with no SVA present, which
makes it tempting as a cheap guard. **It is not the house default.** It couples the
coverage model to error reporting, and it only fires on cycles the covergroup actually
samples — so it inherits every sampling gap as a hole in the check. The default is
`ignore_bins` plus a paired assertion; read `bins-and-closure.md` (`illegal` vs `ignore`)
before writing the form above.

## Options

Options tune what the number means. Instance options (`option.<name>`, Table 19-1)
apply per instance; type options (`type_option.<name>`, Table 19-2) apply to the
covergroup type. Confident defaults: `weight = 1`, `at_least = 1`,
`auto_bin_max = 64`, `per_instance = 0`. `goal` is the percentage at or above which
the point/group counts as covered (Table 19-1). Setting a coverpoint's
`option.weight = 0` still samples it but excludes it from the group score
(IEEE 1800-2017 §19.7).

```systemverilog
covergroup mshr_fsm_cg @(posedge clk);
  option.per_instance = 1;     // score each instance separately, not only the merged type
  option.name         = "mshr_fsm";
  option.comment      = "MSHR main FSM state + edge coverage";
  option.goal         = 100;   // this instance must reach 100% to count as closed

  cp_state: coverpoint state {
    option.weight   = 4;       // this point counts 4x toward the group score
    option.at_least = 2;       // a bin needs >=2 hits before it is 'covered'
    bins reachable[] = {IDLE, LOOKUP, ALLOC, EVICT};
  }
  cp_hit: coverpoint cache_hit {
    option.weight = 0;         // collected for reports, excluded from the number
  }
endgroup
```

**`auto_bin_max` pitfall.** A coverpoint with no explicit bins on a wide expression
does not error — the tool silently creates up to `auto_bin_max` (64) equal buckets
across the whole range. Every bucket fills quickly, the point reads 100%, and none
of the 64 boundaries corresponds to anything the design cares about. Name the
partitions, or the number is a lie (see `anti-patterns.md`, `auto_bin_max` floods).

```systemverilog
covergroup addr_cg with function sample(bit [31:0] addr);
  cp_addr_bad: coverpoint addr;              // PITFALL: 64 arbitrary buckets over 2^32

  cp_region: coverpoint addr[31:28] {        // FIX: functional partitions
    bins dram   = {[4'h0:4'h7]};
    bins mmio   = {[4'h8:4'hB]};
    bins config = {[4'hC:4'hF]};
  }
endgroup
```

## Sampling

A covergroup samples either automatically on a **clocking event** in its header,
or explicitly via the `sample()` method — and with `with function sample(args)`
you pass the sampled values in and choose the exact cycle. *Which* event to pick,
and tying the sample to a passing self-check so "covered" implies "correct," is the
subject of `sampling-and-selfcheck.md`; here is the syntax (IEEE 1800-2017 §19.3).

```systemverilog
// Explicit, argument-carrying sample: full control of moment and values.
covergroup xact_cg with function sample(bit [31:0] addr, bit [2:0] opcode, bit hit);
  cp_region: coverpoint addr[31:28];
  cp_op:     coverpoint opcode;
  cp_hit:    coverpoint hit;
  x_op_hit:  cross cp_op, cp_hit;      // see cross-coverage.md
endgroup

xact_cg cg = new();

always @(posedge clk)
  if (rst_n && req_fire)               // one hit per accepted transaction
    cg.sample(req_addr, req_opcode, rsp_hit);
```

The clocking-event form samples every coverpoint whenever the event fires; the
`iff` qualifier (§9.4.2) restricts it to the meaningful cycle:

```systemverilog
covergroup fifo_cg @(posedge clk iff (push || pop));  // sample only on real activity
  cp_occ: coverpoint (wr_ptr - rd_ptr) { bins b[] = {[0:16]}; }
endgroup
```

## Class- vs module-embedded

The same covergroup can live in a `module`/`interface` (a static instance, typically
sampled procedurally on a clock) or be **embedded** in a `class` (created in the
constructor, reading class members directly, usually sampled from a subscriber or
scoreboard — IEEE 1800-2017 §19.4). Module form suits a `bind`-ed passive coverage
monitor; class form suits UVM (see `wiring-and-tools.md`, `sampling-and-selfcheck.md`).

```systemverilog
// Module-embedded: one static instance, procedural clocked sampling.
module cache_mshr_cov (input logic clk, rst_n, input mshr_state_e state);
  covergroup mshr_fsm_cg @(posedge clk);
    cp_state: coverpoint state iff (rst_n) { bins s[] = {IDLE, LOOKUP, ALLOC, EVICT}; }
  endgroup
  mshr_fsm_cg cg = new();          // constructed at elaboration
endmodule
```

```systemverilog
// Class-embedded: the covergroup reads class members; construct it in new().
class mshr_coverage;
  mshr_state_e state;
  bit [2:0]    opcode;

  covergroup cg;                   // no clocking event: sampled explicitly
    cp_state:   coverpoint state;
    cp_op:      coverpoint opcode;
    x_state_op: cross cp_state, cp_op;   // see cross-coverage.md
  endgroup

  function new();
    cg = new();                    // REQUIRED: embedded covergroups are built in the ctor
  endfunction

  function void sample_txn(mshr_state_e st, bit [2:0] op);
    state  = st;
    opcode = op;
    cg.sample();                   // no-arg: coverpoints read the class members
  endfunction
endclass
```

## get_coverage & querying coverage

The predefined methods return the score as a real 0.0-100.0.
`get_inst_coverage()` returns this instance's coverage (meaningful only with
`option.per_instance = 1`); `get_coverage()` returns the **type** coverage, merged
across every instance of the covergroup type, and may be called through any instance
handle. `start()`/`stop()` gate collection windows (IEEE 1800-2017 §19).

```systemverilog
mshr_coverage cov = new();
// ... run stimulus, calling cov.sample_txn(...) ...

real inst_cov = cov.cg.get_inst_coverage();  // this instance only
real type_cov = cov.cg.get_coverage();       // merged across all instances of the type
$display("MSHR fsm: inst=%0.1f%%  type=%0.1f%%", inst_cov, type_cov);

// Windowed collection: exclude a warm-up phase from the score.
cov.cg.stop();
// ... drive reset / warm-up here (not counted) ...
cov.cg.start();
```

Use `get_coverage()` for the sign-off number the regression merges and the HVP
back-annotates (name-to-`source=` wiring in `wiring-and-tools.md`); use
`get_inst_coverage()` when debugging which instance is short.

---

**See also:** `bins-and-closure.md` (designing bins, `goal` vs `weight`, `illegal`
vs `ignore`, closure) · `cross-coverage.md` (`cross`, `binsof`/`intersect`,
explosion control) · `sampling-and-selfcheck.md` (choosing the event, sampling only
on a passing check) · `sva-patterns-cookbook.md` (assertion companions to these
coverpoints) · `wiring-and-tools.md` (instantiating the coverage class, names to HVP).
