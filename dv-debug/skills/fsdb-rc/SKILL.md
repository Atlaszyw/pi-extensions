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
- `--marker T:LABEL`: at most `--max-markers` (default 3); `first_error` (the cursor) and
  `divergence` (drawn red) are kept first. `--marker-color LABEL=COLOR` recolors a label (colors as
  for `--color`); `--marker-style LABEL=STYLE` sets its line style (default `long_dashed`; Verdi
  styles such as `solid`, `short_dashed`, `dash_dot_l`, `dot_dashed`, the last one for a label wins);
  a label used at several times gets its time appended in the rc (`note@40000ps`) because Verdi
  keeps only the last marker of a name (color and style still match the plain label);
  `--cursor T` sets the cursor instead of the `first_error` marker. Notes add their own `note`
  markers on top of this cap.
- Times as fsdbq prints them, with a unit (`2095000ps`, `2085000ps-1ps`); no `cyc` (no clock edges
  here). The first view spans the markers, notes and `# at` times, with a margin; `--view T1..T2`
  fixes it, `--no-at-view` leaves the `# at` times out of that span.
- `--wave-px N` sets the waveform width used to size note boxes (default 1000); `--max-height N`
  caps the view height (default 1000; `0` = no cap).

`--note WHERE 'TEXT'` writes a comment into the waveform view. WHERE = `T` (box pointing at T)
or `T1..T2` (box over the range), then optionally anchors: `@SIG` (row under that signal; `@SIG#N`
picks its Nth occurrence in the rc), `@GROUP` (exact name, else a prefix ending at a space: row at
its end), `@STORY` or nothing (a story section; nothing is `BUG STORY`). Several anchors may follow
each other (`55ns@fixture.p2@CHAIN`). TEXT: one short ASCII sentence. Every note also writes an
orange `note` marker at its time (both ends of a `T1..T2` range); a marker already at that time is
reused, and these are added on top of `--max-markers`.

`--story NAME` (repeatable) adds a narrative section group at the top, before `CLK_RST`, in the
order given; it holds only its notes. `BUG STORY` is added after them when notes are unanchored or
anchor a signal no group lists (that signal is added there, with a `# note:` hint).

`--note-file FILE` (repeatable) reads notes from a TSV (`WHERE<TAB>TEXT`, `#` comments and blank
lines skipped) or JSON (`[{where, text}]`) file, appended after the `--note` entries in the order
given. `--sort-notes` puts notes in time order before layout.

`--color COLOR=s1,s2` colors signals already in the rc (`--group` lists, plus added signals). Any
other signal exits 1: add it to a `--group` first. Convention: `red` = the divergence, `purple` =
handshake (valid/ready, req/ack, gnt), `green` = data/payload on the chain, `yellow` = control and
state (FSM state, counters, pointers, flags). Orange marks the notes: do not use it.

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
