# Playbook: scoreboard MISMATCH / wrong data

1. From the first error in run.log take its time T and the item number, expected and actual
   values its message prints (e.g. `MISMATCH output #10 exp=e7d5 got=b280`). XOR exp and got: the
   differing bits tell you which byte/field is wrong. Symptom = the DUT output the checker compared
   (e.g. `tb_top.dut.out_data`).
2. Timeline the wrong value (loop step 2):
   `$Q timeline $F tb_top.dut.out_data @<T>-1ps --clk tb_top.clk | tee $O/tl.tsv`
   Each row is the stage that produced this value, upstream to a `src` leaf. Rows that carry the
   same value are stores and forwards (FIFO, lane, ROB): the value travelled unchanged — continue.
3. Stop at the first row whose statement **computes** the value (transform, LUT, mux, arithmetic)
   and judge it against the reference: the checker file:line on the error line shows how `exp`
   is formed — read that window and apply it to the row's `inputs@produce`.
   - inputs right, output wrong → that row is the divergence; stop.
   - one input in `inputs@produce` is already wrong and the chain took another one →
     `--follow <that input>` (tee to `$O/tl2.tsv`) and judge again.
   - `src` row with a selector value (e.g. `addr=9'h1f3` for a table case entry): open that entry,
     `grep -n "'h<addr>:" <file>`, and compare it to the reference table.
   - the waveform input ≠ what the scoreboard assumed → TB/monitor problem (read the checker line).
4. **Same-value check.** FSDB stores changes only, so a chain can land on an older transaction
   with the same value. Suspect it when a row's `produced` is earlier than this item could have
   reached that stage, or its seq/tag disagrees: `$Q value $F <seq/tag of that stage> @<produced>`.
   Then use step 5 for that stage.
5. **Fallback — follow the value by hand.** Pipelines, FIFOs and reorder buffers delay data, so
   never sample every stage at T. For each stage register `path`/`drivers` printed:
   `$Q find $F <stage reg> --eq "<value>" --all -e <t of the stage after it> @<T> --clk tb_top.clk` → the last row is
   when that stage produced it; then `$Q value $F <the reads drivers lists> @<t>-1ps`.
   If `--eq` never hits, the value was formed there from parts: `sample` that stage's inputs
   and output over the clocks before.
6. Confirm the divergence row (loop step 4, the last query before fsdbrc): `$Q drivers $F <signal>`,
   `$Q value $F <its reads> @<produced>-1ps | tee -a $O/ev.tsv`, and the ±15-line window of its `file:line`.
