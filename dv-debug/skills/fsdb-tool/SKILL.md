---
name: fsdb-tool
description: Use when you need signal values, transitions, clock-by-clock tables, valid/ready handshake statistics, X/Z sources, or the RTL statement (file:line) that drives a signal, from an FSDB waveform — instead of fsdb2vcd, fsdbreport, or writing a VCD parser.
---

# fsdb-tool (`fsdbq`)

`fsdbq` answers each waveform question in one command, straight from the FSDB —
no `fsdb2vcd`, no VCD parser.

## Call it

Each subcommand is a dv-debug MCP tool: `fsdbq <cmd>` is `fsdb_<cmd>` (`last-activity` is
`fsdb_last_activity`). Its parameters are the command's words: `fsdb`, the names (`signals` list,
or `signal` / `scope`), `at` for `@T`, `begin`/`end` for `-b`/`-e`, every other `--opt` as `opt`
(`clk`, `max`, `bin`, `kdb`, `rel`, `when`, `eq`, …), and `cwd`, the directory relative paths
resolve against. Here `tool k=v` is a call and `[a, b]` a list; independent calls go out together:

```
fsdb_value cwd=<dir> fsdb=novas.fsdb signals=[tb_top.dut.a, tb_top.dut.b] at=1233999ps
fsdb_drivers cwd=<dir> fsdb=novas.fsdb signals=[tb_top.dut.a]
```

The rest of this skill writes each call as its command: `$Q value $F tb_top.dut.a @1234ns` is
`fsdb_value fsdb=novas.fsdb signals=[tb_top.dut.a] at=1234ns`. Without the MCP tools, run the
commands themselves, one shell block per step opening with
`cd <dir>; Q=fsdbq; F=novas.fsdb`.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

`fsdbq` loads its own Verdi environment (`VERDI_HOME`/`NOVAS_HOME`), so no other setup is needed.
Output is TSV with a header. The first call starts a background server that keeps the Verdi
license, the FSDB and the design database loaded, so later calls are fast (covq calls, vcs-coverage-tool, run in the
same server and share that license); it exits after 10 idle minutes
(`FSDBQ_IDLE=<s>` to change). `fsdb_daemon action=stop` (`$Q daemon stop`) releases the license
at once; `action=status` shows how long until it exits.
Every time carries its unit, `2094999ps` (the FSDB's unit; `info` shows it; 1ps under
`-timescale=1ns/1ps`, the same unit as a UVM `@` stamp), and pastes back into an argument as is;
other units also work: `@100ns`, `-b 2us -e 3us`.
Every value carries width and radix: one bit `0`/`1`/`x`/`z`, wider `16'h97d1` (`--bin`: `4'b1101`);
an `x` nibble holds X (`8'h5x`). An enum value carries its literal name, `2'h2(RUN)` (a value that is
not a declared literal, or holds X, shows the number alone); a struct or array is listed by field,
`{a=4'h5,s=2'h3(DONE),b=1}`, `{[0]=8'h11,[1]=8'h22}`. An empty cell is `-`; no rows prints `(none)`,
or `(none in <b>..<e>)` for a window. Read columns by name. file:line is relative when the file is
under your cwd. `sigs` gives a struct's total bit width. Signal names are full paths: `tb_top.dut.u_core.pc_q`.

Time arguments need a unit (`@2094999ps`, `-b 2us`; only `0` may be bare). `@T` (= `--at T`) may
stand anywhere in the command. Terms add up: `@2095000ps-1ps`, `@4165ns+30ns`; `+Ncyc`/`-Ncyc` moves
to the Nth rising edge of `--clk` after/before (`@1925000ps+1cyc --clk tb_top.clk`). A time outside
the dump, or a window that misses it, exits 1; a window running past it is clipped
(`# window clipped to …`). With `@T`, a `-b`/`-e` starting with `+`/`-` is relative to it:
`@T -b -20cyc -e +5cyc`.

`find --eq` and `sample --when` numbers are Verilog literals (`16'h97d1`, `8'd23`, `'b1101`), `0x97d1`
or one digit; `--eq` also takes bare hex with a letter (`97d1`), an enum literal (`RUN`) or a value
exactly as printed. A bare `10` is ambiguous and exits 1. A value holding `'` goes in double
quotes, or the shell breaks: `--eq "16'h97d1"`, `--when "tb_top.dut.cnt == 8'h05"`. `--when` takes
full signal paths, numbers, `== != && || ! ( )` — not `and`/`or`/`not`, and an enum by its number
(`== 2'h2`), not its name.

