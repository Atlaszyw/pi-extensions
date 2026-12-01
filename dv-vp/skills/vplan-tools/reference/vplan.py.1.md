# vplan.py(1) — vPlan CLI Manual

## NAME

**vplan.py** — SQLite-backed vPlan CLI for verification planning workflow

## SYNOPSIS

```
python3 $VT/vplan.py <subcommand> [args...]
```

18 subcommands.  The vPlan is a persistent SQLite database (`.db`); the CSV is a
derived artifact, exported by `export-csv` and by a clean `validate`.  Same
command surface as the qsv/bash `vplan.sh` — see **SEE ALSO** for parity details.

## DESCRIPTION

**vplan.py** is the shared tooling for every stage of the verification-planning
workflow.  A vPlan is a 20-column table stored in a persistent SQLite database;
every operation is a transaction against it, and nothing outside `vplan.py` may
write the `.db` — `validate` verifies a content digest and reports any external
write as `external-write`.

**The Iron Law** forbids any direct editing of the vPlan `.db` — by hand, by
`sqlite3`, or by any tool other than this CLI.  Every write — adding features,
setting fields, renaming keys, deleting rows — goes through this CLI.
Validation runs on every write; a malformed column value, a bad ID, or a
duplicate key is rejected on the spot rather than discovered three stages later.

The tool requires **Python 3.8+**, standard library only.  No pip packages, no
external processes — `scan-rtl`, `gen-cov` and `export-groups` are Python subcommands of
`vplan.py`.

## SUBCOMMANDS

### Table Management

#### `init` — create an empty vPlan

```
python3 $VT/vplan.py init <db> [--force]
```

Creates a `.db` with only the authoritative 20-column table.
Refuses to overwrite an existing file without `--force`.

| Flag | |
|---|---|
| `--force` | overwrite existing file |

---

#### `merge` — combine per-worker tables from Stage 1 fan-out

```
python3 $VT/vplan.py merge --inputs=<f1.db,f2.db,...> --output=<db> [--prefix=<MOD>] [--report=<md>]
```

Accepts multiple `.db` files from parallel extraction workers, concatenates them,
deduplicates on **Sub_Feature + Description + Verification_Goal**, optionally
rewrites the module prefix, and writes the merged result.  Refuses an output
that already exists (exit 2).  The earliest input file wins; input order is
preserved.  Auto-exports `<output-name>.csv` beside the merged `.db`.

**Always pass `--report`** — without it, a dropped row is a number on stdout; with
it, every dropped Feature_ID and the row it merged into is recorded.

| Flag | Purpose |
|---|---|
| `--inputs=<.db,...>` | comma-separated input files (required) |
| `--output=<db>` | merged output file (required) |
| `--prefix=<MOD>` | rewrite module prefix on every Feature_ID |
| `--report=<md>` | write merge report with drop-detail |

---

### Row Operations

#### `add-feature` — append a row (Stage 1)

```
python3 $VT/vplan.py add-feature <db> --id=<FID> [--rtl-only] [column-flags...]
```

Appends one row to the vPlan.  `--id` is required; the Feature_ID is checked
against the grammar (`<MOD>.<GROUP>.<ITEM>[.<NN>]`, uppercase/digits/underscore)
and rejected if it duplicates an existing key.  Every column flag accepted by
`set-field` is also accepted here.

| Flag | |
|---|---|
| `--id=<FID>` | Feature_ID (required) |
| `--rtl-only` | sets `Req_Location` to `[RTL-only]`; mutually exclusive with `--req-loc` |
| `--req-loc=<s>` | spec section reference |
| `--req-location=<s>` | alias for `--req-loc` |
| `--spec-hash=<h>` | git hash of the spec revision |
| `--feature=<s>` | GROUP name |
| `--sub-feature=<s>` | ITEM + description |
| `--description=<s>` | free-text description |
| `--desc=<s>` | alias for `--description` |
| `--verification-goal=<s>` | what must be verified |
| `--goal=<s>` | alias for `--verification-goal` |
| `--pass-fail=<value>` | `Self-Checking`, `Signature Check`, `Check against RM`, `Assertion Check`, `Other` (case-sensitive) |

