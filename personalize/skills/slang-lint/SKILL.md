---
name: slang-lint
description: Use when checking SystemVerilog/Verilog RTL or a UVM testbench with slang — a lint or compile check before VCS/Xcelium, reusing a VCS filelist (`-f files.f`), or making sense of slang errors such as `unknown command line argument '-sverilog'`, `command file 'ull64'`, `unknown system name '$fsdbDumpvars'`, `unknown macro or compiler directive`, `design element does not have a time scale defined`, `unknown package 'uvm_pkg'`, or hundreds of errors inside `snps_macros.svp`.
---

# slang lint and compile check

slang is a full SystemVerilog front end: an elaboration with `--top` is a compile check as strict as
VCS's, finished in seconds, without a license. The work is to make slang see the same design the
simulator sees (files, defines, include dirs, compilation unit, timescale, UVM); then every error that
is left is a code problem.

## The command

Run it on the machine that holds the sources, from the directory the simulator compiles in (the
Makefile's directory): `-f` resolves the filelist's relative paths against the current directory, `-F`
against the filelist's own directory.

```bash
cd <dir where vcs runs>
S=<this skill's directory>          # holds vcs-compat.f; on another machine, copy that file there
UVM=<unencrypted UVM src dir>       # UVM testbenches only, see "UVM"
slang -f $S/vcs-compat.f -f files.f \
      +incdir+$UVM $UVM/uvm_pkg.sv \
      --single-unit --top tb_top --error-limit 0
```

- **`vcs-compat.f`**: holds `--cmd-ignore` rules for common VCS-only options. It must come **before** the
  VCS filelist, so that the filelist can be reused unchanged. Never retype a filelist by hand: a real one
  nests further `-f` files and has hundreds of entries.
- **The Makefile's vcs line**: copy exactly these from it onto the slang command: `+define+`,
  `+incdir+`, `-timescale=`, `-top`, further `-f` files. Leave the simulator-only options out: their
  arguments are not always counted right, and in `-P novas.tab pli.a` slang would read `pli.a` as a source
  file.
- **`` `ifdef `` configurations**: slang checks only the branches the defines select. To cover another
  configuration, rerun with that define set.
- **Options slang already understands**: `+incdir+ +define+ -y -v +libext+ -f -F -timescale= -top -j`.
  They need no rule.
- **`--single-unit`**: VCS compiles all files as one compilation unit, so a macro defined in one file is
  visible in the files after it. slang compiles each file separately unless this option is given.
- **`--top <tb top>`**: the top from the Makefile (`-top`) or the testbench module.
- **Exit code**: `0` = no errors (warnings do not fail the run), `1` = errors.
- **Scope of the check**: slang skips the VCS options; it does not check them. A clean slang run says
  the code compiles, not that the VCS build script works.

## Make it environment-clean, then read the code errors

Run the command, then sort every error with this table. The fix for an environment error goes on the
command line, never into the source. Rerun after each fix: environment errors hide code errors. A file
that does not parse can swallow the modules after it, and errors in them never show up.

| slang says | Cause | Fix |
|---|---|---|
| `unknown command line argument '-X'` | VCS option not in `vcs-compat.f` | add `--cmd-ignore -X,N` before `-f files.f`; N = words the option consumes. Tokens `+name=value` and `-name+value` need the exact full token |
| `command file 'ull64'` (or `'gp'`, `'FLAGS'`) | `-full64`/`-fgp`/`-CFLAGS` parsed as slang's `-f`/`-C` | covered by `vcs-compat.f`; same cure for others |
| `unknown macro or compiler directive` | macro from another file, or `+define` given in the Makefile | `--single-unit`; copy the Makefile's defines |
| `'x.svh': No such file or directory` | include dir missing, or wrong cwd | run from the VCS directory; add `+incdir+` |
| `unknown package 'uvm_pkg'`, `uvm_macros.svh` not found | VCS supplies UVM through `-ntb_opts` | add the UVM source (see "UVM") |
| `` `protected `` errors, garbage module names in `.svp`/`.svh` | encrypted vendor file | UVM: use an unencrypted copy. Encrypted IP: drop it with `--exclude-ext vp` (extension without the dot), written **before** `-f files.f`; it only filters files listed after it. If the extension is shared with real sources, use a filtered copy of that filelist, kept outside the project. Then add `--ignore-unknown-modules` and list the IP as not checked |
| `'tb' is not a valid top-level module`, `no top-level modules found` | wrong `--top`, or an unparsable (encrypted) file swallowed the modules after it | fix the parse errors first; check the name against the Makefile's `-top` |
| `unknown system name '$fsdb…'` (or another vendor task) | Verdi/VCS PLI task | check that every such error names a vendor task, then add `-Wno-unknown-sys-name` |
| `design element does not have a time scale defined but others in the design do` | the simulator sets a default timescale | `--timescale` with the simulator's value |
| `unknown module 'X'` | a `-y`/`-v` library or file is missing | add it; use `--ignore-unknown-modules` only for a true black box, and report it |
| `too many errors emitted` | usually one environment error repeated | fix the environment error first |

Keep the code under test intact. `-U DUMP_FSDB` (undefining the macro around `$fsdbDumpvars`) removes
that block from the check. `--define-system-task` does not work for `$fsdbDumpvars(0, top)` either,
because slang cannot take a scope as an argument. `-Wno-unknown-sys-name` is the right tool.

What remains is code: `multiple-always-assigns`, `could not resolve hierarchical path name`, a wrong port,
a wrong type.

Some slang errors are LRM rules that VCS only warns about (out-of-range index, …). To know whether VCS
would stop on an error, rerun once with `--compat vcs`:
- **Gone under `--compat vcs`**: VCS compiles past it. It does not block the VCS build, but it is not
  harmless either: an out-of-range index still reads X. Judge each one on its merits.
- **Still there**: VCS stops on it too.

## Turn on warnings

The default warning set is minimal. After the run is environment-clean, rerun with every warning on and
the third-party code silenced:

```bash
      -Weverything --suppress-warnings "$UVM/..." --suppress-macro-warnings "$UVM/..."
```

- **Which warnings matter**: with UVM silenced, the project's own warnings are few. Read these first:
  - `partially-undriven-port`, `undriven-*`, `unused-but-set-*`: a half-connected output, or a signal
    nobody reads.
  - `port-width-trunc`, `width-trunc` on design signals.

  Shadowing, `$urandom` truncation and naming rank low. If the own code floods, drop to
  `-Wextra -Wunused`; that misses `partially-undriven-port`.
- **Suppression patterns**: they are paths like the file arguments, absolute or relative to the current
  directory. `...` matches any depth. `**` is not a slang wildcard, so `**/*` and `**/uvm/...` leak.
  Quote the pattern, or the shell expands it first. List several with commas (UVM, vendor IP).
- **Gating a CI run**: use `-Wextra -Werror` (or `-Werror=<name>`). `-Weverything` grows with every
  slang release. `--waiver-file <toml>` keeps waivers out of the source. `--diag-json <file>` gives
  machine-readable output.

## `--lint-only` is not a compile check

`--lint-only` skips the post-elaboration analysis, so `multiple-always-assigns` and other multi-driver
errors are never reported. It also silently accepts unknown modules and unknown packages, so a design
can pass it and still fail VCS. Use it only for a file set that has no top: a package, or a module
checked in isolation. When you do, say so in the report.

## UVM

- **VCS's UVM**: `$VCS_HOME/etc/uvm-*` includes the encrypted `macros/snps_macros.svp`. slang turns it
  into hundreds of errors, and newer Verdi releases ship the same file.
- **Checking a candidate**: a UVM directory is usable when this prints nothing:

  ```bash
  grep -rlE '^\s*`protected|pragma protect begin_protected' <dir>
  ```

- **Where to find a usable copy**: an Accellera release (uvm-1.2 or uvm-core), an older Verdi's
  `etc/uvm-1.2`, or Vivado's `data/system_verilog/uvm_1.2`. Pass the directory holding `uvm_pkg.sv` as
  `$UVM`.
- **Version**: match the simulator's version (`-ntb_opts uvm-1.2` means 1.2) and say which copy you used.
  If only uvm-core (IEEE 1800.2) is at hand for a 1.2 testbench, add `+define+UVM_ENABLE_DEPRECATED_API`.
  An error that names a UVM class or method then points at a 1.2-vs-1800.2 difference, not at the code.

## Style and synthesis rules: slang-tidy

`slang-tidy` adds rule checks: latches, registers without reset, undriven bits, blocking assignments in
`always_ff`, naming. It takes the same file options as slang.

- **What to run it on**: the RTL only (design files, include dirs, `-y` libs, `--top <dut>`). Its rules
  are about synthesizable code, and `--skip-path` does not silence files that are `` `include ``d (UVM).
- **Compile errors first**: it refuses to run while the design has compile errors
  (`slang-tidy: errors found during compilation`). When the project must not change, run it on a copy
  with the compile errors patched, kept outside the project, and say so. Otherwise report tidy as not
  run.
- **Locations**: a finding is located at the start of its block (for `always_ff` checks, the `always_ff`
  line). Look inside the block for the statement.
- **Configuration**: the defaults assume `clk_i`/`rst_ni` and `_i`/`_o` port suffixes. On most projects,
  pass a config with `--config-file <path>`, kept outside the project so the check writes nothing into it.
  `Checks:` adds to the defaults, so start with `-*`:

  ```
  Checks:
    -*,
    synthesis-*,
    style-always-ff-blocking
  CheckConfigs:
    clkName: clk,
    resetName: rst_n
  ```

  `slang-tidy --print-descriptions` lists the checks and their config keys.

## Report

1. **Command**: the final command and the directory it ran in.
2. **Code issues**: each with `file:line`, the `[-Wname]`, error or warning, and why it matters.
3. **Environment adjustments**: what was added to the command and why (ignored options, UVM copy,
   `--single-unit`, `--timescale`, `-Wno-unknown-sys-name`, suppressed paths).
4. **Not checked**: encrypted or black-boxed modules, files left out, `--lint-only` runs.
5. **Verdict**: pass or fail.