With `@T`, output starts with `# at <T>` (`clk C` added with `--clk`) and each time column is followed
by `rel`: the rising edges of `--clk` from T (`-9cyc`, `0cyc`, `+3cyc`; an event between two edges
counts to the earlier edge), or without `--clk` the time difference (`-90000ps`, which pastes as
`<T>-90000ps`). `--rel cyc|time|none` chooses. Window commands (`changes` `find` `sample` `fanin`
`hs`) take `@T` for this column only (`# note:` says so unless `-b`/`-e` is relative);
`last-activity` measures from the end of the dump unless `@T` is given.

## Question → subcommand

Every FSDB command takes `--max --bin --clk @T/--at -b -e --rel --kdb`; one it does not use prints
`# note: <cmd> ignores <option>` and changes nothing. `fsdbq <cmd> -h` ends with examples.

| Question | Command |
|---|---|
| What are the signals called? | `sigs F tb_top.dut --grep pc` (substring; `--re` for a regex) |
| Value of signals at time t | `value F sigA sigB @1234ns` |
| When did signals change? | `changes F sigA sigB -b 1us -e 3us` (several: a `signal` column, time order) |
| Clock-by-clock table | `sample F --clk tb_top.clk sigA sigB -b 1us -e 2us` |
| Only cycles where a handshake fired | `sample F --clk tb_top.clk --when 'tb_top.dut.v && tb_top.dut.r' sigs...` |
| First time sig == value / has X | `find F sig --eq "16'h1a2b"` / `find F sig --x` (`--all` for every hit) |
| Valid/ready throughput, longest stall, stuck at end? | `hs F --clk C --valid V --ready R` |
| Which signals stopped changing first (hang) | `last-activity F tb_top.dut.u_core` (`--depth N`, `--recursive` for all levels) |
| Which signals are X at t, oldest first | `xscan F tb_top.dut @T` |
| Which RTL line drives sig (file:line) | `drivers F sig` (several: `drivers F sigA sigB`) |
| Which RTL lines read sig | `loads F sig` |
| Which signals drive sig, and how each changed in a window | `fanin F sig -b 1us -e 2us` |
| Follow an X back to its source, and why it holds X | `xtrace F sig @T` (`--depth N`, default 20); the `cause` column of the SOURCE row: `no-driver`, `tied <const>`, `tb-driven`, `multi-driver`, `no-reset` |
| Errors in run.log, their counts, and the DUT signals they name | `errors run.log` (`--vif`/`--dut` if not `tb_top.vif`/`tb_top.dut`; `\| tee $O/err.tsv` for fsdbrc) |
| Static register path upstream of sig (stage = register count) | `path F sig` (`--to SIG` for the count) |
| One chain of the value at t: per stage value, produced, inputs, cycles | `timeline F sig @T --clk C` (`--follow X`, `--stop X`) |
| An assertion that failed: its clock, disable iff, property and every signal it reads, sampled | `sva F tb_top.a_out_hold @T` (the `id` of an `errors` SVA row, or a unique suffix; window `-8cyc`..`+1cyc`) |
| What a hang is stuck in: state machines, counters, pointers under a scope | `state F tb_top.dut @T` (columns `signal kind last_change rel value`; `kind` `fsm`/`pointer`/`counter`) |
| Verdi signal.rc view of the session | the fsdb-rc skill (`fsdbrc`, no license, no Verdi) |
| Value of a class variable (UVM component member, transaction field) | the fsdb-class-objects skill (`obj_*` tools / `objq`, no license) |

`drivers`/`loads`/`fanin`/`xtrace`/`path`/`timeline` read the design from `simv.daidir/` next to the FSDB
(`--kdb DIR` names another): see "Design database". Array elements: `tb_top.dut.u_core.regs[16]`. Bit slices: `tb_top.dut.cnt[3:0]`.

## Design database

The tracing commands get the RTL statements from slang, not from a Verdi KDB: slang elaborates the
design the `vcs` command in `simv.daidir/vcs_rebuild` compiled, in the compile directory, from that
command's source files, `-f`/`-F` lists, `-y`/`-v` libraries, `+incdir+`, `+define+`, `+libext+`,
`-timescale=` and `-top` (other VCS options are left out). No `-kdb` needed. The index is cached
(`FSDBQ_CACHE`, default `~/.cache/fsdbq`) and rebuilt when the compile or any file slang read changes.

- Notes that say the answer may not match the simulation:
  `# note: <n> source(s) changed after the compile (first: <file>): …` (sources edited since), and
  `# note: <daidir> was compiled after <fsdb> was written: …` (recompiled since the run).
- A name slang does not have (a module it could not elaborate: VHDL, encrypted, not in the compile):
  `# note: <name> is not in slang's index (…)`; with a KDB, that name is answered from the KDB
  (`; using the KDB for it`).
