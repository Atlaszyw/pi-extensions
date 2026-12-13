# Playbook: TIMEOUT / hang / no progress

`errors` maps no signal for a TIMEOUT: find the stuck interface first, then timeline it.

1. Note from the `errors` row how far it got (e.g. `sent=40 received=25`).
2. Find who stopped, in one command block:
   `$Q last-activity $F tb_top.dut` (add `--recursive` for sub-blocks) — signals that stopped
   changing early sit at the top; and for every valid/ready pair in the `sigs` map
   `$Q hs $F --clk tb_top.clk --valid <v> --ready <r> @<T>`.
   Stuck interface = `pending_at_end 1` with a huge `longest_stall_cycles`, or the output whose
   `last_transfer` is long before T. Stall begin = that `longest_stall_begin` / `last_transfer`.
3. Symptom = that interface's valid (or ready). Timeline it one clock after the stall begins:
   `$Q timeline $F <valid> @<stall_begin>+1cyc --clk tb_top.clk | tee $O/tl.tsv`
   Row 0's `inputs@produce` shows what holds it (e.g. `issue_q=2'h2,txn_vld[2]=0`). Decide which
   input should have released it — a pointer, slot index or count that points at the wrong
   place, a flag never set — and `--follow` that input (tee to `$O/tl2.tsv`). A row with
   `held N` that never ends is the stage that stopped.
4. Read the stuck state right after the stall begins:
   `$Q state $F tb_top.dut @<stall_begin>+3cyc --clk tb_top.clk` lists the state machines, counters
   and pointers with their values (and when each last changed). It knows a state machine by a case
   on the register (or on its next-state signal), a counter by `x <= x ± …`, a pointer by a counter
   used as an index: a counter written as `cnt_q <= cnt_d`, full/empty/credit flags and FIFO levels
   kept elsewhere are not listed, so add `value` for those.
   Look for an impossible combination (full and empty both 1, a pointer frozen, a counter that
   disagrees with the pointers, a credit count stuck at 0 with nothing in flight).
5. Divergence = the row whose inputs are consistent but whose output keeps the interface blocked.
   Confirm it (loop step 4, the last query before fsdbrc): `$Q drivers $F <signal>`, `$Q value $F <its reads> @<t>-1ps | tee -a $O/ev.tsv`,
   `$Q changes $F <signal>` around the stall to see the cycle it first went wrong.
6. Watch for cycles: A waits for B while B waits for A — report both edges.
