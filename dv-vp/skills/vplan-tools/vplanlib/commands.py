"""Subcommand implementations.

Each command parses its own flags in the same shape the bash CLI used --
`--flag=value` or a bare `--flag`, everything else positional -- so a caller
that knows one CLI knows this one. What changed is underneath: the table is a
SQLite relation for the duration of the process, and the file is rewritten in
one atomic step at the end.
"""

import csv
import hashlib
import io
import os
import re
import shutil
import sys
from typing import NoReturn

from . import lint as _lint
from . import schema as _schema
from .store import Store, StoreError

RTL_ONLY = "[RTL-only]"
DEFAULT_FIELDS = "Feature_ID,Req_Location,Method,Level,Priority,Description"
SNAP_DIR = ".vplan-snapshots"


def out(msg=""):
    print(msg)


def die(msg, code=2) -> NoReturn:
    print(msg)
    sys.exit(code)


def die_err(msg, code=2) -> NoReturn:
    print(msg, file=sys.stderr)
    sys.exit(code)


# ── flag parsing ───────────────────────────────────────────────────────
def parse(argv, bools=(), values=()):
    """Split argv into (positionals, flags). Unknown flags are fatal.

    `bools` and `values` are the flags this command knows. A command that also
    accepts column flags handles the leftovers itself.
    """
    pos, flags, rest = [], {}, []
    for a in argv:
        if a.startswith("--"):
            name, _, val = a.partition("=")
            if name in bools and not _:
                flags[name] = True
            elif name in values and _:
                flags[name] = val
            elif name in bools or name in values:
                die("ERROR: unknown flag: %s" % a)
            else:
                rest.append(a)
        else:
            pos.append(a)
    return pos, flags, rest


def _open_for_write(path, sch):
    """Open a vPlan that is about to be modified, creating it if needed."""
    try:
        return Store.open(path, sch)
    except StoreError:
        if os.path.isfile(path):
            raise
        return Store.create(path, sch)


def _column_flags(sch, rest, on_error):
    """Resolve leftover `--flag=value` arguments to column assignments."""
    assigned = {}
    for a in rest:
        name, eq, val = a.partition("=")
        if not eq:
            on_error("ERROR: unknown flag: %s" % a)
        col = sch.col_for_flag(name)
        if col is None:
            on_error("ERROR: unknown flag: %s" % a)
        err = sch.check_enum(col, val)
        if err:
            die_err(err)
        assigned[col] = val
    return assigned


