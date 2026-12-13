---
name: vplan-tools
description: Use when creating, adding features to, updating, or querying a vPlan in the verification-planning flow, when doing the pass-2 RTL reverse-scan, or when you need a vPlan column's legal values, the exact regex or predicate a lint check applies, or plan statistics to quote in a document — the Python/SQLite-backed shared CLI for all VP stages, no qsv required. Use instead of hand-editing the vPlan (or hand-running sqlite3 against the .db), writing ad-hoc scripts, or reading the tool source, so context stays on the RTL. Covers init/add-feature/set-field/delete-feature/rename-id/query/validate/columns/explain/stats/stage-columns/snapshot/merge/scan-rtl, export-csv/import-csv and export-groups.
---

# vplan-tools: the shared vPlan CLI

The vPlan tooling every verification-planning stage shares. **Outsource the mechanical table
work to the tool; keep the judgement for yourself.** Requires `python3` (3.8+, standard
library only — no pip, no qsv). `.xlsx` files must be saved as CSV first.

**The entry point is `vplan.py`.** Invoke with `python3`. The plan lives in a persistent
SQLite store (`.db`); the CSV is a derived artifact, exported at gates (`export-csv`, and
automatically by a clean `validate`). The flags are still `--flag=value`, and the exit codes
still mean 0 clean / 1 the lint found an ERROR / 2 the command was wrong.

```
bash $VT/vplan.sh <cmd>    ->    python3 $VT/vplan.py <cmd>
```

## Where the tool is

`vplan.py` sits in this skill's directory — the folder that holds this `SKILL.md`.
Your harness put that absolute path in your context when the skill loaded:

- Claude Code / OpenCode: the line **`Base directory for this skill:`**
- pi: the skill's `<location>` in the skill list (take the parent of `SKILL.md`), or the
  `References are relative to …` line when invoked as `/skill:vplan-tools`

Set the shorthand:

```
VT=<that directory>
```

Sibling skills are beside it: `$VT/../<skill-name>` reaches any of them.
**Do not search for it.** `find / -iname 'vplan.py'` is slow and unnecessary — the
path is already in your context. This section is the connection.

## Before You Begin

| Need | Reference file |
|---|---|
| **Full manual (man page)** | **`reference/vplan.py.1.md`** |
| Full command reference with flags | `reference/commands.md` |
| Where this differs from the old `vplan.sh` | `reference/parity.md` |
| Legal values for every column | `reference/column-schema.md` |
| The `stats` subcommand and stale-numbers fix | `reference/stats.md` |
| `scan-rtl` pass-2 reverse-scan | `reference/scan-rtl.md` |
| Module layering and internal architecture | `reference/module-architecture.md` |
| Lint categories, triggers, and fixes | `reference/lint-categories.md` |

Running `python3 $VT/vplan.py columns` prints the column schema at runtime; `python3
$VT/vplan.py explain <category>` prints the exact predicate for any lint check. **Prose is
the wrong format for a machine-checked pattern** — `explain` and `columns` print the
literal regexes and predicates. Use them instead of reading the source.

## The Iron Law: nothing but this CLI writes the vPlan

**Every change to a vPlan `.db` goes through `vplan.py`. No exceptions.**

Forbidden, whoever you are and whatever stage you are on:

- writing or editing the `.db` with the `Write` / `Edit` tools, or with hand-written
  `sqlite3`/SQL against it — the store is not a text file, but hand-rolling the write path
  is forbidden exactly the same way
- collecting `vplan.py` commands into a /tmp script or any file for batch execution — writing
  the commands to a file and running them later is still hand-rolling the write path
- writing shell commands to any file on disk where the command text includes `vplan.py
  add-feature`, `vplan.py set-field`, `vplan.py delete-feature`, `vplan.py rename-id`, or
  `vplan.py merge`. An inline `for` loop in a `bash` call is fine — each iteration is an
  independent invocation with independent validation, and the command text is ephemeral