---

#### `set-field` — fill columns (Stages 2/3/4)

```
python3 $VT/vplan.py set-field <db> --id=<FID> --<column>=<value> [...]
```

Sets one or more column values on an existing row.  `--id` selects the row;
it does **not** rename it (use `rename-id` for that).  Enum columns are
validated immediately; `--method=quantum` fails before anything is written.

Multiple columns can be set in one invocation:

```
python3 $VT/vplan.py set-field vplan.db --id=ARB.REQ.GRANT --method=sim --priority=basic --level=unit
```

| Column flag | Values | Case |
|---|---|---|
| `--method=<v>` | `sim`, `formal`, `static`, `emulation`, `env` | insensitive |
| `--level=<v>` | `unit`, `block`, `defer`, `soc`, `subsystem` | insensitive |
| `--priority=<v>` | `basic`, `interactive`, `secondary` | insensitive |
| `--test-type=<v>` | `Directed Self-Checking`, `Directed Non-Self-Checking`, `Constrained-Random`, `ENV capability not specific test`, `Other` | **sensitive** |
| `--coverage-method=<v>` | `Testcase`, `Functional Coverage`, `Assertion Coverage`, `Code Coverage`, `N/A` | **sensitive** |
| `--missing-coverage=<v>` | free text — required when `Level` is `defer`/`soc`/`subsystem` | — |
| `--link-to-coverage=<v>` | `<pkg>.<x>_cg.<point>` format; separate multiples with space/comma/semicolon | — |
| `--cov=<v>` | free text — describe covergroup/coverpoint/bins/sampled signals | — |
| `--fv-type=<v>` | `assertion`, `cover`, `assumption`, `check`, `cover statement`, `observation`, `observation coverage` | insensitive |
| `--gen=<v>` | free text — stimulus generation approach | — |
| `--chk=<v>` | free text — checker/detection mechanism | — |
| `--tb-component=<v>` | free text — the TB component responsible | — |

---

#### `delete-feature` — remove a row (Stage 5)

```
python3 $VT/vplan.py delete-feature <db> --id=<FID>
```

Removes exactly one row, atomically.  Exits 2 if the ID does not exist —
a typo is never a silent no-op.

---

#### `rename-id` — rewrite primary keys

```
python3 $VT/vplan.py rename-id <db> --id=<FID> --to=<NEW>
python3 $VT/vplan.py rename-id <db> --prefix=<MOD> --to=<NEW>
```

Renames one row (`--id`) or every row under a module prefix (`--prefix`).
Refuses a target that is not a legal Feature_ID, and refuses a rename that
would collide with an existing key.  This is the only way to change a
Feature_ID; `set-field --id` selects rows, it does not rename them.

---

### Inspection

#### `query` — filter, project, and diff the table

```
python3 $VT/vplan.py query <db> [filters...]
```

The primary inspection tool.  All filters compose: each narrows the row set it
receives.  A filter that matches nothing produces zero rows (not the whole table,
as in `vplan.sh`).

| Flag | Purpose |
|---|---|
| `--rtl-only` | rows whose `Req_Location` is `[RTL-only]` |
| `--missing=<col>` | rows where `col` is empty: `tb`, `gen`, `chk`, `cov`, `coverage` |
| `--priority=<val>` | rows with this Priority |
| `--id=<FID>` | one row, exact match |
| `--fields=<A,B,...>` | project to these columns (default: `Feature_ID,Req_Location,Method,Level,Priority,Description`) |
| `--count` | emit only the row count |
| `--json` | emit a JSON array of objects (empty-string values become `null`) |
| `--group-by=<col>` | frequency distribution over `col`, sorted by count descending |
| `--sort=<col>` | sort output by column, ascending lexical order (applied after filters, before any output mode) |
| `--diff=<other.db>` | keyed diff against another vPlan: `-` baseline, `+` this plan, Feature_ID-sorted |
| `--since=<tag>` | diff against a snapshot taken with `snapshot --tag=<tag>` (shorthand for `--diff`) |

