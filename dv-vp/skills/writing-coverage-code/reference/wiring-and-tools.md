# Wiring & Tools: connecting generated coverage code to the DUT and the Synopsys flow

After `python3 $VT/vplan.py gen-cov` emits the skeletons and the fill step replaces the
`/*TODO*/` placeholders with real signals/bins/properties, two files must be
*wired in*: the covergroup package into the testbench, and the SVA module onto the
DUT. This file covers that wiring, the compile/report flow into VCS / URG / VC
Formal, and how the emitted names round-trip to the HVP `source =` binding.

**The two generated files** (produced by `python3 $VT/vplan.py gen-cov <db> --out cov/`; they
land side-by-side in the `cov/` output dir):

```
cov/
  <pkg>_cov_pkg.sv    # package <pkg>_cov_pkg; class <module>_coverage; — all Functional-Coverage covergroups
  <mod>_sva.sv        # module <mod>_sva (...); — all Assertion-Coverage properties + a top-of-file bind hint
```

Concrete example from the `vp_run3` run: `mshrcov_cov_pkg.sv` (package
`mshrcov_cov_pkg`, class `mshr_coverage`) and `mshr_sva.sv` (module `mshr_sva`).
Source: `vplan.py gen-cov` (`vplan-tools/vplan.py`).

---

## Instantiating coverage

The covergroup lives in a plain class (`<module>_coverage`) inside a package — not
embedded in a module — so it must be `new()`-ed where it sees transactions and
sampled on a meaningful event (never the raw system clock — see
`sampling-and-selfcheck.md`). In UVM, wrap it in a `uvm_subscriber` and drive
`sample()` from the analysis port carrying *checked* transactions, so a point only
counts once that transaction's self-check has passed (no false green).

```systemverilog
import mshrcov_cov_pkg::*;                       // the generated package

class mshr_cov_subscriber extends uvm_subscriber #(mshr_txn);
  `uvm_component_utils(mshr_cov_subscriber)
  mshr_coverage cov;                             // the generated coverage class

  function new(string name, uvm_component parent);
    super.new(name, parent);
    cov = new();                                 // constructs each covergroup (function new() in the class)
  endfunction

  // uvm_subscriber calls write() for every item published on analysis_export
  function void write(mshr_txn t);
    cov.sample(t);                               // class-level dispatch -> each covergroup's sample()
  endfunction
endclass
```

The class-level `sample(t)` dispatch is the `// TODO: sample() dispatch` the
generator leaves in `<module>_coverage`; the fill step fans it out into each
covergroup (whose own `sample()` args the fill step also completes):

```systemverilog
function void sample(mshr_txn t);
  mshr_fsm_cg.sample(t.cur_state, t.nxt_state);
  mshr_alloc_cg.sample(t.match_onehot);
  // ... one call per covergroup, on the fields it observes
endfunction
```

Connect the monitor's analysis port to the subscriber in the env's `connect_phase`:

```systemverilog
// in the env: mon publishes checked txns, subscriber samples coverage
mon.ap.connect(cov_sub.analysis_export);
```

Source: UVM `uvm_subscriber` (`write()` callback + `analysis_export`); sampling
discipline in `sampling-and-selfcheck.md`.

**Reaching signals inside the DUT.** Some coverpoints need internal state that no
transaction carries. Two mechanisms exist — an SV hierarchical reference
(`tb.dut.u_mshr.state_q`) or a `bind` (next section). Either way, **confine every
hierarchical path to a single module or interface** and let the environment reach it
through a virtual interface, instead of scattering absolute paths through the coverage
classes. Those paths are the most fragile thing in the coverage code — any RTL
re-hierarchy breaks them — and keeping them in one file makes that breakage one edit
instead of a sweep, while leaving the UVM environment portable across DUT revisions.
[Source: Mehta §26.19]

```systemverilog
// One place to break when the RTL hierarchy moves.
interface mshr_probe_if (input logic clk, rst_n);
  wire mshr_state_e state_q = tb_top.dut.u_mshr.state_q;   // all DUT paths live here
  wire logic [3:0]  alloc_q = tb_top.dut.u_mshr.alloc_vec_q;
endinterface
// env: uvm_config_db#(virtual mshr_probe_if)::set(..., "probe_vif", probe_if);
```

## SVA bind

`<mod>_sva.sv` is a standalone module of concurrent assertions/covers; it attaches
to the DUT with an SV `bind` (IEEE 1800-2017 §23.11) so **no RTL is edited**. The
generator emits the exact bind line as a comment at the top of the file:

```systemverilog
// generated hint (top of mshr_sva.sv):
//   bind to DUT:  bind mshr mshr_sva u_mshr_sva (.*);

// generic form — bind an instance of <mod>_sva into every instance of DUT module <dut>:
bind <dut> <mod>_sva u (.*);

// concrete:
bind mshr mshr_sva u_mshr_sva (.*);
```

`(.*)` is implicit `.name`-wildcard port connection: each port of `mshr_sva` binds
to the same-named net in the `mshr` DUT scope — which is why the SVA module's ports
(the `/*TODO: ports*/` the fill step names) must match DUT signal names exactly.
Type-based bind (`bind mshr ...`) reaches every instance of module `mshr`; an
instance path (`bind top.u_mshr ...`) targets one. Keep the `bind` in a TB-scope
file compiled with the DUT, not inside the DUT. Bound `cover`/`assert property`
results land in the same `.vdb` as the covergroups. Source: IEEE 1800-2017 §23.11;
`vplan.py gen-cov` (`vplan-tools/vplan.py`).