- a heredoc script, `awk`, `sed`, `>>` redirection, `import csv`, `pandas`, `sqlite3` — any
  hand-rolled read-modify-write of the table
- "just this one field", "just fixing a typo", "just reordering the columns"

**That this tool is written in Python does not license writing Python against the vPlan.**
The rule is about who owns the write path, not which language it is in.
`reference/module-architecture.md` is the one file whose maintenance touches the table
directly.

**The rule covers this vPlan only.** Other files — RTL, tool reports, URG exports, third-party
testplans, `.sv` coverage code — are out of scope.
**Copying is not writing.** `cp vplan.db 02_after_method.db` to snapshot a stage is fine;
editing the copy still goes through `vplan.py`.

### Reading is not writing — and `query` covers the analytical shapes

| What you want to know | Command |
|---|---|
| The whole table, or just some columns | `query --json`, or `query --fields=Feature_ID,Method,Priority` |
| A distribution — "how many are formal?" | `query --group-by=Method` (composes with `--priority=<val>`, `--rtl-only`, `--missing=<val>`) |
| "Did that stage drop or change a row?" | `query --diff=<other.db>` |
| "Do the coverage names follow the convention?" | `validate` — that is `bad-coverage-name` |
| One feature in full | `query --id=<FID> --json` |
| A feature group as readable prose | `export-groups <db> --out=<dir>` — one Chinese-structured Markdown file per group |

If your question still does not fit, **say so in your return value**: a missing read is a
tool gap worth reporting, not a reason to hand-roll a reader.

### Why this is a hard rule and not a style preference

A hand-written vPlan pass fails **silently and in the direction of a false green**:

- **The store has no header to mistype — so `validate` has no structural hole to catch it in.**
  The `.db` table columns are fixed by the schema, and `import-csv` refuses a header that is
  not exactly the schema. But the write path is enforced at the **content** level instead:
  every `vplan.py` write refreshes a content digest in the `_meta` table, and `validate`
  checks it before running any content rule. Anything else that touched the `.db` — a
  hand-rolled `sqlite3` UPDATE, a `Write`/`Edit` on the file — shows up as the
  `external-write` ERROR and a red gate, instead of silent drift.
- **The CSV the gate exports is derived, not authored.** A naive writer on the CSV shifts
  every field after a comma by one column; `import-csv` pads short rows and cannot see the
  shift — the columns are schema-fixed, but a value written into the wrong column still
  reads as legitimate data. This is exactly why the CSV is only ever *exported* from the
  `.db`, never written into it.
- **`vplan.py` writes atomically** (single SQLite transaction, WAL) against the
  authoritative column list. A script interrupted halfway leaves a partial table;
  `vplan.py` cannot.
- **Validation-on-write disappears.** `set-field --method=quantum` fails instantly; a
  script writes it, and you discover it three stages later — if ever.

### Rationalizations, and what is actually true

| "..." | Reality |
|---|---|
| "It is 69 rows, a loop is faster than 69 commands" | Then write the loop **around `set-field`** — a `for` over the IDs. |
| "The CLI has no flag for the column I need" | Every one of the 20 columns has a flag, accepted by both `add-feature` and `set-field`; run `python3 $VT/vplan.py columns`. If a value genuinely does not fit, the schema is wrong — raise it. |
| "The tool is Python, so my Python is fine too" | The Iron Law is about the write path, not the language. One process owns the file. |
| "I will run `validate` afterwards, so it is safe" | `validate` fails a hand-written `.db` with the `external-write` digest ERROR before any content rule runs — but a value written into the wrong column through a sanctioned command, or a row silently dropped, produces no finding. |
| "It is only a sample/fixture, not a real vPlan" | Build fixtures with `init` + `add-feature` (or `import-csv`) too — hand-built `.db` files trip the content digest, and hand-written CSVs are how wrong data enters the store. |
| "I only need to delete a row" | `delete-feature <db> --id=<FID>` — one row, atomic, fails loudly on an unknown ID. Do not rebuild the table to drop a row. |
| "I am just reading it" | Reading is allowed. Use `--fields`/`--group-by`/`--diff` rather than a reader you wrote yourself. |
| "I'll write it to /tmp and run it there" | Writing vplan.py commands to any file and running them as a script is prohibited. Every write command must be a direct invocation — each one independently validated on write. A script that calls 20 `set-field` commands loses per-call validation, and errors accumulate silently. |