**`--since`** is equivalent to `--diff=<.vplan-snapshots>/<tag>.db`.  Use it for
gate queries: `query vplan.db --since=stage2`.

**`--sort`** applies to all output modes (`--fields`, `--json`, table format).
It is a no-op for `--count`, and harmless (redundant) for `--diff`.

**`--priority=basic`** is the RTL2 gate's basic-function regression list.

---

#### `validate` — run the lint

```
python3 $VT/vplan.py validate <db> [--covergroups=<file>] [--spec-hash=<hash>] [--seams=<report>]
```

Checks the `_meta` content digest first: a `.db` modified by anything other than
`vplan.py` fails with the `external-write` ERROR and exit 1, before any content
rule runs.  Then runs the lint categories across the full vPlan.  Exit 0 means
clean; exit 1 means at least one ERROR-level issue.  WARN and INFO issues are
printed but do not fail the gate.  On a clean run it auto-exports the review
CSV beside the `.db`.

The CSV-era structural pass is gone: a `.db` has no header to mistype, and
`import-csv` refuses a header that is not exactly the schema.

Four checks depend on optional arguments and are silently skipped without them:
`dangling-coverage-link` / `orphan-coverage` require `--covergroups=<file>`;
`stale-spec-hash` requires `--spec-hash=<hash>`; `seam-missing` requires
`--seams=<report>`.

Output ends with a **blindspot section** naming every category that could not
have fired and why.

| Flag | Purpose |
|---|---|
| `--covergroups=<file>` | file listing known covergroup names (one per line) |
| `--spec-hash=<hash>` | current spec hash to compare against `Spec_Hash` column |
| `--seams=<report>` | seam-scan report; adds the `seam-missing` WARN |

---

#### `stats` — distribution summary with digest

```
python3 $VT/vplan.py stats <db>
```

Prints frequency tables for `Method`, `Level`, `Priority`, and `Coverage_Method`,
then an 8-char hex digest.  Embed the digest in a stage report; at the next gate,
re-run `stats` and compare digests.  Equal = every number is still true.

---

#### `stage-columns` — column fill status

```
python3 $VT/vplan.py stage-columns <db> [--stage=N]
```

Reports which columns a stage owns and how many rows have them filled.  This is
what a gate reads to decide whether the stage that just finished actually
finished.

---

#### `explain` — print lint predicate and fix

```
python3 $VT/vplan.py explain [<category>...]
```

No argument prints all 25 categories.  Each prints the exact firing predicate
(not a description of it) and the fix.  Useful when `validate` reports an issue
whose name is familiar but whose details you need.

---

#### `columns` — print column schema

```
python3 $VT/vplan.py columns
```

Prints the 20-column table (name, flag, aliases, stage, legal values), plus the
literal `Feature_ID` and `Link_to_Coverage` regexes.

---

### Gate Operations

#### `snapshot` — freeze the table

```
python3 $VT/vplan.py snapshot <db> --tag=<name>
python3 $VT/vplan.py snapshot <db> --list
```

Copies the `.db` into `.vplan-snapshots/<name>.db` and exports the `<name>.csv`
review view beside it.  Later, `query --since=<name>` diffs against the tag's
`.db`.  `--list` prints all snapshots with row counts and digests.

---

### CSV Bridge

#### `export-csv` — export the review CSV

```
python3 $VT/vplan.py export-csv <db> [--out=<csv>]
```

Exports the review CSV — the gate / tool-chain view of the plan.  Defaults to
`<db-name>.csv` beside the `.db`.  A clean `validate` and `merge` do this
automatically; `snapshot` exports one per tag.

