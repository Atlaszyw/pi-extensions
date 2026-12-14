# Playbook: TIMEOUT / hang / no progress

A TIMEOUT names no signal: find the stuck interface first, then walk it back.

1. Note from the TIMEOUT line in run.log how far it got (e.g. `sent=40 received=25`).
2. Find who stopped:
   `$Q last-activity $F tb_top.dut` (add `--recursive` for sub-blocks) — signals that stopped
   changing early sit at the top, each with its `last_change` and its value at the end.
   Stuck interface = a valid/ready pair from the `sigs` map whose valid ends at 1 and its ready
   at 0, or an output valid that stopped changing long before T. Stall begin = the later
   `last_change` of the pair. To see the cycles it waited:
   `$Q sample $F --clk tb_top.clk --when '<v> && !<r>' <v> <r> @<T>`.
3. Symptom = that interface's valid (or ready). Walk it back from the stall (loop step 2):
   `$Q drivers $F <valid>` and `$Q fanin $F <valid> -b <stall_begin>-5cyc -e <stall_begin>+3cyc --clk tb_top.clk`.
   The reads' values show what holds it (e.g. `issue_q=2'h2`, `txn_vld[2]=0`). Decide which
   input should have released it — a pointer, slot index or count that points at the wrong
   place, a flag never set — and follow that input. A stage whose value never changes again
   after the stall begins is the one that stopped.
4. Read the stuck state right after the stall begins: pick the stuck block's state registers,
   counters, pointers and full/empty/credit flags from its RTL and `$Q sigs $F <block>`, then
   `$Q value $F <them> @<stall_begin>+3cyc --clk tb_top.clk`; `$Q last-activity $F <block>` says
   when each last changed.
   Look for an impossible combination (full and empty both 1, a pointer frozen, a counter that
   disagrees with the pointers, a credit count stuck at 0 with nothing in flight).
5. Divergence = the stage whose inputs are consistent but whose output keeps the interface blocked.
   Confirm it (loop step 4, the last query before fsdbrc): `$Q drivers $F <signal>`, `$Q value $F <its reads> @<t>-1ps | tee -a $O/ev.tsv`,
   `$Q changes $F <signal>` around the stall to see the cycle it first went wrong.
6. Watch for cycles: A waits for B while B waits for A — report both edges.
