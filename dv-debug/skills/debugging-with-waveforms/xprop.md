# Playbook: X / Z on data

1. Take time `T` of the first X report. The monitor sampled just before the edge:
   use `@<T>-1ps`.
2. `fsdbq find F <symptom signal> --x` — the first X time overall (X before reset release
   is normal; look for X after reset).
3. `fsdbq xtrace F <DUT-side signal> @<T>-1ps` — it follows the X through drivers and
   prints a `SOURCE` row with file:line. If it ends at `SOURCE?`, the signal is driven
   only from the testbench (a class through a virtual interface): rerun on the DUT-side signal
   (`sigs F tb_top.dut --grep <name>`).
4. Check the `SOURCE` row; its `cause` column often says already (`no-reset`, `tied <const>`,
   `no-driver`, `tb-driven`, `multi-driver`). Which of these is it?
   - register never reset and not yet written (missing reset branch);
   - input port left undriven / floating (Z);
   - array read with an out-of-range or X index;
   - two drivers fighting (`drivers` lists more than one data driver);
   - X coming in from the testbench stimulus.
5. `fsdbq xscan F tb_top.dut @<T>-1ps` lists everything X at that time, oldest first —
   useful when xtrace stops early.