#### `import-csv` — migrate a legacy CSV into the store

```
python3 $VT/vplan.py import-csv <old.csv> --output=<db>
```

Migrates a legacy CSV vPlan into the `.db` store.  The header must be exactly
the schema — missing or extra columns are listed and it exits 2.  The CSV-era
structural checks (`bad-header`, `malformed-csv`) live here now.

---

### Auxiliary subcommands (Python, part of `vplan.py`)

#### `scan-rtl` — Pass-2 RTL reverse-scan

```
python3 $VT/vplan.py scan-rtl <rtl.sv...> [--survey] [--kinds=fsm,fallback,param,error,uninit-q,timing,cdc]
```

Seven classes of mechanical grep locate FSM states, fallback `default:` branches,
parameter spaces, error paths, post-reset uninitialised registers, timing
comments, and CDC crossings.  You still trace each hit back to a spec origin.
`--survey` produces a structural inventory: modules, clocks, parameters,
includes, and lexical archetype hints.

---

#### `gen-cov` — coverage skeleton generator

```
python3 $VT/vplan.py gen-cov <db> --out=<dir> [--split] [--pkg=<name>] [--module=<name>]
```

Generates `.sv` covergroup/SVA skeleton files from the vPlan.  `--split` emits
one `.svh` fragment per covergroup/SVA group plus an including top, so parallel
fill agents never write the same file.  A missing `.db` exits 2.

---

#### `export-groups` — one Chinese-structured Markdown file per feature group

```
python3 $VT/vplan.py export-groups <db|csv> --out=<dir> [--fields=<A,B>]
```

Splits the vPlan into one readable `.md` file per feature group, where a group
is the first two segments of the `Feature_ID` (`<MOD>.<GROUP>`).  The document
structure is **Chinese** — the file heading, the summary-table headers, the
per-feature bullet labels, the `Method`/`Level`/`Priority`/`Coverage_Method`
enum values and the distribution line all render in Chinese; Feature_IDs and
coverage names stay as the identifiers they are.  The layout is **compact**:
a summary table for a quick scan, then one short section per feature listing
only its non-empty detail fields (`Spec_Hash` and the summary-table columns are
omitted), with `Description` and `Verification_Goal` rendered as paragraphs.
`--fields` trims which detail fields appear.  Rows whose ID has no group
segment fall into `_unclassified.md`; an `index.md` in `--out` links every
group with its feature count.  Accepts the `.db` truth source or a legacy CSV
directly.  Read-only — it never writes the vPlan.

| Flag | Purpose |
|---|---|
| `--out=<dir>` | output directory (created if absent; required) |
| `--fields=<A,B>` | detail fields to render per feature (default: all except `Spec_Hash`) |

---

## EXIT STATUS

| Code | Meaning |
|---|---|
| 0 | Success — command completed, lint clean |
| 1 | Lint found one or more ERROR-level issues (`validate` only), or the content digest failed (`external-write`) |
| 2 | Usage error — bad flag, missing argument, unknown ID, missing `.db` (`gen-cov`), a `.csv` passed to a data command, or `merge` output already exists |

## EXAMPLES

### Building a vPlan from scratch (Stage 1)

```bash
# Create the empty table
python3 $VT/vplan.py init vplan.db

# Add features, one at a time — write discipline
python3 $VT/vplan.py add-feature vplan.db --id=ARB.REQ.SINGLE_REQ.01 \
  --feature="Request Arbitration (REQ)" \
  --sub-feature="SINGLE_REQ - single request with no contention" \
  --desc="When exactly one requestor asserts, grant within 2 cycles" \
  --goal="Verify one-hot grant equals active requestor" \
  --pass-fail="Assertion Check" \
  --req-loc="spec §3.1"

# RTL-only features get the tag
python3 $VT/vplan.py add-feature vplan.db --id=ARB.REQ.IDLE_DEFAULT.01 \
  --desc="Default arbitration in IDLE state" \
  --rtl-only

# Validate between groups
python3 $VT/vplan.py validate vplan.db
```

