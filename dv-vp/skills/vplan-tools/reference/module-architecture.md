# Module Architecture

```
vplan.py              CLI: dispatch, and nothing else
vplan_schema.tsv      the column set — shared byte-for-byte with the vplan-tools-py sibling
vplanlib/
  schema.py           reads vplan_schema.tsv; flag resolution, enum checking
  store.py            the persistent SQLite store (WAL); the content digest
  lint.py             the 25 lint categories, one SELECT each
  commands.py         one function per subcommand
  explain.py          the firing predicate and fix for each category
  scan.py             scan-rtl subcommand — Pass-2 RTL reverse-scan
  gencov.py           gen-cov subcommand — coverage skeleton generator
  export.py           export-groups subcommand — per-group Chinese Markdown export
```

`scan-rtl`, `gen-cov` and `export-groups` are Python subcommands of `vplan.py`.
None of them writes the vPlan.

## The schema is read, never restated

`vplan_schema.tsv` declares the column set, each column's CLI flag and aliases,
its owning stage, and its legal values. Everything downstream derives from it:
the `init` DDL, the flags `add-feature` and `set-field` accept, the enum
check, `columns`, `stage-columns`, and the DDL of the SQLite table.

Nothing in `vplanlib/` hardcodes a column name, a flag spelling or an enum
member. Adding a column is one line in that file. If it ever stops being one
line, a second copy of the truth has grown somewhere.

## One table, two views of it

```sql
CREATE TABLE vplan (ord INTEGER PRIMARY KEY, "Feature_ID" TEXT NOT NULL DEFAULT '', ...);
CREATE VIEW  vrow  AS SELECT ord, ord + 1 AS rown, trim("Feature_ID", ...) AS "Feature_ID", ... FROM vplan;
```

* **`vplan`** holds values exactly as written. A write is lossless — leading
  whitespace that arrived via `import-csv` is preserved rather than quietly
  normalised.
* **`vrow`** holds them trimmed, and carries `rown` (the display row number,
  which is what lint messages cite). Queries and lint read this, which is how the
  lint keeps the whitespace tolerance it has always had.

Two derived tables exist because their content is a parse, not a projection
(they are `TEMP` — rebuilt per open, never persisted):

* **`fid`** — one row per feature: the ID, whether it matches the grammar, its
  segment count, its first three segments, and its base ID (`.NN` and `.COVER`
  stripped). Every rule that reasons about the ID shape joins this.
* **`link_ref`** — one row per coverage name mentioned in `Link_to_Coverage`,
  which is a multi-valued field separated by commas, semicolons or whitespace.
  `bad-coverage-name`, `dangling-coverage-link` and `orphan-coverage` are all
  joins against it.

`covergroup` is filled from `--covergroups` when that flag is given, and stays
empty otherwise — which is why those two categories go quiet rather than firing
on everything.

## A lint rule is a row, not a function

```python
Rule("ERROR", "gap-no-coverage",
     'SELECT rown, "Feature_ID" AS fid, "Coverage_Method" AS cm FROM vrow'
     " WHERE \"Coverage_Method\" IN ('Functional Coverage','Assertion Coverage')"
     "   AND \"Link_to_Coverage\" = ''",
     "Coverage_Method={cm} but Link_to_Coverage is empty")
```

The query names the columns the message interpolates; `run()` formats one from
the other. The severity, the predicate and the sentence that explains it sit on
three consecutive lines. In the awk implementation they were a category name in
one file, a conditional two hundred lines into another, and a `printf` string
inside it.

Cross-row rules are ordinary SQL: `duplicate-feature-id` is a correlated
`MIN(rown)`, `mixed-module-prefix` is a `GROUP BY` with the majority picked in a
CTE, `check-without-cover` is a `NOT IN` between two CTEs over `fid.base`.

## Writes go through one door

Every write is a single SQLite transaction against the `.db` file (WAL mode,
so a crash midway cannot leave a half-written plan). Before committing,
`Store.commit` refreshes the `_meta` content digest — a SHA-256 over the table
content — and `validate` verifies it before any content rule runs. Anything
written by a process other than `vplan.py` (a hand-rolled `sqlite3` session, a
`Write`/`Edit` on the file) trips `external-write`: the Iron Law is enforced at
the content level, not just by documentation.

The CSV is never written by `vplan.py`'s data path. `export-csv` derives it
from the `.db` (also automatic after a clean `validate`, `merge` and
`snapshot`); `import-csv` is the one migration door in, and it refuses a header
that is not exactly the schema — the CSV-era structural checks live there now.

## Where the process boundary went

The qsv/bash version spent one process per operation and passed state through
temp files: `qsv search | qsv select | qsv count`, a `key=value` file between the
flag parser and the CSV writer, a `\x1F`-delimited record format between the CSV
reader and the lint. Each boundary was a place a value could be reinterpreted,
and two of them were: a newline truncated a field, and a non-zero exit from a
filter that matched nothing was read as "leave the table alone".

Here there is one process, one persistent database, and one write door.
