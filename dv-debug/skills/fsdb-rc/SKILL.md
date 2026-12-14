---
name: fsdb-rc
description: Use when you need a Verdi signal.rc waveform view of a debug session — the signal groups you name, the first error, the divergence, colors and notes — from the fsdbq value/sample/changes output of the session (saved by the dv-tools MCP tools, or tee'd); it starts no Verdi and takes no license.
---

# fsdb-rc (`fsdbrc`)

`fsdbrc` writes a Verdi `signal.rc` from the fsdbq output of the session. It reads only fsdbq's
text output: no FSDB, no license, no Verdi. Open the result with `verdi -ssf <F> -sswr <rc>`.
It shows what you name: the groups (`--group`), the markers, the notes. It judges nothing.

## Inputs

`fsdbq value`, `sample` and `changes` output (`--seen`). Their `# fsdb …` line gives the FSDB, its
time scale and the dump range, a `# at … clk C` line the clock of the CLK_RST group, and their tables
the names that exist and their widths. Read every signal you will show with one of them first.

Through the dv-tools MCP tools nothing needs a tee: every `fsdb_value`, `fsdb_sample` and
`fsdb_changes` result is saved (its last line is `# saved: <file>`), and `fsdb_rc` reads the ones
saved from its `cwd` when `seen` is not given; its first line, `# inputs (saved): …`, names them.
Pass `seen` yourself only to leave one out, e.g. values of another failure read from the same
directory.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

From a shell, tee them while you debug:

```bash
cd <dir>; Q=fsdbq; R=fsdbrc; O=~/fsdbq_out/$(basename $PWD); mkdir -p $O
$Q value novas.fsdb <signals> @<t> --clk tb_top.clk | tee -a $O/ev.tsv   # FSDB, clock, names, widths
```

## Write the rc

`fsdb_rc` is `fsdbrc`: its options are the parameters, `-o` is `out` (default: `signal.rc` in the
session's output directory) and each `--note WHERE TEXT` is a `note` item `{where, text}`:

```
fsdb_rc cwd=<dir> group=[ERROR=<the signals the first error is about>, CHAIN=<the stage signals you walked>, DIVERGENCE=<the divergence signal and its reads>, EVIDENCE=<other signals you queried>] marker=[<T>:first_error, <divergence produced>:divergence] color=[red=<divergence signal>, purple=<handshake signals>, green=<data>, yellow=<control>] note=[{where: <T>, text: <what the checker saw>}, {where: <produced>@<divergence signal>, text: <what went wrong there>}]
```

The same from a shell, with the tee'd file:

```bash
$R --seen $O/ev.tsv -o $O/signal.rc \
  --group ERROR=<the signals the first error is about> --group CHAIN=<the stage signals you walked> \
  --group DIVERGENCE=<the divergence signal and its reads> --group EVIDENCE=<other signals you queried> \
  --marker <T>:first_error --marker <divergence produced>:divergence \
  --color red=<divergence signal> --color purple=<handshake signals> --color green=<data> \
  --note '<T>' '<what the checker saw>' --note '<produced>@<divergence signal>' '<what went wrong there>'
```

- `--seen` (repeatable, at least one): tee'd `value`/`sample` output, or `changes` of several
  signals (a one-signal `changes` table names no signal). Output of an older fsdbq has no `# fsdb`
  line: if no file has one, fsdbrc exits 1; rerun one of the commands.
- `--clk C`: the clock of the CLK_RST group (default: the `clk` of a `# at … clk C` line).
  `--rst SIG` joins it.
- `--group NAME=s1,s2` (repeatable): one group per option, in that order, names written as given.
  fsdbrc reads no log: the first error is `--marker <T>:first_error`, the signals it is about a group.
  More than 40 signals: all kept, with a `# note:`.
- `--marker T:LABEL`: at most 3; `first_error` (the cursor) and `divergence` (drawn red) are kept first.
- Times as fsdbq prints them, with a unit (`2095000ps`, `2085000ps-1ps`); no `cyc` (no clock edges
  here). The first view spans the markers, notes and `# at` times, with a margin.

`--note WHERE 'TEXT'` writes a comment into the waveform view. WHERE = `T` (box pointing at T)
or `T1..T2` (box over the range), then `@SIG` (row under that signal), `@GROUP` (group-name prefix:
row at its end) or nothing (top `BUG STORY` group). TEXT: one short ASCII sentence.

`--color COLOR=s1,s2` colors signals already in the rc (`--group` lists). Any other signal exits 1:
add it to a `--group` first. Convention: `red` = the divergence, `purple` = handshake (valid/ready,
req/ack, gnt), `green` = data/payload on the chain, `yellow` = control and state (FSM state,
counters, pointers, flags). Orange marks the notes: do not use it.

## Output

```
rc	/home/…/fsdbq_out/case_x/signal.rc
fsdb	/home/…/case_x/novas.fsdb
groups	5	CLK_RST | ERROR | CHAIN | DIVERGENCE | EVIDENCE
signals	14
markers	first_error@2095000ps divergence@1925000ps
notes	3
unverified	(none)
```

`unverified` lists `--group`/`--rst`/`--clk` names no `--seen` table showed. Not `(none)`: check
their spelling against the names you queried, or query them with `value … | tee -a $O/ev.tsv`
first, then rerun. Hints come as `# note:` lines before these lines (markers kept, more than 40
signals, note rows).

## Exit codes

| Exit | Meaning | Do next |
|---|---|---|
| 0 | the rc was written | open it; check `unverified` |
| 1 | an input or option is wrong | fix it as stderr says; a `try:` line is the corrected command |
| 4 | fsdbrc failed | retry once; still failing: report it |
