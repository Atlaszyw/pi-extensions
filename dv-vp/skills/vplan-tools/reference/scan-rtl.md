# scan-rtl — Pass-2 RTL Reverse-Scan (read-only suggester, Python-based)

```
python3 $VT/vplan.py scan-rtl <rtl.sv...> [--kinds=fsm,fallback,param,error,uninit-q,timing,cdc]
→ one line per hit:  <file>:<line>  <kind>  <code snippet>
```

Seven classes of mechanical grep: FSM, fallback branches, parameter space, error paths,
post-reset uninitialised `_q`, timing comments, and **clock-domain crossings**. It only
*locates* candidates — you still read the code and trace each one back to a spec origin.
Anything with no origin gets recorded with `add-feature --rtl-only`.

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
checklist, a `PARTIAL` identifier list that is a starting point and **never** a checklist,
and lexical hints toward the archetype classification. It offers evidence; which archetypes
apply is read off the spec — the survey missed two of four on a real design.
