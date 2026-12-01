# vplan-tools: runtime issues

**Date:** 2026-07-28
**Status:** current
**Suite:** `test_vplan.sh` — 91 assertions, 91 pass

Findings from an audit of what the tooling actually enforces at runtime, versus
what `SKILL.md` claims it enforces. Five defects were found and fixed; the open
items and the coverage gaps that let all five survive are recorded below.

Every defect here shares one failure shape: **silent acceptance**. None of them
produced an error, a non-zero exit, or a wrong-looking table. They widened what
the tool would accept and said nothing.

---

## 1. Fixed

### 1.1 Feature_ID format validation was inoperative

**Severity: high.** The primary key had no enforced format.

```
$ bash vplan.sh add-feature v.csv --id=MODXA01     # accepted (exit 0)
$ bash vplan.sh add-feature v.csv --id=MODxAx01    # accepted (exit 0)
$ bash vplan.sh add-feature v.csv --id="MOD A 01"  # accepted (exit 0)
```

**Root cause.** `FID_RE='^[A-Z0-9]+(\.[A-Z0-9_]+){1,3}$'` is passed to awk with
`-v`. In an awk *string*, `\.` is an invalid escape: awk warns, drops the
backslash, and the pattern becomes `(.[A-Z0-9_]+)` — any character as the
separator, not a dot. (Inside an awk *regex literal* `/\./` the same sequence is
legal, which is why the `.awk` files were unaffected.)

**Blast radius.** `rename-id --prefix` matches on the dot boundary, `base_id()`
splits on the trailing `.NN`, and `mixed-module-prefix` compares leading
segments. All three assume a format nothing was enforcing.

**Symptom that was visible the whole time.** Every write printed
`awk: warning: escape sequence \. treated as plain .` to stderr. It was never
acted on.

**Fix.** Character class instead of escape — `[.]` is a literal dot inside a
bracket expression and is not an escape sequence at all:

```
FID_RE='^[A-Z0-9]+([.][A-Z0-9_]+){1,3}$'
```

