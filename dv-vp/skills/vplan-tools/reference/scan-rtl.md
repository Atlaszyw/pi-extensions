# scan-rtl — Pass-2 RTL Reverse-Scan (read-only suggester, Python-based)

```
python3 $VT/vplan.py scan-rtl <sources...> [--kinds=fsm,fallback,param,error,uninit-q,timing,cdc] [--engine=auto|slang|grep]
→ one line per hit:  <file>:<line>  <kind>  <code snippet>
```

Sources: RTL files, directories (every `.v`/`.sv` under them), `-f files.f`, `+incdir+…`,
`+define+…`. Seven classes: FSM, fallback branches, parameter space, error paths, registers
without a reset value, timing comments, and **clock-domain crossings**. It only *locates*
candidates — you still read the code and trace each one back to a spec origin. Anything with
no origin gets recorded with `add-feature --rtl-only`.

## Engines

With the `slang` executable installed (`FSDBQ_SLANG`, `PATH` or `~/.local/bin`), the default
engine (`auto`) takes four classes from slang's elaboration of the sources; their snippet starts
with `[slang]` and says what slang found:

| Class | slang hit |
|---|---|
| `fsm` | each state register's declaration (states, reset state, transitions, `closed`) and each transition statement |
| `param` | each parameter / localparam declaration with its resolved value per instance |
| `uninit-q` | each register never assigned in its process's reset branch (`not-reset`) or written by a clocked process with no reset event (`no-reset`) |
| `cdc` | each statement where a register of one clock domain is read in another, with `2-flop synchronizer` or `no synchronizer`; CDC waiver comments are still found by grep |

`fallback`, `error` and `timing` stay grep: they read text and comments. When slang cannot
index the sources, `auto` says so on stderr and runs every class by grep (`--engine=grep` forces
that; `--engine=slang` exits 3 instead). slang errors (a missing package, include or macro) are
noted on stderr: statements that use the missing name are still scanned, but add the missing
files before trusting what the slang classes leave out. For questions beyond the seven classes —
ports, widths, drivers and loads, combinational dependencies — use `rtlq` from the dv-tools
package (MCP `rtl_*`; reference `$DV_TOOLS/fsdb-tool/rtlq.md`). The slang engine itself needs
dv-tools too: without it, `auto` says `dv-tools not found` and uses grep.

## CDC class

The `cdc` class matches synchronizer chains (`_sync`, `_meta`, `_ff1`), Gray-coded and
async-FIFO crossings, and **CDC waiver comments** (`false_path`, `async_reg`). The waiver
comments are the most valuable hits: each one is a designer's written claim that "I know
this crosses domains and I believe it is safe" — exactly the kind of claim the spec usually
omits and pass 2 exists to confront.

## Survey mode

```
python3 $VT/vplan.py scan-rtl <rtl.sv...> --survey
```

Produces structure (files, modules, clocks, parameters, unresolved includes, protocol
families), an exhaustive `EXACT` inventory of modules/clocks/includes to use as a coverage
checklist (with slang: the elaborated modules, each clock traced to its source with its register
count, the resets, and every overridable parameter with its value), a `PARTIAL` identifier list that is a starting point and **never** a checklist,
and lexical hints toward the archetype classification. It offers evidence; which archetypes
apply is read off the spec — the survey missed two of four on a real design.
