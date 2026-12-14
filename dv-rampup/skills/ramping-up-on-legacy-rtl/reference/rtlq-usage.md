# rtlq for RTL ramp-up

`rtlq` answers structural and data-flow questions about RTL with
[slang](https://github.com/MikePopoloski/slang), one command per question, no simulation. It
needs only the `slang` executable (`FSDBQ_SLANG`, else `slang` on `PATH`, else
`~/.local/bin/slang`) and Python 3.6+ — slang 12.2 is installed locally and on THU; no Python
binding is needed. The tool is the dv-tools package's: `rtlq` on PATH once dv-tools is installed
(in pi, installing it is enough), or its MCP tools `rtl_*`; the full reference (every command, its
columns, real example output) is `$DV_TOOLS/fsdb-tool/rtlq.md`.

## When to use rtlq vs. reading the RTL

| Task | rtlq | Read RTL directly |
|---|---|---|
| Instance tree, generate blocks, instance arrays | ✅ `tree` | fallback only |
| Port inventory, resolved parameter values (`$clog2` evaluated, overrides applied) | ✅ `ports`, `params` | fallback only |
| Signal catalog (every declared signal, kind, width, how it is written) | ✅ `signals` — Phase 4 Pass 1 needs every signal | error-prone by eye |
| always / always_ff / always_comb / assign list with clock and reset | ✅ `procs` | manual |
| State registers: states, reset state, transitions with file:line | ✅ `fsm` | manual |
| Clock domains; each process's clock and reset (crossings and missing resets are yours to judge from them) | ✅ `clocks`, `procs`, `loads` | manual |
| Every statement that writes / reads a signal | ✅ `drivers`, `loads` | grep guesses |
| "Does X depend on Y?" (handshake, backpressure) | ✅ `depends` | manual tracing |
| Syntax / lint diagnostics | the slang-lint skill, or `slang -f files.f` | — |
| Transaction semantics, why, designer intent | ❌ | ✅ always |

**Rule:** use rtlq to *enumerate* (ports, signals, blocks, FSMs, dependencies); read RTL to
*interpret* what the enumerated things mean.

## Setup

```bash
RQ=rtlq
SRC="<rtl dir>"     # or: -f files.f +incdir+<inc>   or: --cmd '<the VCS compile line>'
$RQ tree $SRC       # the tops and every instance under them
```

Sources are files, directories (every `.v`/`.sv` under them), `-f` lists, `+incdir+`,
`+define+`, or a whole compile command (`--cmd`). Names are full hierarchical names
(`foo_arb.u_fifo.wr_ptr`); a name that is unique under a top also works without it. The index is
cached, so the second question costs nothing. Read the `# note:` lines: `slang error(s)` means a
package, include or macro is missing from the sources (statements using it are kept, what it
stands for is unknown), `modules not in the sources` means those instances are empty (signals
wired to them show writer `?`). Add the missing files before trusting a "never written" or a
missing state machine.

## Ports, parameters, hierarchy (Phase 1 §1, §2)

```bash
$RQ tree <top> $SRC              # instance, module, file:line — instances in generate blocks show as g[0].u
$RQ ports <top> $SRC             # port, dir, width, type, connected (the parent's signal), file:line
$RQ params <top> $SRC            # param, value (elaborated), parameter|localparam, file:line
```

`params` gives the *elaborated* value — `localparam int IDX_W = $clog2(DEPTH)` shows `3` — so
parameter-boundary defects (Phase 2 width laws) are checked with real numbers. Width `8x4` is an
unpacked array of 4 elements of 8 bits.

## Signal catalog (Phase 4 Pass 1)

```bash
$RQ signals <inst> $SRC                   # every signal of the instance, its generate blocks included
$RQ signals <inst> --match 'ptr|cnt' $SRC # a subset by name
```

The `writer` column classifies each signal: `ff@posedge clk` (a register), `comb`, `assign`,
`latch`, `init` (only an initial value), `port` (driven only through a port), `multi` (written by
more than one process — a multi-driver candidate), `?` (wired to a module not in the sources),
`-` (never written — a DEAD or tie-off candidate, once no module is missing). Width `?` means
slang could not size the type; read the declaration.

## always blocks, state machines (Phase 1 §4/§6, Phase 4 Pass 2)

```bash
$RQ procs <inst> $SRC     # process file:line, kind, clock, reset, the signals it writes
$RQ fsm <inst> $SRC       # state registers: states, reset state, transition count, closed
$RQ fsm <reg> $SRC        # one machine: from, to, condition, file:line per transition
```

`fsm` finds a state register even when it is not named `state` (a `case` selects on it, or on its
next-state signal, and the case items set it). `closed = no` means some write of the register is
outside the case: read those writes. A `case` that is not a state machine (a decoder, a mux) does
not appear; find those with `grep -n 'case\s*('`.

## Clocks, resets, crossings (Phase 1 clock/reset domains, Phase 2 CDC patterns)

```bash
$RQ clocks $SRC           # each clock traced to its source net, edges, register count, resets
$RQ procs <inst> $SRC     # each process: kind, clock, reset, what it writes
$RQ loads <inst>.<reg> $SRC   # every statement that reads a register, with its process
```

rtlq judges neither crossings nor resets. A register written by a process with no reset (`procs`
reset `-`), or read by a process clocked from another source (`loads`, then that process in
`procs`), is a candidate: read the RTL around it (a two-flop chain, a reset branch) to decide.

## Data flow and dependencies (Phase 3 handshakes, Phase 4 Pass 3f)

```bash
$RQ drivers <inst>.ready $SRC                 # every statement that writes ready, through ports
$RQ loads <inst>.valid $SRC                   # every statement that reads valid
$RQ depends <inst>.ready <inst>.valid $SRC    # does ready depend on valid in the same cycle?
```

`depends` prints the shortest chain of statements by which the first signal reads the second,
following only combinational statements (assign, always_comb, ports). `(none)` with a note means
no such path: the claim "ready is combinational and does not depend on valid" holds. Add
`--through-regs` to follow registers too (a multi-cycle dependency). This is the machine-checkable
half of Pass 3f.

## Beyond rtlq

For a question rtlq has no command for, slang's own JSON dump has every construct:
`slang <sources> --ast-json out.json --ast-json-source-info` (one node per symbol and
statement, with file and line). Constant expressions not held in a parameter: evaluate by hand,
or read the `params` value they are built from.

## Phase mapping

| Ramp-up phase | rtlq output feeds |
|---|---|
| Phase 1 (structural topology) | `tree`, `ports`, `params`, `procs`, `fsm`, `clocks` |
| Phase 2 (patterns) | `clocks`, `procs`, `loads` (synchronizer chains, resets), `fsm` (states, closed or not) |
| Phase 3 (behavior) | `depends`, `drivers`, `loads` for handshake and backpressure claims |
| Phase 4 (audit) | Pass 1 `signals` (COVERED/GAP/DEAD), Pass 2 `procs`, Pass 3f `depends` |
