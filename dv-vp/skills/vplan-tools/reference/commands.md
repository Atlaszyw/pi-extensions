# vplan.py — Command Reference

Every subcommand with its flags. All boolean flags are `--flag` (not `--flag=true`).
`<db>` means the persistent SQLite vPlan (`.db`), created by `init` and written only by
`vplan.py`. The CSV is derived: `export-csv` produces it, `import-csv` consumes it.

| Command | Purpose |
|---|---|
| `python3 $VT/vplan.py init <db> [--force]` | Create an empty `.db` from the authoritative schema (column names guaranteed correct) |
| `python3 $VT/vplan.py add-feature <db> --id=<FID> [--req-loc=<s> \| --rtl-only] [any other column flag]` | Stage 1: append a row. Accepts every column flag `set-field` does, canonical or alias — see `reference/column-schema.md`. ID format, duplicates, and enums are validated on write; `--rtl-only` and `--req-loc` are mutually exclusive |
| `python3 $VT/vplan.py delete-feature <db> --id=<FID>` | Remove one row — a Stage 5 review finding that a feature was imagined. Atomic (single transaction), and exits 2 on an ID that is not there rather than reporting success. **Never rebuild the table to drop a row**: `init --force` empties the live plan before the first row is restored |
| `python3 $VT/vplan.py set-field <db> --id=<FID> --<col>=<val> [...]` | Stages 2/3/4: fill columns. `--<col>` is the column name lowercased with hyphens (`--method=<val>`, `--priority=<val>`, `--link-to-coverage=<val>`, `--cov=<val>`, `--gen=<val>`, `--chk=<val>`, `--tb-component=<val>`); enum columns are validated automatically |
| `python3 $VT/vplan.py rename-id <db> (--id=<FID> \| --prefix=<MOD>) --to=<new>` | Rewrite the primary key: one row, or every ID under a module prefix (a block rename after a spec freeze). Refuses a target that is not a legal `Feature_ID`, and refuses a rename that would collide with an existing key. **Reach for this instead of rebuilding the table** — `set-field --id` only *selects* a row, and the rebuild that fills that gap has to `init --force` over the live plan before restoring it row by row |
| `python3 $VT/vplan.py query <db> [--rtl-only] [--missing=tb\|gen\|chk\|cov] [--priority=basic\|interactive\|secondary] [--id=<FID>] [--count] [--json] [--fields=<C1,C2>] [--group-by=<COL>] [--diff=<other.db>]` | Compact query, so you never have to read the whole store: list `[RTL-only]` rows, find rows missing TB/coverage, filter by priority, count, project columns, count by value, or diff two plans |
| `python3 $VT/vplan.py merge --inputs=<f1.db,f2.db,...> --output=<db> [--prefix=<MOD>] [--report=<md>]` | Combine the per-worker `.db` files a Stage 1 fan-out produced. Refuses an output that already exists (exit 2). Two rows collapse only when **Sub_Feature, Description and Verification_Goal are all equal** — a shared item name alone is not a duplicate. The earliest input file wins, input order is preserved, and `--report` lists every dropped Feature_ID. Always pass `--report`: without it a dropped row is a number on stdout. Auto-exports `<output-name>.csv` beside the merged `.db` |
| `python3 $VT/vplan.py validate <db> [--covergroups=<f>] [--spec-hash=<h>] [--seams=<seam_scan_report.md>]` | Verify the `_meta` content digest first (a `.db` written outside `vplan.py` fails with the `external-write` ERROR, exit 1, before any content rule), then run the lint — the same checks every stage gate runs; any ERROR exits 1. `--seams` adds the `seam-missing` WARN, which validates that every cross-group pair has a verdict in the seam report. On a clean run auto-exports the review CSV beside the `.db` |
| `python3 $VT/vplan.py columns` | Print the column table below at runtime, plus the literal `Feature_ID` and `Link_to_Coverage` regexes (no file to read) |
| `python3 $VT/vplan.py stage-columns <db> [--stage=N]` | Which columns a stage owns and how many rows have them filled, with the conditional ones flagged. This is what a gate reads to decide whether the stage that just finished actually finished |
| `python3 $VT/vplan.py explain [<category> ...]` | Print the exact firing predicate and the fix for a lint category; no argument prints all of them |
| `python3 $VT/vplan.py stats <db>` | Canonical distribution summary + an 8-char digest, for a prose deliverable to embed verbatim |
| `python3 $VT/vplan.py snapshot <db> --tag=<name> \| --list` | Freeze the `.db` under a tag at a gate (writes `.vplan-snapshots/<tag>.db` + `<tag>.csv` review view); `--list` reads the tags; `query --since=<tag>` then answers what moved |
| | **Dispatch auditing** (manual): after a subagent ran, audit its transcript: |
| | `grep 'csv\.writer\|DictWriter\|sed -i.*\.csv\|sqlite3.*\.db' <transcript>.jsonl` — Iron Law breach |
| | `jq -r '.input.file_path' <transcript>.jsonl \| while read f; do [[ "$f" =~ ^(allowed/path)... ]]; done` — boundary check |
| `python3 $VT/vplan.py scan-rtl <file.sv...> [--survey] [--kinds=fsm,fallback,...]` | Pass-2 RTL reverse-scan (Python-based). Seven grep-class hits (FSM, fallback, param, error, uninit-q, timing, CDC); survey mode produces structural inventory and archetype hints |
| `python3 $VT/vplan.py gen-cov <db> --out=<dir> [--split] [--pkg=<name>] [--module=<name>]` | Coverage-code skeleton generator (vPlan → covergroup/SVA `.sv`). `--split` emits one `.sv` fragment per covergroup/SVA group plus an including top, so parallel fill agents never write the same file. A missing `.db` exits 2 |
| `python3 $VT/vplan.py export-csv <db> [--out=<csv>]` | Export the review CSV — the gate / tool-chain view of the plan. Defaults to `<db-name>.csv` beside the `.db`; a clean `validate` and `merge` do this automatically |
| `python3 $VT/vplan.py import-csv <old.csv> --output=<db>` | Migrate a legacy CSV vPlan into the `.db` store. The header must be exactly the schema (missing or extra columns are listed, exit 2); the old CSV-era structural checks live here now — there is no header on a `.db` to mistype |
| `python3 $VT/vplan.py export-groups <db\|csv> --out=<dir> [--fields=<A,B>]` | Read-only Markdown export: one `.md` file per feature group (the first two `Feature_ID` segments), plus an `index.md` linking them. **中文结构 + 紧凑布局**: headings, column labels, the distribution line and the common enum values (Method/Level/Priority/Coverage_Method) render in Chinese; each feature is one short section listing only its non-empty detail fields (Spec_Hash and the summary-table columns are omitted), with `Description`/`Verification_Goal` as paragraphs. Accepts the `.db` truth source or a legacy CSV directly |

Validation-on-write means the gate's lint is pulled forward to the moment of writing: a
malformed value exits non-zero on the spot instead of surfacing three stages later.

`--priority=basic` is worth calling out: **that query is the RTL2 gate's basic-function
regression list.** It is what turns "have we passed the basic features?" from an argument
into a command.

## Differences from `vplan.sh`

`reference/parity.md` is the complete list. The four that change what a caller
sees most often:

* A filter that matches nothing returns nothing. `vplan.sh` returned the whole
  table.
* `--group-by` is taken over the filtered rows, so the buckets add up to `TOTAL`.
* `--diff` / `--since` label the compared file (or the tag) `-` and this plan
  `+`, and emit no header row.
* `rename-id --to` refuses a target that is not a legal `Feature_ID`.
