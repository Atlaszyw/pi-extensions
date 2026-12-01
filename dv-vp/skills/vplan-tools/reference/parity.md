# Parity with `vplan.sh`

`vplan.py` is a CLI-compatible replacement for the qsv/bash `vplan.sh`: same
subcommands, same flags, same exit codes. The one deliberate difference is
storage: the vPlan now lives in a persistent SQLite store (`.db`); the CSV is a
derived artifact, exported with `export-csv` (manually or at gates). This file
lists every place the two tools do **not** agree, and why.

The list below was measured against the CSV era of `vplan.sh`: a differential
harness ran 64 command invocations -- every subcommand, every filter, every
error path -- through both tools and compared stdout, stderr, exit status and
the resulting CSV byte for byte. 54 were identical. The 10 below are the rest.

## Storage — the migration changes what callers hand over

The `.db` migration (2026-08-01) is the one break from the old interface:

* Every data command takes `<db>`, not `<csv>`: `init`, `add-feature`,
  `set-field`, `delete-feature`, `rename-id`, `query`, `validate`,
  `stage-columns`, `stats`, `snapshot`, `merge`, `gen-cov`.
* Passing a `.csv` path to a data command exits 2 and names `import-csv`:
  `ERROR: <file> is not a SQLite vPlan (.db) -- it looks like a CSV. Use
  `import-csv` to migrate an old CSV plan.`
* New commands with no `vplan.sh` counterpart: `export-csv <db> [--out=<csv>]`
  (the review view, default `<db-name>.csv` beside the `.db`) and
  `import-csv <old.csv> --output=<db>` (migration in; the header must be
  exactly the schema, or the missing/extra columns are listed and it exits 2).
* `validate` checks a `_meta` content digest before any content rule: a `.db`
  written by anything other than `vplan.py` fails with the `external-write`
  ERROR, exit 1. On a clean run it auto-exports the review CSV.
* `snapshot <db> --tag=X` writes `.vplan-snapshots/X.db` plus the `<X>.csv`
  review view; `--list` reads the tags; `query --since=<tag>` diffs against the
  tag's `.db`.
* `merge --inputs=<f1.db,f2.db,...>` refuses an output `.db` that already
  exists (exit 2) and auto-exports `<output-name>.csv`.
* Exit codes tightened at the edges: `gen-cov` on a missing `.db` exits 2
  (the old wrapper returned 1); `import-csv` rejects a bad header with exit 2.

## The exported CSV is deterministic, not byte-identical to `vplan.sh`

After the full 17-command build/edit sequence the two `vplan.csv` files were
`cmp`-identical in the CSV era — a plan could be handed between the two tools at
any point. That property is now carried by `import-csv`: a CSV exported from a
`.db` and re-imported reproduces the same rows and columns (the digest is
recomputed on import), and `export-csv` emits the same schema-order columns the
old tool wrote.

## Fixed defects (the CSV interface behaves differently, on purpose)

| # | `vplan.sh` | `vplan.py` |
|---|---|---|
| 1 | **A filter matching zero rows is silently dropped.** Each filter was a separate `qsv search` whose non-zero exit on "no match" skipped the swap that installed its result, leaving the unfiltered table. `query --priority=zzz --count` answered with the whole plan's row count. | The filter applies. Zero matches means zero rows. |
| 2 | **`--group-by` ignores every filter.** The frequency was computed over the whole file while `TOTAL` was the filtered count, so the buckets did not add up to the total printed beneath them. `SKILL.md` documented them as composing. | The frequency is taken over the filtered rows. |
| 3 | **`rename-id --to` accepts an illegal ID.** The rewrite was `sed 's/^OLD,/NEW,/'` with no check; `--to='not an id'` wrote `not` into the primary key and exited 0. | The target ID is checked against the `Feature_ID` grammar before anything is written. |
| 4 | **The gate-blindspot section is mangled.** `vplan_lint.awk` printed it to stdout, where `cmd_validate`'s formatter treated each line as an issue record: `[  cov-missing  no feature...]  (row 0)`. | Printed as its own section, after the issues and before the count. |
| 5 | **`stats` collapses value and count into one column.** `awk '{printf "%-16s %s", $1, $2}'` was fed `sim,2` as a single whitespace field, so `$2` was empty: `  Functional       Coverage,2`. | Two columns: `  Functional Coverage  2`. The digest is unaffected -- it is computed from the frequency, not from this rendering. |
| 6 | **`query --json` writes qsv progress lines to stderr** (`Enum list generated for field 'Method' (2 value/s)`, twice per field). | Nothing on stderr. stdout is byte-identical. |
| 7 | **`--diff` labels the compared file as the addition** and emits the header as an added row. With `--since=<tag>`, `+` marked the *old* snapshot's version. | `-` is the baseline (the compared file / the tag), `+` is this plan. No header row. |
| 8 | **A field containing a newline is truncated on write.** Values passed through a line-based `key=value` temp file; everything after the first newline was dropped with no message. | `csv` module in, `csv` module out. Newlines, commas and quotes round-trip. |
| 9 | **Writing to a file with a mistyped header succeeds.** `add-feature` appended with `>>` and `set-field` edited in place, so a header `validate` calls fatal was still writable. | Refused, exit 2, file untouched. |
| 10 | **JSON values are type-inferred.** `qsv tojsonl` turned a `Feature_ID` of `12.34` into a JSON number. | Always a string, or `null` for empty. |

## The one difference that is not a fix

**`vplan.sh`'s `stats` digest depends on the shell's locale.** The digest is
built by piping frequency output through `sort`, which collates by
`LC_COLLATE`. On the same table:

```
LC_ALL=C            digest b9ece7b9
LC_ALL=en_US.UTF-8  digest c0666b42
```

The digest exists so a number quoted in a Stage 2 report can be re-checked at
the Stage 4 gate. A value that changes with the environment cannot do that job.

`vplan.py` sorts by code point, so its digest **equals `vplan.sh`'s under
`LC_ALL=C`** and does not move otherwise. `test_vplan_extra.sh` pins a literal
digest read off `LC_ALL=C bash vplan.sh`, not off this tool.

**Consequence:** a document holding a digest produced by `vplan.sh` under a
UTF-8 locale will mismatch. Re-run `stats` once and re-paste. There is no way to
be compatible with both values.

## Not changed

* Enum checking, case sensitivity per column, and the exact rejection message.
* Every lint category name, severity and message string.
* Issue ordering (`ERROR`, `INFO`, `WARN`, then row number).
* `explain` output, character for character.
* `columns` output, including the POSIX spelling of both regexes.
* The `snapshot` digest (which depends only on the row count, in both tools).
* `merge` dedup key, survivor and row ordering.

## How this was measured

* `test_vplan_py.sh` -- the 135 assertions from `vplan-tools`, with the
  invocation swapped. 135 pass.
* `test_vplan_extra.sh` -- 24 assertions the inherited suite does not make.
  Each one was written because a mutation survived, and each was confirmed to go
  red when the code it covers is broken.
* The differential harness described above.

20 mutations were applied to this implementation. 13 were killed by the
inherited suite; 2 were equivalent mutants (`set-field --id` writing the value
it selected on is a no-op; `save` writing `self.header` is a no-op because the
write path refuses a non-schema header); the remaining 6 were killed only after
`test_vplan_extra.sh` was added. Those 6 gaps exist in `vplan-tools`' suite too.