**Tests.** `test_feature_id_validation` (three malformed IDs now rejected),
`test_no_awk_warnings_on_write` (asserts stderr carries no warning — the warning
was this defect's only external signal).

### 1.2 Link_to_Coverage format validation, same defect

`COV_RE` carried the same `\.` escape, so `pkgXarb_cgYcp_grant` passed
`bad-coverage-name`. Same fix, same reasoning.

**Test.** `test_coverage_link_format`.

### 1.3 add-feature accepted duplicate Feature_IDs

**Severity: high.** `SKILL.md` states "ID, duplicates, and enums validated on
write". The duplicate check did not exist in the code.

```
$ bash vplan.sh add-feature v.csv --id=MOD.A.01   # exit 0
$ bash vplan.sh add-feature v.csv --id=MOD.A.01   # exit 0 — second row written
```

`validate` still reported `duplicate-feature-id` afterwards, so the table was
recoverable — but only for someone who ran the lint before the next stage
consumed the table.

**Fix.** New shared engine `vplan_id_check.awk`, called by both wrappers before
the write. It reads the `vplan_read.awk` output stream rather than the CSV, so
there is no second quote-handling implementation.

**Test.** `test_add_feature_duplicate_refused`, plus
`test_duplicate_id_lint_still_fires` — the lint category is now only reachable
via a hand-built table, which is the case it exists for.

### 1.4 rename-id accepted collisions

**Severity: high.** Renaming onto an existing ID silently merged two rows'
identities.

```
$ bash vplan.sh rename-id v.csv --id=MOD.X.01 --to=MOD.X.02   # exit 0
```

`cmd_rename` collected every existing ID into `$all` and then never compared
against it — a collected-but-unused variable, the signature of an unfinished
implementation.

**Fix.** A target ID collides when it already exists **and** is not itself being
renamed away (a row being renamed frees its ID, so a whole-prefix rename is not
a self-collision).

**Tests.** `test_rename_collision_refused` and
`test_rename_swap_is_not_a_collision` — the second guards against a check that
is too eager.

### 1.5 The two wrappers disagreed on the no-argument case

| | `vplan.sh` | `vplan.sh` |
|---|---|---|
| no argument | `ERROR: unknown subcommand: <none>`, exit 2 | usage, exit 0 |
| `help` | usage, exit 0 | usage, exit 0 |
| unknown subcommand | error, exit 2 | error, exit 2 |

**Fix.** `.sh` now treats no-argument as a usage request (exit 0), matching
`.csh`, its own `help`, and the sibling CLIs `dvmas.sh` / `rampup.sh`. An
unknown subcommand still exits 2.

---

## 2. Open

### 2.1 An unrecognised column reads as empty and the lint passes

Renaming the header `Level` to `Levl` takes the table from `2 ERROR`/exit 1 to
`0 ERROR`/exit 0. Column shift from unquoted commas has the same effect: every
field after the comma lands one column left, reads as empty, and passes.

**This is known and deliberate**, pinned by `test_header_typo_passes_silently`.
The test asserts the hole is still there — it is not a check that the hole is
closed. It is also the entire reason for the Iron Law: `validate` cannot see a
well-formed wrong write, so the defence has to be that nothing else writes the
CSV.

**Status (2026-08-01): closed by the `.db` migration — see §6.**

### 2.2 Two hand-maintained wrappers

`vplan.sh` and `vplan.sh` are separate front ends over shared awk engines.
Sibling skills reference `vplan.sh` 38 times and `vplan.sh` 90 times — both are
live. Every fix in section 1 had to be applied twice.

The 2026-07-22 design doc opens by naming exactly this ("every bug fix, lint
enhancement, or schema change must be done twice") and the refactor reduced but
did not remove it.

**Mitigation in place, not a fix.** `test_wrappers_agree_on_writes` runs an
operation sequence through both and compares exit codes, the resulting CSV
bytes, and `query --json` / `validate` / `columns` output.
`test_wrappers_expose_the_same_subcommands` compares the usage surface. Removing
the duplicate check from `.csh` alone leaves every functional test green and
fails only these — which is the point.

### 2.3 SKILL.md documented a check that did not exist

Until 1.3 was fixed, `SKILL.md` described duplicate validation on write that the
code did not perform. Doc and code now agree. Worth noting as a class: the
documentation was the only place that check existed, and it read as authoritative.

---

## 3. Coverage gaps

Measured by static grep and cross-checked against a `bash -x` trace of a full
run.

**Subcommands: 8 of 11.**

| Covered | Uncovered |
|---|---|
| `init` `add-feature` `set-field` `rename-id` `query` `validate` `columns` `stats` | `explain` `snapshot` `stage-columns` |

**Lint categories: 6 of 23.** Uncovered:

```
missing-feature-id      bad-feature-id           missing-sub-feature
mixed-module-prefix     gap-no-coverage          gap-no-tb
formal-code-coverage    static-percentage-coverage
cr-signature-check      basic-not-covered        test-type-missing
dangling-coverage-link  orphan-coverage          stale-spec-hash
gen-missing             chk-missing              cov-missing
```

**Auxiliary tools: 0.** `scan_rtl.sh` (15 KB) and `gen_cov.sh` (8 KB) have no
tests at all.

### Priority, ordered by how quietly each fails

1. **`scan_rtl.sh`** — drives the pass-2 reverse scan that decides which RTL
   behaviours become features. Its failure mode is *fewer features found*, which
   produces no error and looks exactly like a module with fewer behaviours. Same
   shape as 1.1: widened acceptance, no signal.
2. **`gen-missing` / `chk-missing` / `cov-missing` / `orphan-coverage`** — these
   four guard vPlan completeness, the property the whole flow exists to produce.
3. **`gen_cov.sh`** — emits `.sv` that a compiler will reject if wrong, so it has
   a downstream check the others lack. Lower priority despite the size.
4. **`explain` / `snapshot` / `stage-columns`** — read-only or side-path.

---

## 4. What the suite does not reach

The suite proves the tool behaves as designed. It cannot prove the design is
right, and two limits are worth stating so a green run is not over-read:

- **A pinned hole reads like a passing check.** §2.1 is green because the defect
  is still present as specified. Green means "unchanged", not "correct".
- **Nothing here tests content.** The lint catches a duplicated ID, an illegal
  enum, a dangling coverage link. It cannot judge whether a feature should be
  verified at all, whether its priority is right, or whether the coverage model
  measures what the feature claims. That judgement is the actual product of the
  VP flow and no assertion in this file touches it.

---

## 5. Provenance — why all five survived

The 2026-07-22 awk-centric refactor deleted `vplan_schema.sh`, `vplan_table.sh`
and `vplan_lint.sh`. `test_vplan.sh` sourced all three and was never updated, so
it failed at load:

```
test_vplan.sh: line 6: .../vplan_schema.sh: No such file or directory
```

14 assertions then exited 127. **Two of the 16 failures were real** — the
duplicate and collision defects of §1.3 and §1.4 — and were indistinguishable
from the 14 broken ones in the same output.

The design doc had planned for both. §5 of `2026-07-22-awk-centric-arch-design.md`
specifies a single suite validating both wrappers:

```
test_vplan.sh --shell=tcsh   # runs against vplan.sh
```

and lists "duplicate rejection" and "collision rejection" among the required
tests. None of the three shipped. The features they were to cover went with them.

**Structural response.** `test_vplan.sh` was rewritten to drive the CLI
exclusively — no `source`, no reaching into internals. Internals get refactored;
a suite bound to them dies silently, and a suite that dies silently takes the
defects it was watching with it. Wrapper parity is achieved by running both and
comparing, rather than by the planned `--shell=` flag, so no invocation can
select only one.

**None of these five defects was found by a test.** They were found by checking
each claim in `SKILL.md` against the code. The tests exist so that what has been
checked once does not quietly regress; they are not a substitute for checking.

---

## 6. The Iron Law migration — §2.1 closed, digest added (2026-08-01)

On 2026-08-01 the tool moved to a persistent SQLite store: the vPlan is a `.db`
file, the CSV is a derived artifact (`export-csv`, auto-exported by a clean
`validate` and by `merge`), and every data command takes `<db>`. This closes
the oldest open hole in this document.

**§2.1 ("an unrecognised column reads as empty and the lint passes") is closed
in the `.db` world.** A `.db` has no header to mistype: the table columns are
fixed by the schema, and `import-csv` refuses a header that is not exactly it
(the CSV-era structural categories `bad-header` / `malformed-csv` no longer
exist in `validate`; their duty moved to `import-csv`'s header rejection).
The `test_header_typo_passes_silently` pin is gone; `test_header_typo_is_fatal`
now asserts the mistyped header is refused at import.

**The digest is the new content-level enforcement.** Every `vplan.py` write
refreshes a content digest in the `_meta` table; `validate` verifies it before
running any content rule. A hand-rolled `sqlite3` UPDATE, a `Write`/`Edit` on
the file, or any other out-of-band mutation now fails with `external-write`,
exit 1 — the "well-formed wrong write" that §2.1 warned could not be seen is
visible as a red gate instead of silent drift. What remains invisible to the
digest is a wrong *value* written through a sanctioned `vplan.py` command: the
digest proves the write path, not the judgement.

**Iron Law unchanged in substance, updated in form.** "Nothing but `vplan.py`
writes the vPlan" now means "nothing but `vplan.py` writes the `.db`";
hand-written `sqlite3`/SQL against the store is forbidden exactly as
hand-editing the CSV was. The write commands (`add-feature`, `set-field`,
`delete-feature`, `rename-id`, `merge`) are unchanged; `export-csv` /
`import-csv` are new, and the CSV flows only outward (export) or once, as
migration (import).
