---
name: debugging-with-waveforms
description: Use when a simulation failed — UVM_ERROR, scoreboard MISMATCH, UVM_FATAL TIMEOUT or hang, X/Z on data, or an assertion (SVA) failure — and an FSDB waveform (novas.fsdb) of that run exists, to locate the RTL root cause file:line from the waveform.
---

# Debugging with waveforms

**REQUIRED SUB-SKILL:** fsdb-tool. This loop runs only `fsdbq`, `grep` and `sed` on THU,
so skip thu-remote-eda (it compiles and simulates).
One heredoc per step, opening with step 1's `cd DIR; Q=…` line.
Tools print facts; you make every decision.

## The loop

1. **Orient** (fill in DIR):
   ```bash
   cat <<'EOS' | ssh THU 'bash -s' 2>&1 | grep -vE "WARNING|store now|need to be upgraded"
   cd DIR; Q=~/Tools/fsdb_tool/fsdbq; F=novas.fsdb; O=~/fsdbq_out/$(basename $PWD); mkdir -p $O
   $Q errors run.log
   wc -l rtl/* tb/*
   $Q scopes $F tb_top | grep -v unnamed
   $Q sigs $F tb_top.dut --depth 0
   EOS
   ```
   Anchor = error row 1 (`time` = T). Symptom = the block-3 `dut_signal`
   its message names. The message picks the playbook (Read from this skill's directory — the folder holding this `SKILL.md`): MISMATCH `mismatch.md`, TIMEOUT/hang
   `hang.md`, X/Z `xprop.md`, SVA `protocol.md`, missing signal or KDB `preparing-dumps.md`.
2. **Timeline:** `$Q path $F <symptom>`; `$Q timeline $F <symptom> @<T-1> --clk tb_top.clk | tee $O/tl.tsv`
3. **Decide at every row**; the row's `note` starts with the decision: `continue`,
   `--follow <sig>` (`timeline … --follow <sig> | tee $O/tl2.tsv`) or `stop`, each
   followed by `: <the inputs@produce value that justifies it>`.
   Stop where inputs are right but output wrong, or `actual_cyc ≠ expected_cyc` where
   no wait is allowed. Same-value writes leave no edge, so a chain can reach an older
   transaction: check seq/tag with `value`.
4. **Confirm:**
   ```bash
   $Q drivers $F <divergence signal>
   $Q value $F <its reads> @<produced-1>
   ```
   The drivers/value lines are your Evidence rows. This block is the last query: after it, run no
   more `timeline`. If they contradict the divergence, or you want one more `--follow`, go back to
   step 3, then end with this block again on the new divergence signal.
5. **View** (one command block, `rc` only; it reads the timelines steps 2-3 tee'd, so run no new `timeline` here):
   ```bash
   $Q rc $F --timeline $O/tl.tsv --clk tb_top.clk --log run.log -o $O/signal.rc --check \
     --group EVIDENCE=<signals you queried that the timeline lacks> \
     --marker <T>:first_error --marker <divergence produced>:divergence \
     --color purple=<handshake signals> --color green=<data> --color yellow=<control> \
     --note '<T>' '<symptom: what the checker saw>' \
     --note '<produced>@<divergence signal>' '<what went wrong there, and why>' \
     --note '<time>@<root-cause signal>' '<the RTL mistake, file:line>'
   ```
   One `--timeline` per tee'd file; if the chain reached the wrong item, its right signals go in
   EVIDENCE. Notes explain the bug to a DE/DV opening the view: 2-5 short English ASCII sentences,
   symptom -> divergence -> RTL mistake, times from this session's output. `--color` names only signals
   in the tee'd timelines or EVIDENCE; to color another, add it to EVIDENCE. Rerun until `unresolved (none)`.

**Source you read** = `sed -n '<line-15>,<line+15>p' <file>` around a line `drivers`/`path`/`errors` printed.

## Report (step 6; fill every slot)

```
Root cause: <one sentence>        Location: <file>:<line>
Timeline (from fsdbq timeline):
| stage | signal | value | produced_ps | expected cyc | actual cyc | note |
| 2 | tb_top.dut.b_q | 7e1 | 175000 | 1 | 1 | --follow tb_top.dut.a_sel: a_sel=1 is wrong; <anomaly> |
Divergence: <full signal name> — inputs <…> right, output <…> wrong (expected <…>)
Evidence (at least 2 rows: step 4's value lines):
| time_ps | signal | observed | expected | from (command) |
Ruled out: <hypothesis> — <the value that disproved it>
Waveform view: <O>/signal.rc   open: verdi -ssf <F> -sswr <rc>   check: <n>/<n> resolved, notes <m>/<m>, or skipped (<reason>) if rc exits 4
```

Every row comes from a command run this session.

## Red flags

| About to… | Instead |
|---|---|
| recompile, re-run, patch RTL | `value` / `sample` |
| `fsdb2vcd` plus a parser | `sample` / `find` |
| `cat -n` every file | the cited window |