### Assigning method and level (Stage 2)

```bash
python3 $VT/vplan.py set-field vplan.db --id=ARB.REQ.SINGLE_REQ.01 \
  --method=sim --level=unit --priority=basic \
  --coverage-method="Assertion Coverage" --test-type="Constrained-Random"

python3 $VT/vplan.py set-field vplan.db --id=ARB.REQ.IDLE_DEFAULT.01 \
  --method=formal --level=unit --priority=interactive \
  --test-type=Other --fv-type=assertion
```

### Querying the plan

```bash
# Every basic-feature regression item, sorted by ID
python3 $VT/vplan.py query vplan.db --priority=basic --sort=Feature_ID

# RTL-only features
python3 $VT/vplan.py query vplan.db --rtl-only

# What needs TB architecture still? (unit/block features with no TB_Component)
python3 $VT/vplan.py query vplan.db --missing=tb

# JSON for downstream scripts
python3 $VT/vplan.py query vplan.db --json | jq 'sort_by(.Feature_ID)'

# Gate: what changed since Stage 2?
python3 $VT/vplan.py query vplan.db --since=stage2
```

### Gate commands at every stage

```bash
python3 $VT/vplan.py validate vplan.db                 # lint
python3 $VT/vplan.py stage-columns vplan.db --stage=2  # fill status
python3 $VT/vplan.py stats vplan.db                    # digest for report
python3 $VT/vplan.py snapshot vplan.db --tag=stage2    # freeze
```

## FILES

| Path | Purpose |
|---|---|
| `vplan.db` | the vPlan — the canonical SQLite store on disk |
| `vplan.csv` | the derived review CSV, exported by `export-csv` / a clean `validate` |
| `.vplan-snapshots/` | snapshot directory created by `snapshot` (`<tag>.db` + `<tag>.csv`) |
| `$VT/vplan_schema.tsv` | authoritative column definitions |
| `$VT/vplanlib/` | implementation modules (store, commands, lint, schema, explain) |

## ENVIRONMENT

**No environment variables are read.**  The tool resolves its schema file
(`vplan_schema.tsv`) relative to `vplan.py`'s own directory.  `scan-rtl`,
`gen-cov` and `export-groups` are Python subcommands of `vplan.py` and need
nothing further.

## DIAGNOSTICS

| Message pattern | Cause |
|---|---|
| `ERROR: no such vPlan: ...` | `.db` file does not exist |
| `ERROR: ... is not a SQLite vPlan (.db) -- it looks like a CSV. Use \`import-csv\`...` | a `.csv` path passed to a data command |
| `[ERROR] external-write` | `.db` content differs from the `vplan.py` content digest — modified outside the CLI |
| `ERROR: header does not match the schema` | `import-csv` header differs from the 20 authoritative columns |
| `ERROR: Feature_ID does not match ...` | ID violates grammar — must be `<MOD>.<GROUP>.<ITEM>[.<NN>]` |
| `ERROR: Feature_ID already exists: ...` | duplicate key in `add-feature` |
| `ERROR: Feature_ID not found: ...` | target row does not exist in `set-field`/`delete-feature` |
| `ERROR: --rtl-only and --req-loc are mutually exclusive` | both flags passed to `add-feature` |
| `ERROR: rename would produce an illegal Feature_ID` | `rename-id --to` violates grammar |
| `ERROR: rename would collide with existing ...` | rename target already exists |
| `ERROR: <output> already exists` | `merge` output (or `import-csv --output`) already exists |
| `ERROR: unknown flag: ...` | unrecognised flag to any subcommand |
| `ERROR: no such column: ...` | `--sort`/`--fields`/`--group-by` references unknown column |
| `ERROR: unknown subcommand: ...` | first argument is not a recognised subcommand |

