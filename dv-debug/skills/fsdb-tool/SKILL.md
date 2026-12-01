---
name: fsdb-tool
description: Use when you need signal values, transitions, clock-by-clock tables, valid/ready handshake statistics, X/Z sources, or the RTL statement (file:line) that drives a signal, from an FSDB waveform — instead of fsdb2vcd, fsdbreport, or writing a VCD parser.
---

# fsdb-tool (`fsdbq`)

`fsdbq` answers each waveform question in one command, straight from the FSDB —
no `fsdb2vcd`, no VCD parser.

## Call it

One heredoc per step — one ssh call, several answers:

```bash
cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
cd <dir>; Q=~/Tools/fsdb_tool/fsdbq; F=novas.fsdb
$Q value $F tb_top.dut.a tb_top.dut.b @1233999
$Q drivers $F tb_top.dut.a
sed -n '40,70p' rtl/x.sv
EOS
```

This template is complete: `fsdbq` loads its own Verdi environment (`VERDI_HOME`/`NOVAS_HOME`),
so no other setup is needed. Output is TSV with a header. The first call starts a background
server that keeps the Verdi license, FSDB and KDB loaded, so later calls are fast; it exits after
10 idle minutes (`FSDBQ_IDLE=<s>` to change), and `$Q daemon stop` releases the license at once;
`$Q daemon status` shows how long until it exits.
Times print once, as exact FSDB ticks (`info` shows the unit; 1ps under `-timescale=1ns/1ps`),
the same unit as a UVM `@` stamp.
A bare number in a time argument is ticks, so a printed time pastes back as is (`@1233999`);
units also work: `@100ns`, `-b 2us -e 3us`.
Values are hex; an `x` nibble contains X. Signal names are full paths: `tb_top.dut.u_core.pc_q`.

## Question → subcommand

| Question | Command |
|---|---|
| What are the signals called? | `sigs F tb_top.dut --grep pc` |
| Value of signals at time t | `value F sigA sigB @1234ns` |
| When did a signal change? | `changes F sig -b 1us -e 3us` |
| Clock-by-clock table | `sample F --clk tb_top.clk sigA sigB -b 1us -e 2us` |
| Only cycles where a handshake fired | `sample F --clk tb_top.clk --when 'tb_top.dut.v && tb_top.dut.r' sigs...` |
| First time sig == value / has X | `find F sig --eq 1a2b` / `find F sig --x` (`--all` for every hit) |
| Valid/ready throughput, longest stall, stuck at end? | `hs F --clk C --valid V --ready R` |
| Which signals stopped changing first (hang) | `last-activity F tb_top.dut.u_core` |
| Which signals are X at t, oldest first | `xscan F tb_top.dut @t` |
| Which RTL line drives sig (file:line) | `drivers F sig` |
| Which RTL lines read sig | `loads F sig` |
| Which signals drive sig, and how each changed in a window | `fanin F sig -b 1us -e 2us` |
| Follow an X back to its source | `xtrace F sig @t` |
| Errors in run.log, their counts, and the DUT signals they name | `errors run.log` (`--vif`/`--dut` if not `tb_top.vif`/`tb_top.dut`) |
| Static register path upstream of sig (stage = register count) | `path F sig` (`--to SIG` for the count) |
| One chain of the value at t: per stage value, produced, inputs, cycles | `timeline F sig @t --clk C` (`--follow X`, `--stop X`) |
| Verdi signal.rc from timelines, checked in headless Verdi | `rc F --timeline tl.tsv --clk C -o OUT --check` (`--log`, `--group N=s1,s2`, `--marker t:label`, `--note WHERE TEXT`, `--color COLOR=s1,s2`) |

`drivers`/`loads`/`fanin`/`xtrace`/`path`/`timeline` read `simv.daidir/` next to the FSDB. Array elements: `tb_top.dut.u_core.regs[16]`. Bit slices: `tb_top.dut.cnt[3:0]`.

`fanin`: one level only — the reads of sig's driver statements (`role` `data`/`ctrl`), then sig
itself (`target`), every change merged in time order, drivers before sig at the same time; first
row per signal is its value at `-b`. An array read lists its index and every element. To go one
level further, run `fanin` on a driver. For a register, the value written at edge t comes from
the driver rows *before* t, not from driver rows stamped t (those feed the next edge).

`timeline`: `produced` = when that stage's current value was written (its last change at or
before the probe time); `inputs@produce` = the statement's reads just before that edge (`reg`) or
at it (`comb`). It walks **one** chain — by default the input equal to the row's value, else the
latest produced; `--follow X` switches to input X where a stage reads it, `--stop X` ends there.
Value correctness is yours to judge. Same-value writes leave no edge, so a chain may reach an
older transaction with the same value: check seq/tag. `rc --check` prints `resolved a/b` and
exits 5 with the unresolved names, 4 when Verdi could not run (no check: say so).

`rc --note WHERE 'TEXT'` writes a comment into the waveform view. WHERE = `T` (box pointing at T)
or `T1-T2` (box over the range), then `@SIG` (row under that signal), `@GROUP` (group-name prefix:
row at its end) or nothing (top `BUG STORY` group). TEXT: one short ASCII sentence. `--check` adds `notes n/n`.

`rc --color COLOR=s1,s2` colors signals already in the rc: timeline rows and `--group`/`--log` lists.
Any other signal exits 2: add it to a `--group` first. Convention: `purple` =
handshake (valid/ready, req/ack, gnt), `green` = data/payload on the chain, `yellow` = control and
state (FSM state, counters, pointers, flags). Red marks DIVERGENCE and orange the notes: do not use them.

## Timing rule (read this)

`sample` shows the value **just before** each rising edge — what flops and UVM monitors see.
A UVM error stamped `@ 1234000` was sampled just before that edge, so query
`value ... @1233999` (or `sample`), not `@1234000`, which shows the value *after* the edge.

## Common mistakes

| Mistake | Instead |
|---|---|
| `fsdb2vcd`, then a Python parser | one `fsdbq` call per question |
| `cat -n` every RTL file to find a driver | `drivers F sig` → open only that file:line |
| 50 signals over the whole run | `-b/-e` window around the failure; `--max` caps rows (200) |
| Guessing hierarchical names | `sigs F <scope> --grep <name>` first |
| `SOURCE?` / "no driver statements" | that is a TB/interface signal — rerun on the DUT-side port |

Exit codes: 2 = name not found (stderr lists close matches), 3 = no KDB.
