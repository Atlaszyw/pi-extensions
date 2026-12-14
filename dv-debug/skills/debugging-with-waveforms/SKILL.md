---
name: debugging-with-waveforms
description: Use when a simulation failed — UVM_ERROR, scoreboard MISMATCH, UVM_FATAL TIMEOUT or hang, X/Z on data, or an assertion (SVA) failure — and an FSDB waveform (novas.fsdb) of that run exists, to locate the RTL root cause file:line from the waveform.
---

# Debugging with waveforms

**REQUIRED SUB-SKILL:** fsdb-tool, fsdb-rc. This loop only queries the waveform (dv-tools MCP
tools `fsdb_*`), reads RTL with `grep`/`sed` and writes a view (`fsdb_rc`); it never compiles or
simulates. Every `fsdb_*` call below also takes the parameters `cwd` (DIR, which holds the FSDB,
run.log and simv.daidir) and `fsdb` (`novas.fsdb`); independent calls of a step go out together. The playbooks write
calls as commands (`$Q fanin $F …`): each is the tool `fsdb_<cmd>` with those words as
parameters (fsdb-tool, "Call it"). Tools print facts; you make every decision.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

Without the MCP tools, run each call as its command, one shell block per step opening with
`cd DIR; Q=fsdbq; R=fsdbrc; F=novas.fsdb; O=~/fsdbq_out/$(basename $PWD); mkdir -p $O`,
and keep what step 5 reads: each `value …`, `sample …` and `changes …` `| tee -a $O/ev.tsv`;
step 5 is then `$R --seen $O/ev.tsv -o $O/signal.rc` plus the options below.

## The loop

1. **Orient** (fill in DIR): in DIR, `grep -nE 'UVM_(ERROR|FATAL)|Offending' run.log | head` and
   read the lines around the first hit (`sed -n '<n-2>,<n+6>p' run.log`): its time, its message and
   the checker's file:line. Then
   ```
   fsdb_info
   fsdb_scopes scope=tb_top
   fsdb_sigs scope=tb_top.dut depth=0
   ```
   and `wc -l rtl/* tb/*` in DIR. Anchor = that first error's time T, written with a unit (a bare
   log time is in the unit `$timeformat` or the timescale sets, usually ps; `fsdb_info` gives the
   FSDB's). Pass `at=<T> clk=tb_top.clk`
   to every window tool (`sample` finds the clock itself when it is left out) (`fsdb_changes`, `fsdb_find`, `fsdb_sample`, `fsdb_fanin`): its `rel`
   column says how many cycles before the error each row is. Symptom = the DUT signal the message
   is about: the checker line shows which interface signal it compared; find its DUT side with
   `fsdb_sigs` (`grep=<name>`) and read it with `fsdb_value signals=[<symptom>] at=<T>-1ps`.
   The message picks the playbook (Read from this skill's directory — the folder
   holding this `SKILL.md`): MISMATCH `mismatch.md`, TIMEOUT/hang `hang.md`, X/Z `xprop.md`,
   SVA `protocol.md`, missing signal or no design database `preparing-dumps.md`.
2. **Walk back**, one stage at a time, from the symptom at `<T>-1ps`. `fsdb_path signal=<symptom>`
   lists what is upstream (stage = registers from the symptom). For the stage signal S at time t:
   ```
   fsdb_drivers signals=[<S>]
   fsdb_fanin signal=<S> begin=<t>-10cyc end=<t> clk=tb_top.clk
   ```
   `drivers` gives the statement and what it reads; `fanin` every change of S and of those reads in
   the window, in time order. S's last change at or before t is when it got its value (`produced`);
   its inputs are the reads' values just before that edge (a register) or at it (logic). Widen
   `begin` when S did not change in the window.
3. **Decide at every stage**, and note it: `continue` (the value passed through unchanged: a FIFO,
   lane, ROB), `follow <input>` (one input already holds the wrong value: it is the next S, at its
   `produced`) or `stop` (inputs right, output wrong: the divergence), each with the value that
   justifies it. A wait where the design allows none (more edges between input and output than
   its registers) is a divergence too. Same-value writes leave no edge, so a stage's last change
   can belong to an older transaction: check seq/tag with `fsdb_value`.
4. **Confirm:**
   ```
   fsdb_drivers signals=[<divergence signal>]
   fsdb_value signals=[<its reads>] at=<produced>-1ps clk=tb_top.clk
   ```
   The drivers/value lines are your Evidence rows. Read every signal step 5 shows with
   `fsdb_value` (the stages you walked, the error's signals, the evidence): `fsdb_rc` knows a
   name, and its width, only from those outputs. If they contradict the divergence, go back to
   step 3, then end with this block again on the new divergence signal.
5. **View** (one `fsdb_rc` call, nothing else; it reads the value/sample/changes outputs this
   session saved from DIR):
   ```
   fsdb_rc cwd=DIR group=[ERROR=<the signals the first error is about>, CHAIN=<the stage signals you walked, symptom first>, DIVERGENCE=<the divergence signal and its reads>, EVIDENCE=<other signals you queried>] marker=[<T>:first_error, <divergence produced>:divergence] color=[red=<divergence signal>, purple=<handshake signals>, green=<data>, yellow=<control>] note=[{where: <T>, text: <symptom: what the checker saw>}, {where: <produced>@<divergence signal>, text: <what went wrong there, and why>}, {where: <time>@<root-cause signal>, text: <the RTL mistake, file:line>}]
   ```
   Its first line names the saved inputs it used. Notes explain the bug to a DE/DV opening the
   view: 2-5 short English ASCII sentences, symptom -> divergence -> RTL mistake, times from this
   session's output. `color` names only signals in a group. A note range is `T1..T2`. Rerun until
   `unverified (none)`.

**Source you read** = `sed -n '<line-15>,<line+15>p' <file>` around a line `drivers`/`path` printed or run.log names.

## Report (step 6; fill every slot)

```
Root cause: <one sentence>        Location: <file>:<line>
Chain (the stages you walked, from fsdb_fanin/fsdb_value):
| stage | signal | value | produced | inputs then | decision |
| 2 | tb_top.dut.b_q | 12'h7e1 | 175000ps | a_sel=1, a=12'h7e1 | follow tb_top.dut.a_sel: a_sel=1 is wrong |
Divergence: <full signal name> — inputs <…> right, output <…> wrong (expected <…>)
Evidence (at least 2 rows: step 4's value lines):
| time | signal | observed | expected | from (call) |
Ruled out: <hypothesis> — <the value that disproved it>
Waveform view: <the rc fsdb_rc wrote>   open: verdi -ssf <F> -sswr <rc>   unverified: <fsdb_rc's unverified line>
```

Every row comes from a call made this session.

## Red flags

| About to… | Instead |
|---|---|
| recompile, re-run, patch RTL | `fsdb_value` / `fsdb_sample` |
| `fsdb2vcd` plus a parser | `fsdb_sample` / `fsdb_find` |
| `cat -n` every file | the cited window |
