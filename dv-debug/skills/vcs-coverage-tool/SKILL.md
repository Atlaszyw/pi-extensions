---
name: vcs-coverage-tool
description: Use when you need facts from a VCS coverage database (simv.vdb) — uncovered items with stable ids, which test covered an item, per-test unique contribution, coverage delta between two runs, vacuous or never-attempted assertions — or must write a flow-owned exclusion file; instead of parsing URG reports.
---

# vcs-coverage-tool (`covq`)

`covq` answers each coverage question in one command, straight from the vdb (pynpi `cov`) —
no URG text report, no parser.

## Call it

Each subcommand is a dv-tools MCP tool: `covq <cmd>` is `cov_<cmd>`, with the command's words as
parameters (`vdb`; `holes`, `tests`, `scope` list, `metric`, `el` list, `ids`, `out`) and `cwd`,
the directory relative paths resolve against. Independent calls go out together:

```
cov_summary cwd=<dir> vdb=simv.vdb
cov_items cwd=<dir> vdb=simv.vdb holes=true scope=[tb_top.dut.u_core] metric=line,branch
```

The tables below write each call as its command (`items V --holes` is `cov_items vdb=V holes=true`).
Without the MCP tools, run the commands, one shell block per step opening with
`cd <dir>; Q=covq; V=simv.vdb`.

The tools are the dv-tools package's: install it (in pi, `pi install <repo>/dv-tools` puts its MCP
server up and its commands on PATH; elsewhere add `dv-tools/bin` to PATH or use its MCP server).

`covq` loads its own Verdi environment (`VERDI_HOME`/`NOVAS_HOME`, shared with fsdbq), so no
other setup is needed. It runs in fsdbq's background server (fsdb-tool, "Call it"), which keeps
one Verdi license for both tools: the first call of either checks it out (about 10 s; listing
only the server that serves NPI, `FSDBQ_LICENSE=1701@host`, shortens that when several are set),
later calls start at once. `fsdb_daemon action=stop` (`fsdbq daemon stop`) frees the license;
`FSDBQ_DAEMON=0` runs a call on its own checkout.
Output is TSV with a header. `covq` reports what the database says; whether a hole is reachable
is not its call.

## Question → subcommand

| Question | Command |
|---|---|
| Which tests are in the vdb? | `tests V` |
| Coverage per metric | `summary V` |
| Every item, or only the holes, with a stable id | `items V` / `items V --holes` |
| Which tests covered these items? | `hits V --ids ids.tsv` (no `--ids`: every covered item) |
| What does each test add that no other test covers? | `grade V` |
| Assertions never attempted, never truly succeeded, failed | `asserts V` |
| What changed between two runs? | `items V1 > a.tsv; items V2 > b.tsv; delta a.tsv b.tsv` (MCP: each `cov_items` result ends with `# saved: <file>`; `cov_delta` takes two of them as `old`/`new`) |
| Which holes can never be covered (and why), and what the others need | `why V` (filters as for `items`) |
| Exclude the ones the design rules out | `why V --exclude-ids > ids.tsv`, check it, then `exclude V --ids ids.tsv --out flow.el` |
| Exclude holes, with a reason each, into the flow's own file | `exclude V --ids reasons.tsv --out flow.el` |
| Which waiver entries no longer apply, and what are they now? | `remap V W.el` (`--draft d.tsv`) |

Filters for every vdb command: `--tests t1,t2` (or `@file`; default all tests, merged),
`--scope INST` (instance subtree, repeatable), `--metric line,cond,branch,fsm,tgl,assert,group`,
`--el FILE` (load an exclusion file first, repeatable) — except `remap`, which takes `--tests` only
(plus `--draft`). Test names are the `-cm_name` of each run;
a `--tests` that names no test is an error, and a repeated name counts once.

## Columns

- `items`: `id metric instance file line group item status count goal`.
  - `id`: 10 hex digits from the item's meaning (metric, instance, names down to the bin, file:line); it is stable across runs and testbench-only recompiles.
  - `group`: what the item belongs to — line → statement block, branch → branch, cond → condition,
    tgl → signal, fsm → state machine, assert → the assertion, group → coverpoint or cross.
  - `item`: the bin below the group (`29.1`, `01`, `a[2]/0 -> 1`, `states/S_ERR`, `hi`, `auto[1]`).
  - `status`: `excluded` > `illegal` > `ignored` > `unreachable` > `uncoverable` > `covered` > `uncovered`.
    `excluded` = by an exclusion file; `illegal` = `illegal_bins`; `ignored` = left out by the
    model itself (`ignore_bins`, `default` bins); `uncoverable` = implicit else/default placeholders.
    Only `uncovered` items are holes.
  - `count`: hits where the database counts them (covergroup bins, assertion successes), else 1/0.
  - A covergroup item's `instance` is the instance the covergroup lives in
    (`tb_top.dut::cg` → `tb_top.dut`, one row set per instance of its module). A covergroup declared
    in a package or class gets the package name and is reported under every `--scope`.