### The one write exception: deliberately malformed fixtures

`vplan.py` validates on write, so it **structurally cannot** produce a broken table.
Proving that a check still fires needs exactly such an input.

Writing a malformed vPlan by hand **is allowed when it is the test input**, under three
conditions — it lives in a temp directory, it is never a plan anyone works from, and the
test asserts on the lint's reaction to it. That is the whole exception. Note the `.db`
caveat: a hand-built `.db` also trips the `external-write` digest, so the clean route to a
malformed fixture is a hand-written CSV through `import-csv` (bad header) or content the
lint rejects through `add-feature`.

### Scripts you may freely write

Nothing here is restricted by the Iron Law: parsing lint/URG/Verdi/compiler output;
analysing RTL beyond `scan-rtl`'s seven classes (try `rtlq` first); post-processing `query --json`
output; reading a coverage export or a third-party testplan; generating `.sv` coverage code;
maintaining `vplan-tools` itself. **The rule is about writing this one `.db`.**

**Red flags — stop:** you are about to open the vPlan in `Write`/`Edit`; you are typing a
script that parses the vPlan directly; you are opening a `sqlite3` shell against the `.db`;
you are about to say "I'll fix the table up afterwards". All of these mean: use `vplan.py`.

If the tool genuinely cannot express what a stage needs, that is a finding to report, not a
gap to paper over with a script.

## Command reference

See `reference/commands.md` for full flags.

| Command | Purpose |
|---|---|
| `python3 $VT/vplan.py init` | Create an empty `.db` from the authoritative schema |
| `python3 $VT/vplan.py add-feature` | Stage 1: append a row; ID, duplicates, and enums validated on write |
| `python3 $VT/vplan.py set-field` | Stages 2/3/4: fill columns; enum columns validated automatically |
| `python3 $VT/vplan.py delete-feature` | Remove one row, atomically; unknown ID exits 2 |
| `python3 $VT/vplan.py rename-id` | Rewrite the primary key — one row or an entire module prefix |
| `python3 $VT/vplan.py query` | Filter/project/group/diff the table; never read the whole store |
| `python3 $VT/vplan.py validate` | Check the content digest, then run the lint — any ERROR exits 1; a clean run exports the review CSV |
| `python3 $VT/vplan.py columns` | Print column schema + literal `Feature_ID`/`Link_to_Coverage` regexes |
| `python3 $VT/vplan.py stage-columns` | Which columns a stage owns and how many rows have them filled |
| `python3 $VT/vplan.py explain` | Print the exact firing predicate and fix for a lint category |
| `python3 $VT/vplan.py stats` | Canonical distribution summary + an 8-char digest |
| `python3 $VT/vplan.py snapshot` | Freeze the `.db` under a tag at a gate; `--list` reads the tag set |
| `python3 $VT/vplan.py merge` | Combine the per-worker `.db` files a Stage 1 fan-out produced |
| `python3 $VT/vplan.py scan-rtl` | Pass-2 RTL reverse-scan — seven classes (fsm/param/uninit-q/cdc from slang when installed, the rest grep) |
| `python3 $VT/vplan.py gen-cov` | vPlan → covergroup/SVA `.sv` skeleton generator |
| `python3 $VT/vplan.py export-csv` | Export the review CSV from a `.db` (a clean `validate` does this automatically) |
| `python3 $VT/vplan.py import-csv` | Build a `.db` from a legacy CSV; the header must be exactly the schema |
| `python3 $VT/vplan.py export-groups` | Split the plan into one Chinese-structured Markdown file per feature group (read-only) |

`scan-rtl`, `gen-cov` and `export-groups` are Python subcommands of `vplan.py`.
None of them writes the vPlan.

