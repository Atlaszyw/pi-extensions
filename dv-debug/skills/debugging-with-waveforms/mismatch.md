# Playbook: scoreboard MISMATCH / wrong data

1. From the first error in run.log take its time T and the item number, expected and actual
   values its message prints (e.g. `MISMATCH output #10 exp=e7d5 got=b280`). XOR exp and got: the
   differing bits tell you which byte/field is wrong. Symptom = the DUT output the checker compared
   (e.g. `tb_top.dut.out_data`).
2. Walk the wrong value back (loop step 2): `$Q path $F tb_top.dut.out_data` for the stages, then
   from S = the symptom at t = `<T>-1ps`, per stage `$Q drivers $F <S>` and
   `$Q fanin $F <S> -b <t>-10cyc -e <t> --clk tb_top.clk`: S's last change is when it got the value
   (`produced`), the reads' values just before that edge are its inputs. Stages that carry the
   same value are stores and forwards (FIFO, lane, ROB): the value travelled unchanged — continue
   to the stage that wrote it.
3. Stop at the first stage whose statement **computes** the value (transform, LUT, mux, arithmetic)
   and judge it against the reference: the checker file:line on the error line shows how `exp`
   is formed — read that window and apply it to the stage's inputs.
   - inputs right, output wrong → that stage is the divergence; stop.
   - one input is already wrong → follow it: it is the next S, at its own `produced`; judge again.
   - a stage that reads no data, only a selector (e.g. `addr=9'h1f3` for a table case entry): open
     that entry, `grep -n "'h<addr>:" <file>`, and compare it to the reference table.
   - the waveform input ≠ what the scoreboard assumed → TB/monitor problem (read the checker line).
4. **Same-value check.** FSDB stores changes only, so a stage's last change can belong to an older
   transaction with the same value. Suspect it when a stage's `produced` is earlier than this item
   could have reached that stage, or its seq/tag disagrees: `$Q value $F <seq/tag of that stage> @<produced>`.
   Then use step 5 for that stage.
5. **When the last change misleads.** Pipelines, FIFOs and reorder buffers delay data, so never
   sample every stage at T. For each stage register `path`/`drivers` printed:
   `$Q find $F <stage reg> --eq "<value>" --all -e <t of the stage after it> @<T> --clk tb_top.clk` → the last row is
   when that stage produced it; then `$Q value $F <the reads drivers lists> @<t>-1ps`.
   If `--eq` never hits, the value was formed there from parts: `sample` that stage's inputs
   and output over the clocks before.
6. Confirm the divergence (loop step 4, the last query before fsdbrc): `$Q drivers $F <signal>`,
   `$Q value $F <its reads> @<produced>-1ps | tee -a $O/ev.tsv`, and the ±15-line window of its `file:line`.