# ── init ───────────────────────────────────────────────────────────────
def cmd_init(argv, sch):
    pos, flags, rest = parse(argv, bools=("--force",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: init <db> [--force]")
    path = pos[-1]
    if flags.get("--force") and os.path.isfile(path):
        os.unlink(path)
    Store.create(path, sch)
    return 0


# ── add-feature ────────────────────────────────────────────────────────
def cmd_add(argv, sch):
    pos, flags, rest = parse(argv, bools=("--rtl-only",))
    values = _column_flags(sch, rest, die)
    if not pos:
        die("ERROR: usage: add-feature <db> --id=<FID> [...]")
    path = pos[-1]
    fid = values.get("Feature_ID", "")
    rtl_only = bool(flags.get("--rtl-only"))
    if not fid:
        die("ERROR: --id is required")
    if rtl_only and "Req_Location" in values:
        die("ERROR: --rtl-only and --req-loc are mutually exclusive")
    if not re.search(_schema.FID_RE, fid):
        die_err("ERROR: Feature_ID does not match <MOD>.<GROUP>.<ITEM>[.<NN>]")
    if rtl_only:
        values["Req_Location"] = RTL_ONLY

    if os.path.isfile(path):
        store = _open_for_write(path, sch)
        if store.ord_of(fid) is not None:
            die("ERROR: Feature_ID already exists: %s" % fid)
    else:
        store = Store.create(path, sch)
    store.append(values)
    store.commit()
    return 0


# ── set-field ──────────────────────────────────────────────────────────
def cmd_set(argv, sch):
    pos, flags, rest = parse(argv)
    assigned = _column_flags(sch, rest, die)
    # --id / --feature-id select the row here; they do not assign to it.
    # Changing the traceability primary key is rename-id's job, and doing it
    # through set-field would leave every reference to the old ID dangling.
    fid = assigned.pop("Feature_ID", "")
    if not pos:
        die("ERROR: usage: set-field <db> --id=<FID> [...]")
    path = pos[-1]
    if not fid:
        die("ERROR: --id is required")
    if not assigned:
        die("ERROR: no --<column>=<value> given")

    store = _open_for_write(path, sch)
    ord_ = store.ord_of(fid)
    if ord_ is None:
        die("ERROR: Feature_ID not found: %s" % fid)
    store.update(ord_, assigned)
    store.commit()
    return 0


# ── delete-feature ─────────────────────────────────────────────────────
def cmd_delete(argv, sch):
    pos, flags, rest = parse(argv, values=("--id",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: delete-feature <db> --id=<FID>")
    path = pos[-1]
    fid = flags.get("--id", "")
    if not fid:
        die("ERROR: --id is required")

    store = _open_for_write(path, sch)
    ord_ = store.ord_of(fid)
    # Deleting an ID that is not there must fail loudly. Silently succeeding
    # would let a typo read as "the row is gone" when it is still in the plan.
    if ord_ is None:
        die("ERROR: Feature_ID not found: %s" % fid)
    store.delete(ord_)
    store.commit()
    out("Deleted %s" % fid)
    return 0


# ── rename-id ──────────────────────────────────────────────────────────
def cmd_rename(argv, sch):
    pos, flags, rest = parse(argv, values=("--id", "--prefix", "--to"))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    path = pos[-1] if pos else ""
    fid = flags.get("--id", "")
    prefix = flags.get("--prefix", "")
    to = flags.get("--to", "")
    if not path or (not fid and not prefix) or not to:
        die("ERROR: usage: rename-id <db> (--id=FID|--prefix=MOD) --to=NEW")

    store = _open_for_write(path, sch)
    ids = store.feature_ids()

    mapping = []
    if prefix:
        for old in ids:
            if old.startswith(prefix + "."):
                mapping.append((old, to + "." + old[len(prefix) + 1 :]))
    else:
        for old in ids:
            if old == fid:
                mapping.append((old, to))

    if not mapping:
        die("ERROR: no Feature_ID matches")

    # The bash version did the rewrite with `sed 's/^OLD,/NEW,/'` and never
    # checked the result, so `--to='not an id'` wrote the first shell word into
    # the primary key and reported success.
    bad = [new for _, new in mapping if not re.search(_schema.FID_RE, new)]
    if bad:
        die(
            "ERROR: rename would produce an illegal Feature_ID: %s\n"
            "       expected <MOD>.<GROUP>.<ITEM>[.<NN>]" % bad[0]
        )

    renaming = {old for old, _ in mapping}
    targets = {new for _, new in mapping}
    clash = [i for i in ids if i in targets and i not in renaming]
    if clash:
        die("ERROR: rename would collide with existing Feature_ID: %s" % "\n".join(clash))

    store.rename_ids(mapping)
    store.commit()
    for old, new in mapping:
        out("%s -> %s" % (old, new))
    out("renamed %d of %d rows" % (len(mapping), len(ids)))
    return 0


# ── query ──────────────────────────────────────────────────────────────
def _match(value, pattern, exact=False, ignore_case=False):
    if exact:
        return value == pattern
    return bool(re.search(pattern, value, re.IGNORECASE if ignore_case else 0))


def _filter(rows, idx, col, pattern, exact=False, ignore_case=False, invert=False):
    i = idx[col]
    keep = []
    for r in rows:
        hit = _match(r[i], pattern, exact, ignore_case)
        if hit != invert:
            keep.append(r)
    return keep


def cmd_query(argv, sch):
    pos, flags, rest = parse(
        argv,
        bools=("--rtl-only", "--count", "--json"),
        values=("--missing", "--priority", "--id", "--fields", "--group-by", "--diff", "--since", "--sort"),
    )
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        print(USAGE_QUERY, file=sys.stderr, end="")
        sys.exit(2)
    path = pos[-1]

    other = flags.get("--diff", "")
    since = flags.get("--since", "")
    if since:
        other = os.path.join(os.path.dirname(os.path.abspath(path)), SNAP_DIR, since + ".db")
        if not os.path.isfile(other):
            die("ERROR: no snapshot tagged '%s'" % since)

    store = Store.open(path, sch)
    idx = {name: i for i, name in enumerate(sch.names)}
    rows = store.rows()

    # Every filter below narrows `rows`. In the bash version each filter was a
    # separate process whose non-zero exit on "no match" skipped the swap that
    # installed its result, so a filter matching nothing left the whole table in
    # place: `query --priority=zzz --count` answered with the row count of the
    # entire plan.
    if flags.get("--rtl-only"):
        rows = _filter(rows, idx, "Req_Location", RTL_ONLY, exact=True)
    if "--priority" in flags:
        rows = _filter(rows, idx, "Priority", flags["--priority"], ignore_case=True)
    if "--id" in flags:
        rows = _filter(rows, idx, "Feature_ID", flags["--id"], exact=True)
    miss = flags.get("--missing", "")
    if miss:
        rows = _missing(rows, idx, miss)

    sort_col = flags.get("--sort", "")
    if sort_col:
        if sort_col not in idx:
            die("ERROR: no such column: %s" % sort_col)
        rows.sort(key=lambda r: r[idx[sort_col]])

    if flags.get("--count"):
        out(str(len(rows)))
        return 0

    fields = [f for f in flags.get("--fields", DEFAULT_FIELDS).split(",") if f]
    for f in fields:
        if f not in idx:
            die("ERROR: no such column: %s" % f)

    if flags.get("--json"):
        _emit_json(rows, idx, fields)
        return 0

    if "--group-by" in flags:
        col = flags["--group-by"]
        if col not in idx:
            die("ERROR: no such column: %s" % col)
        # The frequency is taken over the filtered rows. The bash version
        # computed it over the whole file while printing the filtered count as
        # TOTAL, so the buckets did not add up to the total printed beneath them.
        for value, count in frequency([r[idx[col]] for r in rows], limit=100):
            out(_csv_line([value, str(count)]))
        out("%6d  TOTAL" % len(rows))
        return 0

    if other:
        return _emit_diff(store, other, sch)

    w = csv.writer(sys.stdout, lineterminator="\n")
    w.writerow(fields)
    for r in rows:
        w.writerow([r[idx[f]] for f in fields])
    return 0


USAGE_QUERY = """ERROR: usage: query <db> [filters...]
  --rtl-only            rows attributed to RTL only
  --missing=<col>       rows where <col> is empty
  --priority=<value>    rows with this Priority
  --id=<Feature_ID>     one row by ID
  --since=<tag>         diff against a snapshot taken with `snapshot --tag=<tag>`
  --diff=<other.db>     diff against another vPlan
  --fields=<A,B>        print only these columns
  --group-by=<col>      distribution over <col>
  --sort=<col>          sort output by column
  --count               row count only
  --json                JSON output
"""

_PCT = r"Functional Coverage|Assertion Coverage"


def _missing(rows, idx, which):
    if which == "coverage":
        rows = _filter(rows, idx, "Coverage_Method", _PCT, ignore_case=True)
        return _filter(rows, idx, "Link_to_Coverage", "^$")
    if which == "tb":
        rows = _filter(rows, idx, "Level", "unit|block", ignore_case=True)
        rows = _filter(rows, idx, "Coverage_Method", "N/A", invert=True)
        return _filter(rows, idx, "TB_Component", "^$")
    if which == "gen":
        rows = _filter(rows, idx, "Method", "sim|formal|emulation", ignore_case=True)
        return _filter(rows, idx, "Gen", "^$")
    if which == "chk":
        rows = _filter(rows, idx, "Method", ".")
        return _filter(rows, idx, "Chk", "^$")
    if which == "cov":
        rows = _filter(rows, idx, "Coverage_Method", _PCT, ignore_case=True)
        return _filter(rows, idx, "Cov", "^$")
    die("ERROR: --missing takes one of: coverage tb gen chk cov")


def _emit_json(rows, idx, fields):
    import json

    if not rows:
        out("[]")
        return
    out("[")
    for n, r in enumerate(rows):
        obj = {f: (r[idx[f]] if r[idx[f]] != "" else None) for f in fields}
        # Compact separators, matching what `qsv tojsonl` emitted, so a consumer
        # that diffed this output across the two tools sees no change. Values are
        # always strings or null: qsv inferred types, which turned a Feature_ID
        # of `12.34` into a JSON number.
        sys.stdout.write(
            ("" if n == 0 else ",\n")
            + "  "
            + json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        )
    sys.stdout.write("\n]\n")


def _emit_diff(store, other_path, sch):
    """Keyed diff against another vPlan.

    `-` is the compared file's version, `+` is this file's. `--since=<tag>`
    asks what moved since the tag, so the tag is the baseline and this plan is
    the new state; qsv's `--no-headers-right` labelled it the other way round
    and emitted the header as an added row on top.
    """
    try:
        right = Store.open(other_path, sch)
    except StoreError as exc:
        die("ERROR: %s" % exc)
    cols = sch.names
    a = {r[0]: r for r in right.rows()}
    b = {r[0]: r for r in store.rows()}
    w = csv.writer(sys.stdout, lineterminator="\n")
    w.writerow(["diffresult"] + cols)
    changed = 0
    for key in sorted(set(a) | set(b)):
        old, new = a.get(key), b.get(key)
        if old == new:
            continue
        changed = 1
        if old is not None:
            w.writerow(["-"] + old)
        if new is not None:
            w.writerow(["+"] + new)
    return 0 if not changed else 0


# ── validate ───────────────────────────────────────────────────────────
def cmd_validate(argv, sch):
    pos, flags, rest = parse(argv, values=("--covergroups", "--spec-hash", "--seams"))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: validate <db> [--covergroups=FILE] [--spec-hash=HASH] [--seams=REPORT]")
    path = pos[-1]
    store = Store.open(path, sch)

    # The Iron Law, enforced at the content level: the _meta digest is
    # refreshed by every vplan.py write, so anything else that touched the
    # table shows up here as a red gate instead of a silent drift.
    ok, _expected, _actual = store.verify_meta()
    if not ok:
        out("[ERROR] external-write       %s" % os.path.basename(path))
        out("        vPlan content differs from the vplan.py content digest.")
        out("        The .db was modified by something other than vplan.py.")
        out("")
        out("Scanned %d features: 1 ERROR / 0 WARN / 0 INFO" % store.count())
        return 1

    cg = flags.get("--covergroups", "")
    if cg and not os.path.isfile(cg):
        die("ERROR: no such covergroup list: %s" % cg)
    seams = flags.get("--seams", "")
    if seams and not os.path.isfile(seams):
        die("ERROR: no such seam report: %s" % seams)
    issues, blind = _lint.run(store, cg or None, flags.get("--spec-hash") or None,
                              seams or None)
    for i in issues:
        out(i.render())
    n = store.count()
    if blind:
        out("")
        if n == 0:
            out("Examined no rows — these categories could not have appeared above:")
        else:
            out(
                "Examined %d feature%s — these categories could not have appeared above:"
                % (n, "" if n == 1 else "s")
            )
        for line in blind:
            out(line)
    ne = sum(1 for i in issues if i.sev == "ERROR")
    nw = sum(1 for i in issues if i.sev == "WARN")
    ni = sum(1 for i in issues if i.sev == "INFO")
    out("")
    out("Scanned %d features: %d ERROR / %d WARN / %d INFO" % (n, ne, nw, ni))
    if ne:
        return 1
    # Gate export: the CSV review view / tool-chain input is refreshed
    # whenever the gate passes.
    store.export_csv(os.path.splitext(path)[0] + ".csv")
    return 0


# ── frequency, stats ───────────────────────────────────────────────────
def frequency(values, limit=10):
    """Value counts, most frequent first, empties collected under `(NULL)`.

    The `(NULL)` label and the `Other (N)` rollup are kept from the qsv-backed
    version because the `stats` digest is computed from this output and is
    quoted verbatim in stage reports. Changing the labels would invalidate every
    digest already embedded in a document.
    """
    counts = {}
    nulls = 0
    for v in values:
        if v == "":
            nulls += 1
        else:
            counts[v] = counts.get(v, 0) + 1
    ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    head = ranked[:limit] if limit else ranked
    tail = ranked[limit:] if limit else []
    result = list(head)
    if tail:
        result.append(("Other (%d)" % len(tail), sum(c for _, c in tail)))
    if nulls:
        result.append(("(NULL)", nulls))
    return result


def _csv_line(fields):
    buf = io.StringIO()
    csv.writer(buf, lineterminator="").writerow(fields)
    return buf.getvalue()


DIGEST_COLUMNS = ("Method", "Level")
STATS_COLUMNS = ("Method", "Level", "Priority", "Coverage_Method")


def cmd_stats(argv, sch):
    pos, flags, rest = parse(argv)
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: stats <db>")
    path = pos[-1]
    store = Store.open(path, sch)
    idx = {name: i for i, name in enumerate(sch.names)}
    rows = store.rows()
    n = len(rows)

    out("%-30s %s features" % (os.path.basename(path), n))
    out("")
    if n > 0:
        for i, col in enumerate(STATS_COLUMNS):
            if i:
                out("")
            out(col)
            for value, count in frequency([r[idx[col]] for r in rows]):
                out("  %-16s %s" % (value, count))
    out("")
    out("  digest %s" % digest(rows, idx))
    return 0


def digest(rows, idx):
    """The 8-char stats digest a prose deliverable embeds.

    Byte-compatible with the qsv-backed version: the same three fragments, the
    same `(NULL)` labels, the same lexical sort, joined the same way. A document
    that quoted a digest from that tool still matches after switching to this
    one -- which is the whole point of the digest, and would be lost if the
    formula were "improved".
    """
    parts = [str(len(rows))]
    for col in DIGEST_COLUMNS:
        lines = sorted(
            _csv_line([v, str(c)]) for v, c in frequency([r[idx[col]] for r in rows])
        )
        parts.append(",".join(lines))
    return hashlib.sha1((" ".join(parts) + "\n").encode("utf-8")).hexdigest()[:8]


# ── stage-columns ──────────────────────────────────────────────────────
def cmd_stagecolumns(argv, sch):
    pos, flags, rest = parse(argv, values=("--stage",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: stage-columns <db> [--stage=N]")
    path = pos[-1]
    stage = flags.get("--stage", "")
    store = Store.open(path, sch)
    total = store.count()
    out("Stage  Columns                                                          Filled   Total")
    out("-----  ---------------------------------------------------------------- -------- --------")
    for col in sch.stages():
        if stage and col.stage != stage:
            continue
        filled = store.conn.execute(
            'SELECT COUNT(*) FROM vplan WHERE "%s" <> \'\'' % col.name
        ).fetchone()[0]
        out("  %s    %-64s %7d %7d" % (col.stage, col.name, filled, total))
    return 0


# ── snapshot ───────────────────────────────────────────────────────────
def cmd_snapshot(argv, sch):
    pos, flags, rest = parse(argv, bools=("--list",), values=("--tag",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: snapshot <db> --tag=<name> | --list")
    path = pos[-1]
    sdir = os.path.join(os.path.dirname(os.path.abspath(path)), SNAP_DIR)

    if flags.get("--list"):
        if not os.path.isdir(sdir):
            out("no snapshots")
            return 0
        for name in sorted(os.listdir(sdir)):
            if not name.endswith(".db"):
                continue
            full = os.path.join(sdir, name)
            rows = Store.open(full, sch).count()
            out("%-20s %4d rows  digest %s" % (name[:-3], rows, _snap_digest(rows)))
        return 0

    tag = flags.get("--tag", "")
    if not tag:
        die("ERROR: give --tag=NAME to save a snapshot, or --list to see them")
    # Validate the .db before creating anything, so a bad path leaves nothing
    # behind.
    store = Store.open(path, sch)
    os.makedirs(sdir, exist_ok=True)
    shutil.copyfile(path, os.path.join(sdir, tag + ".db"))
    # The snapshot's review CSV is an exported view of exactly this moment.
    store.export_csv(os.path.join(sdir, tag + ".csv"))
    rows = store.count()
    out("saved %d rows as '%s'  digest %s" % (rows, tag, _snap_digest(rows)))
    out("  compare later with: query <db> --since=%s" % tag)
    return 0


def _snap_digest(rows):
    return hashlib.sha1(("rows              %d\n" % rows).encode("utf-8")).hexdigest()[:8]


# ── columns ────────────────────────────────────────────────────────────
def cmd_columns(argv, sch):
    out("%-20s %-22s %-14s %-5s %s" % ("Column", "flag", "aliases", "stage", "Legal values"))
    for c in sch.columns:
        values = "free text" if not c.values else " | ".join(c.values)
        aliases = ", ".join(c.aliases)
        out("%-20s %-22s %-14s %-5s %s" % (c.name, c.flag, aliases, c.stage, values))
    out("")
    out("Feature_ID format: %s  e.g. ARB.REQ.GRANT_ONEHOT.01" % _schema.FID_RE_DISPLAY)
    out("Link_to_Coverage:  %s  e.g. arbcov.arb_req_cg.cp_grant" % _schema.COV_RE_DISPLAY)
    return 0


# ── merge ──────────────────────────────────────────────────────────────
MERGE_KEY = ("Sub_Feature", "Description", "Verification_Goal")


def cmd_merge(argv, sch):
    pos, flags, rest = parse(argv, values=("--inputs", "--output", "--prefix", "--report"))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    inputs = flags.get("--inputs", "")
    output = flags.get("--output", "")
    if not inputs or not output:
        die(
            "ERROR: usage: merge --inputs=<f1.db,f2.db,...> --output=<db>"
            " [--prefix=<MOD>] [--report=<md>]"
        )
    files = [f for f in inputs.split(",") if f]
    for f in files:
        if not os.path.isfile(f):
            die("ERROR: input not found: %s" % f)

    idx = {name: i for i, name in enumerate(sch.names)}
    raw = []
    for f in files:
        raw.extend(Store.open(f, sch).rows())

    # Two rows collapse only when Sub_Feature, Description and Verification_Goal
    # are all equal, per extracting-verification-features/SKILL.md -- "merge on
    # Sub_Feature + Description + Verification_Goal", "deduplicate behaviours,
    # not rows". Matching on Sub_Feature alone dropped rows whose free-text item
    # name happened to collide: two fan-out workers each writing "timeout
    # handling" for their own group cost one of them the whole feature.
    #
    # The earliest input file wins and input order is preserved. The qsv-backed
    # version reached for `qsv dedup`, which sorts its output (documented, not
    # optional) and keeps an unpredictable member of each group -- neither the
    # surviving row nor the row order was defined.
    seen = {}
    kept, dropped = [], []
    for row in raw:
        key = tuple(row[idx[c]] for c in MERGE_KEY)
        if key in seen:
            dropped.append((row[idx["Feature_ID"]], seen[key]))
        else:
            seen[key] = row[idx["Sub_Feature"]]
            kept.append(row)

    if flags.get("--prefix"):
        prefix = flags["--prefix"]
        for row in kept:
            fid = row[idx["Feature_ID"]]
            head, dot, tail = fid.partition(".")
            if dot and head != prefix:
                row[idx["Feature_ID"]] = prefix + "." + tail

    store = Store.create(output, sch)
    for row in kept:
        store.append({c: row[idx[c]] for c in sch.names})
    store.commit()
    # Gate export: the merged CSV review view goes next to the merged .db.
    store.export_csv(os.path.splitext(output)[0] + ".csv")

    if flags.get("--report"):
        _merge_report(flags["--report"], files, len(raw), dropped, flags.get("--prefix", ""), len(kept))
    out(
        "Merged %d files: %d raw → %d rows (%d dropped)"
        % (len(files), len(raw), len(kept), len(dropped))
    )
    return 0


def _merge_report(path, files, raw_count, dropped, prefix, final):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("# Merge Report\n\n")
        fh.write("**Source files:** %s\n" % " ".join(files))
        fh.write("**Raw rows (before merge):** %d\n" % raw_count)
        fh.write(
            "**Auto-dedup:** %d rows removed (same Sub_Feature + Description +"
            " Verification_Goal)\n\n" % len(dropped)
        )
        if dropped:
            fh.write("## Dropped rows (auto-dedup)\n\n")
            fh.write("| Feature_ID | Reason |\n|---|---|\n")
            for fid, sub in dropped:
                fh.write(
                    "| %s | Same Sub_Feature + Description + Verification_Goal as an"
                    " earlier row: %s |\n" % (fid, sub)
                )
        fh.write("\n**Unified prefix:** %s\n" % ("`%s`" % prefix if prefix else "(none)"))
        fh.write("**Final rows:** %d\n" % final)


# ── export-csv / import-csv ────────────────────────────────────────────
def cmd_export_csv(argv, sch):
    pos, flags, rest = parse(argv, values=("--out",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: export-csv <db> [--out=<csv>]")
    path = pos[-1]
    store = Store.open(path, sch)
    out_path = flags.get("--out", "") or (os.path.splitext(path)[0] + ".csv")
    store.export_csv(out_path)
    out("exported %d rows to %s" % (store.count(), out_path))
    return 0


def cmd_import_csv(argv, sch):
    pos, flags, rest = parse(argv, values=("--output",))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: import-csv <old.csv> --output=<db>")
    src, dst = pos[-1], flags.get("--output", "")
    if not dst:
        die("ERROR: usage: import-csv <old.csv> --output=<db>")
    if os.path.isfile(dst):
        die("ERROR: %s already exists; remove it or pick another name" % dst)
    if not os.path.isfile(src):
        die("ERROR: no such file: %s" % src)
    with open(src, newline="", encoding="utf-8", errors="surrogateescape") as fh:
        try:
            rows = list(csv.reader(fh))
        except csv.Error as exc:
            die("ERROR: cannot parse %s: %s" % (src, exc))
    if not rows:
        die("ERROR: %s is empty" % src)
    header = rows[0]
    if header != sch.names:
        missing = [c for c in sch.names if c not in header]
        die("ERROR: header does not match the schema: %s%s" % (
            src, "".join("\n       missing column: %s" % c for c in missing)))
    store = Store.load_csv(src, sch)
    store.commit()
    _persist_import(store, dst)
    out("imported %d rows to %s" % (store.count(), dst))
    return 0


def _persist_import(store, dst):
    """Copy the in-memory store to a .db file, then digest it."""
    import sqlite3

    try:
        conn = sqlite3.connect(dst)
    except sqlite3.Error as exc:
        raise StoreError("cannot create %s: %s" % (dst, exc))
    conn.execute("PRAGMA journal_mode=WAL")
    src_conn = store.conn
    src_conn.backup(conn)
    conn.close()
    # Re-open via Store so _meta carries the digest of exactly these rows.
    store2 = Store.open(dst, store.schema)
    store2.commit()
    store2.conn.close()