## Column table (Stage = fill stage — see `reference/column-schema.md` for legal values)

| Column | Stage | Column | Stage |
|---|---|---|---|
| `Feature_ID` | 1 | `Test_Type` | 2 |
| `Req_Location` | 1 | `Method` | 2 |
| `Spec_Hash` | 1 | `Level` | 2 |
| `Feature` | 1 | `Priority` | 2 |
| `Sub_Feature` | 1 | `Missing_Coverage` | 2 |
| `Description` | 1 | `Coverage_Method` | 2 |
| `Verification_Goal` | 1 | `Link_to_Coverage` | 3 |
| `Pass_Fail` | 1 | `Cov` | 3 |
| | | `FV_Type` | 3 |
| | | `Gen` | 4 |
| | | `Chk` | 4 |
| | | `TB_Component` | 4 |

Empty is always legal — the lint decides when a blank becomes a defect, and is stage-aware.

## stats — numbers in documents go stale silently

Hand-counts quoted in prose documents are not linted. A later stage that edits a single row
invalidates them with no error anywhere. Run `stats` at write time, paste the digest; at the
gate, re-run `stats` and compare the digest. Equal means every number is still true. See
`reference/stats.md`.

**If a document holds a digest produced by `vplan.sh`**, see the locale note in
`reference/parity.md` before treating a mismatch as a real change.

## scan-rtl and lint

`scan-rtl` locates FSM, fallback, param, error, uninit-q, timing, and CDC candidates —
you still trace each back to a spec origin. Anything with no origin gets recorded with
`add-feature --rtl-only`. With slang installed, fsm, param, uninit-q and cdc come from slang's
elaboration (state registers and their transitions, resolved parameters, registers with no
reset value, real clock-domain crossings, marked `[slang]`); the rest stays grep. For any other
structural question (ports, signal widths, drivers, "does X depend on Y") use `rtlq` (the
dv-tools package's command, or its MCP tools `rtl_*`; reference `$DV_TOOLS/fsdb-tool/rtlq.md`).
See `reference/scan-rtl.md`.

`validate` runs every category listed in `reference/lint-categories.md`. Two behaviours:
`--covergroups=<f>` and `--spec-hash=<h>` are optional, and four checks go silently quiet
without them; `priority-missing` is stage-aware — it fires only once `Method` or `Level` is
set. The blindspot section printed after the issues names every category that could not have
fired and why. Before any content rule, `validate` verifies the `_meta` content digest: a
`.db` written by anything other than `vplan.py` fails with the `external-write` ERROR and a
red gate, without running the lint at all. On a clean run it auto-exports the review CSV
beside the `.db`.

## Tests

```
TMPROOT=$(mktemp -d) bash $VT/test_vplan_py.sh      # 130, ported from the old vplan.sh suite
TMPROOT=$(mktemp -d) bash $VT/test_vplan_extra.sh   #  60, gaps + fixed defects + export-groups
```

Every assertion in `test_vplan_extra.sh` exists because a mutation survived
`test_vplan_py.sh`. Six of them cover gaps that exist in the old `vplan.sh` suite too.

## Quick Reference

| You need | Look here |
|---|---|
| A command, a flag | `reference/commands.md`, or `python3 $VT/vplan.py --help` |
| Where this differs from `vplan.sh` | `reference/parity.md` |
| Where `vplan.py` is | The `VT=` line above — never `find` |
| A column's legal values | `reference/column-schema.md`, or `python3 $VT/vplan.py columns` |
| The exact regex a column is checked against | `python3 $VT/vplan.py columns` (last two lines) |
| What a lint category means and how to fix it | `reference/lint-categories.md` |
| **The exact predicate that makes a check fire** | `python3 $VT/vplan.py explain <category>` |
| Plan statistics to quote in a document | `python3 $VT/vplan.py stats <db>` |
| A feature group as readable Chinese Markdown | `python3 $VT/vplan.py export-groups <db> --out=<dir>` |
