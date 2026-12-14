# Playbook: assertion / protocol violation

1. From the first assertion failure in run.log take the assertion's full name, `started at`,
   `failed at` and the `Offending` expression (VCS prints `"<file>", <line>: <name>: started at <t>
   failed at <t>`, then `Offending '<expr>'`).
2. Expand the assertion and tabulate its signals in one call:
   `$Q sva $F <name> @<failed> -b <started>-2cyc -e <failed>+1cyc`
   — the `#` lines give its clock, `disable iff` and property (named properties, default clocking
   and default disable included); the table samples every signal it reads on its own clock.
   Check the rule edge by edge (valid must stay high until ready; payload stable while
   valid && !ready; no valid during reset; one request in flight at a time). Name the edge
   where it breaks, the signal that broke it, and which side drives it (DUT or TB).
3. Timeline that offending DUT signal at the failing edge:
   `$Q timeline $F <signal> @<failed>-1ps --clk tb_top.clk | tee $O/tl.tsv`
   If row 0's `produced` is before `started`, the signal never changed for this transaction:
   read row 0's `inputs@produce` for the input that holds it (e.g. `stall_q=1` keeping
   `o_vld` low) and `--follow` that input (tee to `$O/tl2.tsv`).
4. Latency rules (`##N`, `$past(x, N)`): find when the output really came,
   `$Q find $F <out_valid> --eq 1 -b <started>` (first row), and timeline there
   (`@<that time>`). Count the `reg` rows from the row that reads the input valid up to the
   output: that is the real latency. More or fewer than N → the first row (from the input side)
   that the plain N-stage pipeline would not have is the timing divergence; `path` on the output
   lists the alternatives.
5. Confirm it (loop step 4, the last query before fsdbrc): `$Q drivers $F <divergence signal>`,
   `$Q value $F <its reads> @<produced>-1ps | tee -a $O/ev.tsv`, the ±15-line window.
6. If the assertion fires many times, show it is periodic (`changes` on the culprit) —
   same root cause, not many bugs.