## LINT CATEGORIES

25 lint categories.  Run `explain <category>` for the exact predicate and fix.
(`external-write` is not a lint category — it is the digest gate `validate` runs
before the content rules; see `reference/lint-categories.md`.)

| # | Category | Severity | What it checks |
|---|---|---|---|
| 1 | `missing-feature-id` | ERROR | Feature_ID is empty |
| 2 | `bad-feature-id` | ERROR | ID violates grammar |
| 3 | `duplicate-feature-id` | ERROR | two rows share the same ID |
| 4 | `missing-sub-feature` | WARN | Feature set but Sub_Feature empty on ≥3-seg ID |
| 5 | `mixed-module-prefix` | WARN | IDs do not share first segment |
| 6 | `gap-no-coverage` | ERROR | FC/AC method but Link_to_Coverage empty |
| 7 | `gap-no-tb` | WARN | unit/block level, not N/A, but TB_Component empty |
| 8 | `defer-no-pointer` | ERROR | deferred level but Missing_Coverage empty |
| 9 | `formal-code-coverage` | WARN | formal method with Code Coverage |
| 10 | `static-percentage-coverage` | WARN | static method with percentage coverage |
| 11 | `cr-signature-check` | WARN | constrained-random test with Signature Check |
| 12 | `basic-deferred` | ERROR | priority=basic and level=defer/soc/subsystem |
| 13 | `priority-missing` | WARN | Priority empty but Method/Level set |
| 14 | `basic-not-covered` | WARN | priority=basic but Coverage_Method=N/A |
| 15 | `test-type-missing` | WARN | Test_Type empty despite stim method |
| 16 | `check-without-cover` | ERROR | assertion/check has no sibling cover row |
| 17 | `bad-coverage-name` | WARN | link name violates convention |
| 18 | `dangling-coverage-link` | ERROR | link name not found in covergroup list (needs `--covergroups`) |
| 19 | `orphan-coverage` | INFO | covergroup in list not referenced by any row |
| 20 | `stale-spec-hash` | WARN | Spec_Hash differs from `--spec-hash` argument |
| 21 | `gen-missing` | WARN | stim method assigned but Gen empty, level not deferred |
| 22 | `chk-missing` | WARN | Method/Level assigned but Chk empty, level not deferred |
| 23 | `cov-missing` | WARN | FC/AC method but Cov empty |
| 24 | `impl-detail-lang` | WARN | Description/Sub_Feature/Verification_Goal contains implementation lexemes |
| 25 | `seam-missing` | WARN | ≥2 groups but seam report missing or not covering every pair (needs `--seams`) |

### Stage-aware checks

- `priority-missing` fires only once `Method` or `Level` is set — mid-flow
  half-filled plans do not drown in warnings.
- `gap-no-tb` is informational before Stage 4, actionable after.

### Blindspot section

After the issues, `validate` prints every category that could not have fired and
why (e.g. "`cov-missing`: no row has Coverage_Method in (Functional Coverage,
Assertion Coverage)").  A green run with many blindspots means nothing was
checked — an empty table, or a missing optional argument (`--covergroups`,
`--spec-hash`, `--seams`).

## SEE ALSO

- `reference/column-schema.md` — every column's flag, aliases, and legal values
- `reference/commands.md` — quick-reference command table
- `reference/parity.md` — every difference from the qsv/bash `vplan.sh`
- `reference/stats.md` — digest mechanics and staleness
- `reference/scan-rtl.md` — Pass-2 RTL reverse-scan reference
- `reference/lint-categories.md` — detailed lint category documentation
- `reference/module-architecture.md` — internal module layering
- `vplan-tools` (this skill) — the Python/SQLite-based shared vPlan CLI
- `extracting-verification-features` (sibling skill) — Stage 1 methodology
- `verification-planning` (sibling skill) — end-to-end VP orchestrator