## Naming -> HVP source

The emitted names are load-bearing: gen-cov derives the covergroup `<cg>` and
coverpoint `<point>` **verbatim** from the vPlan `Link_to_Coverage` = `<pkg>.<cg>.<point>`
(`parse_link`), so the same three tokens flow straight into the HVP `measure`
source binding. Never rename them — renaming breaks the round-trip.

| vPlan `Link_to_Coverage` | emitted SV | HVP `source =` |
|---|---|---|
| `mshrcov.mshr_fsm_cg.cp_illegal_state` | `covergroup mshr_fsm_cg` / `cp_illegal_state:` in package `mshrcov_cov_pkg` | `"group : mshrcov_cov_pkg::mshr_fsm_cg.cp_illegal_state"` |
| `mshrcov.mshr_alloc_cg.*` (whole group) | `covergroup mshr_alloc_cg` | `"group instance: mshrcov_cov_pkg::mshr_alloc_cg"` |

The two `source` forms are the verified ones from
`../../verification-planning/reference/synopsys-toolchain.md` ("The measure source
binding syntax"): `group : <scope>::<cg>.<point>` for a single coverpoint,
`group instance: <scope>::<cg>` for a whole covergroup. Because `<cg>.<point>` are
mechanically derived from the Link, **one measure pattern binds a whole swath** —
this is the difference between a batch script and hundreds of manual clicks
(synopsys-toolchain.md, "The naming convention determines whether mapping can be
automated"). The scope qualifier (`mshrcov_cov_pkg::` above) resolves to the
covergroup's elaborated package/instance scope where the coverage class is
constructed; the load-bearing, mechanically-generated part is the `<cg>.<point>` suffix.

```
# HVP (planfile.hvp) — one measure per generated coverpoint, name lifted from the Link
feature MSHR_FSM_ILLEGAL_STATE;
  measure Group grp;
    source = "group : mshrcov_cov_pkg::mshr_fsm_cg.cp_illegal_state";
  endmeasure
endfeature
```

SVA outcomes back-annotate the *same* HVP: assertion pass/fail is fed in as
external data via `hvp annotate`/`urg -userdata assertion_status.txt`, and formal
`cover`/proven results come in as a metric from VC Formal (see `formal-coverage.md`
and synopsys-toolchain.md, "Working with VC Formal"). A feature is the same kind
of "green" whether a covergroup, a simulated assertion, or a formal proof filled
it. Source: synopsys-toolchain.md; Global Constraint "Names are load-bearing".

## Tool flags

**VCS compile + run** — enable code coverage metrics with `-cm` and SVA with
`-assert`; covergroup (functional) coverage is collected automatically once the
package/subscriber are compiled in. Pass the *same* `-cm` metrics at compile and
run so runtime recording matches:

```bash
# compile: line/condition/FSM/branch code coverage + SVA assertion coverage
vcs -sverilog -full64 -assert svaext \
    -cm line+cond+fsm+branch -cm_dir ./simv.vdb \
    <rtl_files> cov/mshrcov_cov_pkg.sv cov/mshr_sva.sv bind.sv tb_top.sv

# run: repeat the -cm metrics so they are recorded into simv.vdb
./simv -cm line+cond+fsm+branch
```

Add `+tgl` (toggle) or `+assert` to the `-cm` list as the plan requires; covergroup
results merge into the same `.vdb`. Merge multiple runs into one database before
reporting (`urg -dir a.vdb b.vdb -dbname merged` → `merged.vdb`).

**URG with the vPlan** — organize the HTML coverage report by the HVP so the
generated names bind to plan features (`-plan` is the load-bearing flag):

```bash
urg -plan planfile.hvp.xml.hvp \
    -dir merged.vdb \
    -userdata regression_status.txt assertion_status.txt \
    -report cov_report
```

**VC Formal (FPV)** — compile the bound `<mod>_sva` against the DUT, define
clock/reset, then prove; `cover` properties give reachability and `assert`
properties give safety. Proven/covered results back-annotate to the HVP metric
(they are not percentages). Keep to the documented high-level flow; consult the
VC Formal User Guide for exact option syntax:

```tcl
set_app_mode FPV
read_file -format sverilog -top mshr -sva { <rtl_files> cov/mshr_sva.sv }
create_clock  clk   -period 10
create_reset  rst_n -low
check_fv                 ;# prove assert properties / reach cover properties
report_fv  -list         ;# proven / bounded / covered  -> HVP metric
```

Watch for over-constraining `assume` (it can make an assertion vacuously pass) and
pair every `assert` with a `cover` for reachability — see `formal-coverage.md`.
Source: synopsys-toolchain.md "Commands" (genxls/annotate/urg) and "Working with
VC Formal"; standard VCS coverage options (`-cm line+cond+fsm+branch`, `-assert`).

---

## Cross-references

- `../../verification-planning/reference/synopsys-toolchain.md` — HVP `plan/feature/measure`
  structure, the verified `source =` binding forms, `hvp genxls`/`annotate`/`urg`
  commands, and why naming determines batch vs manual mapping.
- `formal-coverage.md` — `cover`/`assume`/`assert` semantics, liveness, vacuity, and
  VC Formal proven/covered → HVP back-annotation (the VC Formal side of "Tool flags").
- `sampling-and-selfcheck.md` — tie `sample()` to the checker so coverage counts only
  on passing transactions (the discipline behind "Instantiating coverage").
- `planning-coverage-model/reference/coverage-sva-patterns.md` — upstream naming
  convention that makes `Link_to_Coverage` mechanically derivable in the first place.