- `why`: `id metric verdict reason`, one row per hole. `verdict`:
  - `static`: the design can never cover it in that instance; `reason` is the proof slang found: a
    condition constant there (a parameter, a generate), a signal tied to a constant (`assign x =
    1'b0`, a port tied off), a signal written only under such conditions, an FSM state not reachable
    from the reset state;
  - `needs`: what covering it takes: the enclosing conditions of a line, the condition of a branch,
    the transition into an FSM state, an assertion's clock/`disable iff`/property, a coverpoint's
    expression, `iff` and bin values;
  - `-`: nothing to say (a cross bin, a toggle of a testbench input).

  `why` reads the design from `simv.daidir` beside the vdb (`--daidir` names another; slang, see
  fsdb-tool "Design database"; none: exit 3). It is advice: a `static` row is a proof about this
  compile only, and excluding is still your call (`exclude`). `--exclude-ids` prints the `static`
  rows as `id<TAB>reason` with that header, the file `exclude --ids` takes.
- `hits`: `id test`, one row per covered item and covering test.
- `grade`: `test covered unique`, most unique first.
- `asserts`: `id instance name kind file line attempts success vacuous failure verdict`.
  `verdict`: `never_attempted`, `failed`, `vacuous_only`, `no_success` (attempted, never a real
  success; VCS records no vacuous count by default, so `vacuous` is `-`), `uncovered` (a cover
  property never matched), `ok`.
- `delta`: `id change metric instance file line item`, `change` = `newly_covered`, `lost`,
  `new_item`, `gone_item`. Compare full `items` tables taken with the same `--scope`/`--metric`/`--el`:
  in `--holes` tables a covered hole reads as `gone_item` (covq warns). A covered automatic cross
  bin has no stable name (the database calls it `auto`): an uncovered cross bin that disappears
  counts as `newly_covered`.
- `exclude`: prints `excluded N`. It writes the `.el` (accepted by `urg -elfile`) and
  `OUT.el.reasons.tsv` (`id key reason`).
- `remap`: `el_line result id status metric instance file line entry reason`, one row per candidate
  of each stale waiver entry. `result`: `matched` (one uncovered candidate), `ambiguous` (several
  candidates, at least one uncovered), `now_covered` (one candidate, now covered),
  `already_excluded` (one candidate, already excluded), `not_a_hole` (one candidate that is not a
  hole), `no_hole` (several candidates, none uncovered), `gone` (no candidate), `no_scope` (its
  instance/module is gone), `unsupported` (no matching key).

## Exclusions

`exclude` only writes the flow's own file. The `--ids` file is exactly `id<TAB>reason` (that
header, two fields per row). It refuses, and writes nothing, when:
- an id is unknown (exit 2);
- the `--ids` file has another header or other columns, or a reason is empty;
- an item is covered in the selected tests (only holes are excluded);
- `--out` exists without its `.reasons.tsv` (a project's file);
- `--el` names any file but `--out`;
- `--out` has entries that exclude nothing in this vdb (`remap` first, then exclude into a new `--out`).

Every `--el` is checked entry by entry, and the ones that exclude nothing are listed as
`# note: <file>:<line> excluded nothing: …` before the table; the table is what pynpi actually
applied. pynpi silently drops three kinds of entries — no `CHECKSUM` line, a `CHECKSUM` that no
longer matches the build, and an entry or instance that no longer exists — and URG still honors
the first two, so the note is the only signal. When such a note appears, do not take covq's
numbers as sign-off numbers: go by URG, or migrate the waiver (`remap`).

To append, call `exclude` again with the same `--out`: the existing file is loaded first, so its
exclusions and reasons are kept. An excluded item that a later test hits stays `excluded` with
`count` > 0 — a sign the exclusion was wrong.

To migrate a stale waiver: `remap V W.el --draft d.tsv` writes the matched entries as an
`id<TAB>reason` file, every reason `UNCONFIRMED: …`; check each against the current RTL and
rewrite the reason; then `exclude --ids d.tsv --out <new flow>.el` (it refuses the draft while any
reason is still `UNCONFIRMED`), and drop a line from the project's `.el` only after its entry is
migrated or checked by hand — the note lists the candidates (`stale lines in …`), which include the
`ambiguous`, `gone` and `no_scope` entries that got no draft row. Entries without a `CHECKSUM` and
unrecognized entries are not in that list: URG still applies them.

## Common mistakes

| Mistake | Instead |
|---|---|
| Parsing `urg -format text` | `items`/`summary` |
| Reading a URG-merged vdb (`urg -dbname`) for `hits`/`grade` | the simulation's own vdb: URG merging keeps one test |
| Treating `uncoverable` as a hole | holes are `--holes` (status `uncovered`) |
| Writing exclusions into the project's `.el` | `exclude --out <flow>.el` |
| Taking covq's numbers as sign-off while an `excluded nothing` note is present | go by URG, then migrate or fix the waiver |

Exit codes: 1 = usage, 2 = not found (vdb, test, scope, id), 3 = Verdi/pynpi unavailable.
