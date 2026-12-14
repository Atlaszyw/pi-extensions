---
name: debugging-with-waveforms
description: Use when a simulation failed — UVM_ERROR, scoreboard MISMATCH, UVM_FATAL TIMEOUT or hang, X/Z on data, or an assertion (SVA) failure — and an FSDB waveform (novas.fsdb) of that run exists, to locate the RTL root cause file:line from the waveform.
---

# Debugging with waveforms

**REQUIRED SUB-SKILL:** fsdb-tool, fsdb-rc. This loop only queries the waveform (dv-tools MCP
tools `fsdb_*`), reads RTL with `grep`/`sed` and writes a view (`fsdb_rc`); it never compiles or
simulates. Every `fsdb_*` call below also takes the parameters `cwd` (DIR, which holds the FSDB,
run.log and simv.daidir) and `fsdb` (`novas.fsdb`); independent calls of a step go out together. The playbooks write
calls as commands (`$Q timeline $F …`): each is the tool `fsdb_<cmd>` with those words as
parameters (fsdb-tool, "Call it"). Tools print facts; you make every decision.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

Without the MCP tools, run each call as its command, one shell block per step opening with
`cd DIR; Q=fsdbq; R=fsdbrc; F=novas.fsdb; O=~/fsdbq_out/$(basename $PWD); mkdir -p $O`,
and keep what step 5 reads: each `timeline … | tee $O/tl.tsv`
(`tl2.tsv`, …), each `value … | tee -a $O/ev.tsv`; step 5 is then
`$R --timeline $O/tl.tsv --seen $O/ev.tsv -o $O/signal.rc` plus the options below.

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
   to every window tool (`timeline` and `sample` find the clock themselves when it is left out) (`fsdb_changes`, `fsdb_find`, `fsdb_sample`, `fsdb_fanin`): its `rel`
   column says how many cycles before the error each row is. Symptom = the DUT signal the message
   is about: the checker line shows which interface signal it compared; find its DUT side with
   `fsdb_sigs` (`grep=<name>`) and read it with `fsdb_value signals=[<symptom>] at=<T>-1ps`.
   The message picks the playbook (Read from this skill's directory — the folder
   holding this `SKILL.md`): MISMATCH `mismatch.md`, TIMEOUT/hang `hang.md`, X/Z `xprop.md`,
   SVA `protocol.md`, missing signal or no design database `preparing-dumps.md`.
2. **Timeline:** `fsdb_path signal=<symptom>`; `fsdb_timeline signal=<symptom> at=<T>-1ps clk=tb_top.clk`
3. **Decide at every row**; the row's `note` starts with the decision: `continue`,
   `--follow <sig>` (`fsdb_timeline … follow=[<sig>]`) or `stop`, each
   followed by `: <the inputs@produce value that justifies it>`.
   Stop where inputs are right but output wrong, or `actual_cyc ≠ expected_cyc` where
   no wait is allowed. Same-value writes leave no edge, so a chain can reach an older
   transaction: check seq/tag with `fsdb_value`.
4. **Confirm:**
   ```
   fsdb_drivers signals=[<divergence signal>]
   fsdb_value signals=[<its reads>] at=<produced>-1ps
   ```
   The drivers/value lines are your Evidence rows; EVIDENCE signals in step 5 must be ones an
   `fsdb_value` here queried. This block is the last query: after it, run no
   more `fsdb_timeline`. If they contradict the divergence, or you want one more `follow`, go back to
   step 3, then end with this block again on the new divergence signal.
5. **View** (one `fsdb_rc` call, nothing else; it reads the timelines and values this
   session saved from DIR, so run no new `fsdb_timeline` here):
   ```
   fsdb_rc cwd=DIR group=[ERROR=<the signals the first error is about>, EVIDENCE=<signals you queried that the timeline lacks>] marker=[<T>:first_error, <divergence produced>:divergence] color=[purple=<handshake signals>, green=<data>, yellow=<control>] note=[{where: <T>, text: <symptom: what the checker saw>}, {where: <produced>@<divergence signal>, text: <what went wrong there, and why>}, {where: <time>@<root-cause signal>, text: <the RTL mistake, file:line>}]
   ```
   Its first line names the saved inputs it used; if the chain reached the wrong item, its right
   signals go in EVIDENCE. Notes explain the bug to a DE/DV opening the view: 2-5 short English
   ASCII sentences, symptom -> divergence -> RTL mistake, times from this session's output. `color`
   names only signals in the timelines or EVIDENCE; to color another, add it to EVIDENCE. A note
   range is `T1..T2`. Rerun until `unverified (none)`.

**Source you read** = `sed -n '<line-15>,<line+15>p' <file>` around a line `drivers`/`path` printed or run.log names.

## Report (step 6; fill every slot)

```
Root cause: <one sentence>        Location: <file>:<line>
Timeline (from fsdb_timeline):
| stage | signal | value | produced | expected cyc | actual cyc | note |
| 2 | tb_top.dut.b_q | 12'h7e1 | 175000ps | 1 | 1 | --follow tb_top.dut.a_sel: a_sel=1 is wrong; <anomaly> |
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
