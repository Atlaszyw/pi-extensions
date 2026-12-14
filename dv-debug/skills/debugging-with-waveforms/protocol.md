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
3. Walk that offending DUT signal back from the failing edge (loop step 2):
   `$Q drivers $F <signal>` and `$Q fanin $F <signal> -b <started>-2cyc -e <failed>-1ps --clk tb_top.clk`.
   If its last change is before `started`, it never changed for this transaction: the reads'
   values show the input that holds it (e.g. `stall_q=1` keeping `o_vld` low); follow that input.
4. Latency rules (`##N`, `$past(x, N)`): find when the output really came,
   `$Q find $F <out_valid> --eq 1 -b <started>` (first row). `$Q path $F <out_valid>` lists the
   register stages from the input; `$Q sample $F --clk tb_top.clk <in_valid> <the stage valids> <out_valid> -b <started>-1cyc -e <that time>`
   shows the edge each stage took it. More or fewer edges than N → the first stage (from the input
   side) that the plain N-stage pipeline would not have is the timing divergence.
5. Confirm it (loop step 4, the last query before fsdbrc): `$Q drivers $F <divergence signal>`,
   `$Q value $F <its reads> @<produced>-1ps | tee -a $O/ev.tsv`, the ±15-line window.
6. If the assertion fires many times, show it is periodic (`changes` on the culprit) —
   same root cause, not many bugs.