- slang is `FSDBQ_SLANG`, else `slang` on PATH, else `~/.local/bin/slang`. Without slang (or a
  `vcs_rebuild`, or when its index fails) fsdbq uses the KDB, if the compile made one, with
  `# note: slang unavailable (<why>); using the KDB`; with neither it exits 3.
  `FSDBQ_ENGINE=kdb` always uses the KDB, `FSDBQ_ENGINE=slang` never does.
- `FSDBQ_UVM=<dir with uvm_pkg.sv>`, an unencrypted UVM: without it slang cannot expand UVM macros,
  so testbench statements written with them (`` `uvm_error `` in a checker) are missing from `loads`.
  The DUT is not affected.
- Where slang and the KDB differ, on purpose:
  - a branch under a condition that is constant in that instance (`if (LAT == 3)` where `LAT` is 2)
    is left out;
  - the index of a written element (`mem[wr_ptr] <= d`) is a `ctrl` read of that write;
  - no `(null)` rows (case labels, assertion properties);
  - slang also follows interface signals wired to ports (`tb_top.vif.x` into `tb_top.dut.x`) and
    whole memories, where the KDB lists nothing.

`fanin`: one level only — the reads of sig's driver statements (`role` `data`/`ctrl`), then sig
itself (`target`), every change merged in time order, drivers before sig at the same time; first
row per signal is its value at `-b`. An array read lists its index and every element. To go one
level further, run `fanin` on a driver. For a register, the value written at edge t comes from
the driver rows *before* t, not from driver rows stamped t (those feed the next edge).

`--clk` may be left out of `timeline`, `sample` and `hs`: fsdbq takes the clock of the signal's register
(of the nearest register upstream for logic) from the design and says so,
`# note: --clk <clk> (the clock of <register>)`; without a design (or with the KDB) it
stays a usage error. A name that is not in the FSDB (exit 2) gets
`# note: <name> is in the design but not in the FSDB …` (not dumped) or
`# note: <name> is a parameter: <value>`. `sva`, `state` and the `cause` column need slang's
index (with `FSDBQ_ENGINE=kdb`, `sva`/`state` exit 3 and `cause` is `-`).

No FSDB yet, only RTL? `rtlq` (MCP `rtl_*`; reference `$DV_TOOLS/fsdb-tool/rtlq.md`) asks
slang the same driver/load questions, plus the instance tree, ports, parameters, signal widths,
state machines, clock domains, crossings and registers without a reset, from RTL files, a
directory, a filelist or a compile command.

`timeline`: `produced` = when that stage's current value was written (its last change at or
before the probe time); `produced_rel` = cycles from @T to that write; `inputs@produce` = the
statement's reads just before that edge (`reg`) or at it (`comb`). It walks **one** chain — by default the input equal to the row's value, else the
latest produced; `--follow X` switches to input X where a stage reads it, `--stop X` ends there.
`--follow`/`--stop` names must exist (exit 2); a `--follow` no stage reads prints a `# note:`.
Value correctness is yours to judge. Same-value writes leave no edge, so a chain may reach an
older transaction with the same value: check seq/tag. `loc` = file:line of the stage's data
statement(s); the first lines `# fsdb …` and `# at … period …` are what fsdbrc reads.

## Timing rule (read this)

`sample` shows the value **just before** each rising edge — what flops and UVM monitors see.
A UVM error stamped `@ 1234000` was sampled just before that edge, so query
`value ... @1234000ps-1ps` (or `sample`), not `@1234000ps`, which shows the value *after* the edge.

## Common mistakes

| Mistake | Instead |
|---|---|
| `fsdb2vcd`, then a Python parser | one `fsdbq` call per question |
| `cat -n` every RTL file to find a driver | `drivers F sig` → open only that file:line |
| 50 signals over the whole run | `-b/-e` window around the failure; `--max` caps rows (200) |
| Guessing hierarchical names | `sigs F <scope> --grep <name>` first |
| `SOURCE?` / "no driver statements" | the signal is driven only from the testbench (a class through a virtual interface) — rerun on the DUT-side signal |

## Exit codes

| Exit | Meaning | Do next |
|---|---|---|
| 0 | ok, also when nothing matched | use the output |
| 1 | the command is written wrong | fix it as stderr says; a `try:` line is the corrected command, run it as printed |
| 2 | a name is not in the FSDB | use a `did you mean:` name; none close: the signal was not dumped (debugging-with-waveforms `preparing-dumps.md`) |
| 3 | no design database (slang and the KDB both unavailable) | `preparing-dumps.md` |
| 4 | license, FSDB file or tool failure | retry once; still failing: report it, do not change the command |

stderr starts with `fsdbq <cmd>: error:`; `try:` lines are complete corrected commands.
Through the MCP tools a failed call's result starts with `exit N`, then that stderr; a `try:`
line is still written as a command: call its tool with its words as parameters.
Hints that change how to read a result come on stdout as `# note:` lines before the header;
lines starting with `#` are comments.
