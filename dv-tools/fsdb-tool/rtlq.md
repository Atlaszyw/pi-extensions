# rtlq — RTL questions answered by slang, no simulation

`rtlq` reads RTL with [slang](https://github.com/MikePopoloski/slang) and answers structural
and data-flow questions in one command: the instance tree, ports, resolved parameters, every
signal with its width and how it is written, the processes, drivers and loads, combinational
dependencies, state machines and clock domains. It needs only the `slang` executable
(`FSDBQ_SLANG`, else `slang` on `PATH`, else `~/.local/bin/slang`) and Python 3.6+; no simulator,
no license, no FSDB.

Use it to *enumerate*; read the RTL to *interpret* what the enumerated things mean.

## Call it

```
python3 <dir>/rtlq.py <command> [args] <sources...> [--max N] [--cwd D] [--scope S]
```

`<dir>` is the directory this file is in. **Sources** say what to compile, in any mix:

| Source | Meaning |
|---|---|
| `rtl/` (a directory) | every `.v` `.sv` under it (sorted); each directory holding `.svh`/`.vh` files is also an include directory |
| `a.sv b.v` | those files |
| `-f files.f`, `+incdir+D`, `+define+X=1`, `-y D`, `-v F`, `-timescale=…`, `--top M` | as for VCS or slang |
| `--cmd '<compile command>'` | a whole VCS/xrun/slang command line: its program, `{…}` placeholders and the options slang does not need are dropped |

`--scope tb_top.u_dut` keeps only that part of the design (faster on a big testbench). The
index is cached (`~/.cache/fsdbq/slang`, or `$FSDBQ_CACHE`) until a file slang read, a `-f`
list or the file list changes, so repeated questions cost nothing.

**Names** are full hierarchical names (`top.u_core.busy_q`). A name not found as given is tried
under each top (`u_core.busy_q`), then as the one name ending with it; a `# note:` says what it
resolved to.

**Output** is a header line and tab-separated rows; an empty cell is `-`, no row is `(none)`,
rows past `--max` (default 200, `0` = all) become `... N more`. `file:line` is relative to the
directory rtlq runs in. `# note:` lines come first and say where the answers are incomplete:

- `# note: <N> slang error(s) (first: …)`: something did not compile, usually a package, include
  or macro missing from the sources. Statements that use such a name are kept, but what the name
  stands for is unknown (a missing constant, a type with no width). Add the missing file.
- `# note: <N> instance(s) of modules not in the sources (first: …)`: nothing inside those
  instances is indexed; a signal wired to one of their ports shows writer `?` (it may be driven
  there). Add the module's file.
- `# note: slang cannot apply <options>: …`: an option of the compile command that changes the
  design but that slang does not take (a `-pvalue+` parameter override); parameter values, and
  widths built from them, may differ from the simulation.

**Exit status:** 0 ok; 1 usage (unknown command, missing argument, no sources); 2 a name not in
the design (stderr lists candidates with the same last part); 3 slang not found or no AST.

The examples below run in `dv-tools/fsdb-tool` on its test designs.

## Structure

`tree [INST] [--depth N]` — instances, including those inside generate blocks (`g_lane[0].u`)
and instance arrays (`u_arr[1]`), their module, where they are instantiated. `--depth 1` stops one
instance level below INST (or the tops).

```
$ rtlq tree testdata/slang/rtl
instance	module	file:line
top	top	testdata/slang/rtl/core.sv:50
top.u_core	core	testdata/slang/rtl/core.sv:54
top.u_core.gl[0].u	sub	testdata/slang/rtl/core.sv:45
top.u_core.gl[1].u	sub	testdata/slang/rtl/core.sv:45
top.u_core.u_arr[0]	sub	testdata/slang/rtl/core.sv:47
top.u_core.u_arr[1]	sub	testdata/slang/rtl/core.sv:47
```

`ports INST` — direction, width (`8x4` = unpacked array of 4 elements of 8 bits), type, and what
the parent connects (a constant shows as its value).

```
$ rtlq ports top.u_core testdata/slang/rtl
port	dir	width	type	connected	file:line
clk	in	1	logic	top.clk	testdata/slang/rtl/core.sv:7
rst_n	in	1	logic	top.rst_n	testdata/slang/rtl/core.sv:8
vld	in	1	logic	top.vld	testdata/slang/rtl/core.sv:9
din	in	8	logic[7:0]	top.din	testdata/slang/rtl/core.sv:10
rdy	out	1	logic	top.rdy	testdata/slang/rtl/core.sv:11
cnt	out	4	logic[3:0]	top.cnt	testdata/slang/rtl/core.sv:12
```

`params [INST]` — resolved values (`$clog2` and overrides applied), `parameter` or `localparam`.

```
$ rtlq params top.u_core testdata/slang/rtl
param	value	kind	file:line
W	8	parameter	testdata/slang/rtl/core.sv:6
LW	3	localparam	testdata/slang/rtl/core.sv:6
```

`signals INST [--match RE]` — every signal declared in the instance, its generate blocks
included (`g_lane[0].r`; INST may also be a generate block), with its kind (`in` `out` `inout`
`var` `net`), width (typedefs resolved; `8x4` = unpacked array of 4; `?` when the type cannot be
sized), and **writer**: `ff@<edge> <clock>` (a clocked process), `comb` (always_comb / always @*),
`assign`, `latch`, `init` (only an initial value or initial block), `task`, `port` (driven only
through a port), `multi` (written by more than one process), `?` (wired to a module that is not
in the sources), `-` (never written).

```
$ rtlq signals top.u_core testdata/slang/rtl
signal	kind	width	writer	file:line
clk	in	1	port	testdata/slang/rtl/core.sv:7
rst_n	in	1	port	testdata/slang/rtl/core.sv:8
vld	in	1	port	testdata/slang/rtl/core.sv:9
din	in	8	port	testdata/slang/rtl/core.sv:10
rdy	out	1	assign	testdata/slang/rtl/core.sv:11
cnt	out	4	ff@posedge clk	testdata/slang/rtl/core.sv:12
st_q	var	2	ff@posedge clk	testdata/slang/rtl/core.sv:14
pr	var	8	ff@posedge clk	testdata/slang/rtl/core.sv:15
m	var	8x8	ff@posedge clk	testdata/slang/rtl/core.sv:16
busy_q	var	1	ff@posedge clk	testdata/slang/rtl/core.sv:17
q0	var	4	port	testdata/slang/rtl/core.sv:18
q1	var	4	port	testdata/slang/rtl/core.sv:18
```

`procs INST` — the processes that write the instance's signals: kind, clock, reset, what each writes.

```
$ rtlq procs top.u_core testdata/slang/rtl
process	kind	clock	reset	writes
testdata/slang/rtl/core.sv:20	assign	-	-	rdy
testdata/slang/rtl/core.sv:22	always_ff	posedge clk	rst_n	busy_q,cnt,st_q
testdata/slang/rtl/core.sv:39	always_ff	posedge clk	-	m,pr
```

## Data flow

`drivers SIG` / `loads SIG` — every statement that writes / reads SIG, followed through ports
(columns as in fsdbq). A port row (kind `port`) shows the port's name and, in the last column,
the signal on the other side.

```
$ rtlq drivers top.u_core.busy_q testdata/slang/rtl
signal	kind	file:line	statement	reads
top.u_core.busy_q	data	testdata/slang/rtl/core.sv:24	busy_q <= `CORE_RST_VAL;	-
top.u_core.busy_q	ctrl	testdata/slang/rtl/core.sv:23	if (!rst_n) ...	top.u_core.rst_n
top.u_core.busy_q	data	testdata/slang/rtl/core.sv:28	busy_q <= vld;	top.u_core.vld
```

`depends SIG FROM [--through-regs]` — the shortest chain of statements by which SIG reads FROM.
By default only combinational statements (assign, always_comb, ports) are followed: "does
`ready` depend on `valid` in the same cycle?" is `depends ready valid`. `(none)` with a note
means no such path; `--through-regs` also follows registers.

```
$ rtlq depends top.rdy top.vld testdata/slang/rtl
step	signal	file:line	statement
1	top.rdy	testdata/slang/rtl/core.sv:54	.rdy(top.u_core.rdy)
2	top.u_core.rdy	testdata/slang/rtl/core.sv:20	assign rdy = ~busy_q & vld
3	top.u_core.vld	testdata/slang/rtl/core.sv:54	.vld(top.vld)
```

## State machines and clocks

`fsm [INST]` — state registers (a case selects on the register, or on its next-state signal, and
sets it): the states (case labels and assigned constants), the reset state, the number of
transitions, and `closed` (`yes`: every write is a labelled transition or the reset, all targets
are states — reachability can be judged).

```
$ rtlq fsm testdata/slang/rtl_cdc
register	states	reset	transitions	closed	file:line
top.st_q	S_IDLE,S_RUN,S_END	S_IDLE	4	yes	testdata/slang/rtl_cdc/cdc.sv:18
```

`fsm REG` — one machine's transitions: from, to, the condition inside the case item.

```
$ rtlq fsm top.st_q testdata/slang/rtl_cdc
from	to	cond	file:line
S_IDLE	S_RUN	go	testdata/slang/rtl_cdc/cdc.sv:41
S_RUN	S_END	-	testdata/slang/rtl_cdc/cdc.sv:42
S_END	S_IDLE	-	testdata/slang/rtl_cdc/cdc.sv:43
default	S_IDLE	-	testdata/slang/rtl_cdc/cdc.sv:44
```

`clocks [INST]` — clock domains: each clock traced up through ports, buffers (`assign c = clk;`)
and gates (`clk & en`, an ICG's `clk & en_l`: the one input named like a clock is followed) to its
source, its edges, how many registers it clocks, their resets, the first process.

```
$ rtlq clocks testdata/slang/rtl_cdc
clock	edge	registers	resets	file:line
top.clk_a	posedge	5	top.rst_n	testdata/slang/rtl_cdc/cdc.sv:26
top.clk_b	posedge	7	top.rst_n	testdata/slang/rtl_cdc/cdc.sv:6
```

## What it does not do

It reports what the compiler knows; it does not judge intent (what a signal means, whether an
alignment is right) and runs no checks (crossings, missing resets: dv-vp's scan-rtl has its own). Questions about arbitrary syntax go to `slang --ast-json` directly. With an
FSDB at hand, `fsdbq` answers the same driver questions against the simulated design.
