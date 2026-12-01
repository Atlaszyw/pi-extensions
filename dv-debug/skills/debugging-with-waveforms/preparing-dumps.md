# Preparing a debuggable dump

Use this when the signal you need is not in the FSDB (`fsdbq` exit 2 with no close match)
or `drivers`/`xtrace` exit 3 (no KDB). Re-running is the fix here, not guessing.
Exit 1 is a command written wrong: fix it as stderr's `try:` line says; it does not mean the
signal is missing.

1. Compile with KDB and full debug access:
   `vcs -full64 -sverilog -kdb -lca -debug_access+all ...`
2. Dump everything under the top (or the block you need):
   `initial begin $fsdbDumpfile("novas.fsdb"); $fsdbDumpvars(0, tb_top, "+all"); end`
   `+all` includes memories/MDAs and structs.
3. Long runs: dump only a window with `$fsdbDumpoff` / `$fsdbDumpon`, or dump a subtree.
4. With `+UVM_VERDI_TRACE`, keep the file name `novas.fsdb` — a custom `$fsdbDumpfile`
   name ends up empty because the Verdi UVM hooks already opened `novas.fsdb`.
5. Several assignments in the same time step collapse to the final value in the FSDB;
   a pulse that rises and falls within one timestep is invisible.
6. After the rerun, start again at step 1 of the loop in SKILL.md.
