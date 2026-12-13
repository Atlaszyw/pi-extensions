---
name: fsdb-rc
description: Use when you need a Verdi signal.rc waveform view of a debug session — timeline stages, the first error, the divergence, evidence signals, colors and notes — from the fsdbq output of the session (saved by the dv-tools MCP tools, or tee'd); it starts no Verdi and takes no license.
---

# fsdb-rc (`fsdbrc`)

`fsdbrc` writes a Verdi `signal.rc` from the fsdbq output of the session. It reads only fsdbq's
text output: no FSDB, no license, no Verdi. Open the result with `verdi -ssf <F> -sswr <rc>`.

## Inputs

Through the dv-tools MCP tools nothing needs a tee: every `fsdb_errors`, `fsdb_timeline`,
`fsdb_value`, `fsdb_sample` and `fsdb_changes` result is saved (its last line is `# saved: <file>`),
and `fsdb_rc` reads the ones saved from its `cwd` when `timeline`, `errors` and `seen` are not
given; its first line, `# inputs (saved): …`, names them. Pass them yourself only to leave one
out, e.g. a timeline of another failure checked from the same directory.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

From a shell, tee them while you debug:

```bash
cd <dir>; Q=fsdbq; R=fsdbrc; O=~/fsdbq_out/$(basename $PWD); mkdir -p $O
$Q errors run.log | tee $O/err.tsv                                  # the ERROR group
$Q timeline novas.fsdb <sig> @<T>-1ps --clk tb_top.clk | tee $O/tl.tsv  # stages, clock, FSDB path
$Q value novas.fsdb <signals> @<t> | tee -a $O/ev.tsv               # names you checked, with widths
```

## Write the rc

`fsdb_rc` is `fsdbrc`: its options are the parameters, `-o` is `out` (default: `signal.rc` in the
session's output directory) and each `--note WHERE TEXT` is a `note` item `{where, text}`:

```
fsdb_rc cwd=<dir> group=[EVIDENCE=<signals you queried that the timeline lacks>] marker=[<T>:first_error, <divergence produced>:divergence] color=[purple=<handshake signals>, green=<data>, yellow=<control>] note=[{where: <T>, text: <what the checker saw>}, {where: <produced>@<divergence signal>, text: <what went wrong there>}]
```

The same from a shell, with the tee'd files:

```bash
$R --timeline $O/tl.tsv --errors $O/err.tsv --seen $O/ev.tsv -o $O/signal.rc \
  --group EVIDENCE=<signals you queried that the timeline lacks> \
  --marker <T>:first_error --marker <divergence produced>:divergence \
  --color purple=<handshake signals> --color green=<data> --color yellow=<control> \
  --note '<T>' '<what the checker saw>' --note '<produced>@<divergence signal>' '<what went wrong there>'
```

- `--timeline` (repeatable): tee'd `fsdbq timeline` output; its `# fsdb …` and `# at … period …`
  lines give the FSDB, time unit, clock and period, its `loc` column the ROOT CAUSE group's name.
  A TSV from an older fsdbq (no `# fsdb` line) exits 1: rerun the timeline.
- `--errors`: tee'd `fsdbq errors` output; row 1 and its signals make the ERROR group.
- `--seen` (repeatable): tee'd `value`/`sample` output, or `changes` of several signals (a one-signal
  `changes` table names no signal); it proves names exist and gives widths.
- `--group NAME=s1,s2`, `--rst SIG`: names written as given. `--marker T:LABEL`: at most 3;
  `first_error` and `divergence` are special (a `divergence` marker equal to a row's `produced` adds
  the DIVERGENCE and ROOT CAUSE groups). At most 40 signals.
- Times as fsdbq prints them, with a unit (`2095000ps`, `2085000ps-1ps`); no `cyc` (no clock edges here).

`--note WHERE 'TEXT'` writes a comment into the waveform view. WHERE = `T` (box pointing at T)
or `T1..T2` (box over the range), then `@SIG` (row under that signal), `@GROUP` (group-name prefix:
row at its end) or nothing (top `BUG STORY` group). TEXT: one short ASCII sentence.

`--color COLOR=s1,s2` colors signals already in the rc: timeline rows and `--group`/`--errors` lists.
Any other signal exits 1: add it to a `--group` first. Convention: `purple` =
handshake (valid/ready, req/ack, gnt), `green` = data/payload on the chain, `yellow` = control and
state (FSM state, counters, pointers, flags). Red marks DIVERGENCE and orange the notes: do not use them.

## Output

```
rc	/home/…/fsdbq_out/case_x/signal.rc
fsdb	/home/…/case_x/novas.fsdb
groups	5	CLK_RST | ERROR SCB @2095000ps | STAGE 1 tb_top.dut | >> DIVERGENCE stage 1 | ROOT CAUSE rob.sv:41
signals	21
markers	first_error@2095000ps divergence@1925000ps
notes	3
dropped	(none)
unverified	(none)
```

`unverified` lists `--group`/`--rst` names no input showed. Not `(none)`: check their spelling
against the names you queried, or query them with `value … | tee -a $O/ev.tsv` first, then rerun.
Hints come as `# note:` lines before these lines (dropped signals, a divergence marker that hits no row).

## Exit codes

| Exit | Meaning | Do next |
|---|---|---|
| 0 | the rc was written | open it; check `unverified` |
| 1 | an input or option is wrong | fix it as stderr says; a `try:` line is the corrected command |
| 4 | fsdbrc failed | retry once; still failing: report it |
