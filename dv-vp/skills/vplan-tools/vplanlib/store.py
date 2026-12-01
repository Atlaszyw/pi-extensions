"""SQLite file on disk, as the truth source.

The vPlan file is a persistent SQLite database (WAL mode). The CSV is no
longer a truth source: it is a derived artifact produced by `export-csv`
at gates and on demand. Three properties follow from that and are worth
stating, because each was a defect in the process-chain version:

* Reading and writing are transactional against the .db file; a crash
  midway cannot leave a half-written plan (WAL journal).
* The `_meta` table holds a SHA-256 of the table content, updated by every
  vplan.py write and verified by `validate`. Anything written by a process
  other than vplan.py trips `external-write` -- the Iron Law is now
  enforced at the content level, not just by documentation.
* `vplan` table values are stored exactly as written; the `vrow` view
  trims them for queries and lint. That keeps the lint's whitespace
  tolerance without making a write lossy.
"""

import csv
import hashlib
import os
import re
import sqlite3
import sys
import tempfile

from . import schema as _schema

SQLITE_MAGIC = b"SQLite format 3\x00"


def _ident(name):
    return '"' + name.replace('"', '""') + '"'


# SQLite's trim(X) strips spaces only. The lint has always treated any run of
# whitespace as absent, so spell the set out.
_WS = " ' || char(9) || char(10) || char(13) || '"


class StoreError(Exception):
    pass


def _check_magic(path):
    if os.path.isfile(path):
        with open(path, "rb") as fh:
            head = fh.read(16)
        if head != SQLITE_MAGIC:
            raise StoreError(
                "%s is not a SQLite vPlan (.db) -- it looks like a CSV. Use"
                " `import-csv` to migrate an old CSV plan." % os.path.basename(path)
            )


class Store:
    """A vPlan table, backed by a persistent SQLite file."""

    def __init__(self, sch, conn, header=None, raw_rows=None):
        self.schema = sch
        self.conn = conn
        self.conn.row_factory = sqlite3.Row
        self.conn.create_function("re_match", 2, _re_match, deterministic=True)
        self._in_write_txn = False
        self._ensure_schema()
        if header is not None:
            self.header = list(header)
            self.raw_rows = list(raw_rows)
            self._load_rows(header, raw_rows)
        else:
            self.header = list(sch.names)
            self.raw_rows = []
        self._build_derived()

    # ── construction ────────────────────────────────────────────────────
    @classmethod
    def open(cls, path, sch):
        if not os.path.isfile(path):
            raise StoreError("no such vPlan: %s" % path)
        _check_magic(path)
        conn = sqlite3.connect(path)
        conn.execute("PRAGMA journal_mode=WAL")
        # Legacy-mode sqlite3 autocommits DDL, and _ensure_schema/_build_derived
        # issue nothing but DDL (CREATE/DROP). Without an explicit transaction,
        # every open() would durably rewrite the file. BEGIN keeps all of it
        # uncommitted: it rolls back on close, and commit() commits it all.
        conn.execute("BEGIN")
        return cls(sch, conn)

    @classmethod
    def create(cls, path, sch):
        if os.path.exists(path):
            raise StoreError("%s already exists; use init --force" % path)
        try:
            conn = sqlite3.connect(path)
        except sqlite3.Error as exc:
            raise StoreError("cannot create %s: %s" % (path, exc))
        conn.execute("PRAGMA journal_mode=WAL")
        store = cls(sch, conn)
        store.commit()
        return store

    @classmethod
    def load_csv(cls, path, sch):
        if not os.path.isfile(path):
            raise StoreError("no such file: %s" % path)
        try:
            with open(path, newline="", encoding="utf-8", errors="surrogateescape") as fh:
                rows = list(csv.reader(fh))
        except csv.Error as exc:
            raise StoreError("cannot parse %s: %s" % (path, exc))
        header = rows[0] if rows else []
        conn = sqlite3.connect(":memory:")
        try:
            return cls(sch, conn, header, rows[1:])
        except UnicodeEncodeError:
            raise StoreError(
                "cannot parse %s: not valid UTF-8 (re-save the file as UTF-8)" % path
            )

    def _ensure_schema(self):
        cols = self.schema.names
        ddl = ", ".join("%s TEXT NOT NULL DEFAULT ''" % _ident(c) for c in cols)
        self.conn.execute("CREATE TABLE IF NOT EXISTS vplan (ord INTEGER PRIMARY KEY, %s)" % ddl)
        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
        )

    def _load_rows(self, header, raw_rows):
        # Columns the file does not carry read as empty, exactly as the awk
        # reader did. import-csv refuses a header that is not the schema, so
        # this path only ever sees complete rows.
        cols = self.schema.names
        pos = {}
        for i, name in enumerate(header):
            if name in self.schema._by_name and name not in pos:
                pos[name] = i
        placeholders = ", ".join("?" for _ in range(len(cols) + 1))
        ins = "INSERT INTO vplan (ord, %s) VALUES (%s)" % (
            ", ".join(_ident(c) for c in cols),
            placeholders,
        )
        payload = []
        for n, row in enumerate(raw_rows, start=1):
            vals = [n]
            for c in cols:
                i = pos.get(c)
                vals.append(row[i] if i is not None and i < len(row) else "")
            payload.append(vals)
        self.conn.executemany(ins, payload)

    def _build_derived(self):
        """Tables the lint joins against: parsed Feature_IDs and coverage links.

        Both are derivable in SQL, and both are clearer computed once in Python:
        the ID grammar is a regex and the link field is a multi-valued string.
        They are derived from vplan and rebuilt on every open.
        """
        trimmed = ", ".join(
            "trim(%s, '%s') AS %s" % (_ident(c), _WS, _ident(c)) for c in self.schema.names
        )
        self.conn.execute(
            "CREATE TEMP VIEW vrow AS SELECT ord, ord + 1 AS rown, %s FROM vplan" % trimmed
        )
        self.conn.execute(
            "CREATE TEMP TABLE fid (ord INTEGER PRIMARY KEY, fid TEXT, ok INTEGER,"
            " nseg INTEGER, seg1 TEXT, seg2 TEXT, seg3 TEXT, base TEXT)"
        )
        self.conn.execute("CREATE TEMP TABLE link_ref (ord INTEGER, name TEXT)")
        self.conn.execute("CREATE TEMP TABLE covergroup (name TEXT PRIMARY KEY)")

        fid_re = re.compile(_schema.FID_RE)
        frows, lrows = [], []
        for r in self.conn.execute(
            'SELECT ord, "Feature_ID" AS f, "Link_to_Coverage" AS l FROM vrow ORDER BY ord'
        ):
            f = r["f"]
            segs = f.split(".")
            frows.append(
                (
                    r["ord"],
                    f,
                    1 if fid_re.search(f) else 0,
                    len(segs),
                    segs[0] if len(segs) > 0 else "",
                    segs[1] if len(segs) > 1 else "",
                    segs[2] if len(segs) > 2 else "",
                    _base_id(f),
                )
            )
            for name in re.split(r"[,;\s]+", r["l"]):
                if name:
                    lrows.append((r["ord"], name))
        self.conn.executemany("INSERT INTO fid VALUES (?,?,?,?,?,?,?,?)", frows)
        self.conn.executemany("INSERT INTO link_ref VALUES (?,?)", lrows)

    # ── reading ─────────────────────────────────────────────────────────
    def count(self):
        return self.conn.execute("SELECT COUNT(*) FROM vplan").fetchone()[0]

    def rows(self, columns=None):
        cols = columns or self.schema.names
        sel = ", ".join(_ident(c) for c in cols)
        return [
            [r[i] for i in range(len(cols))]
            for r in self.conn.execute("SELECT %s FROM vplan ORDER BY ord" % sel)
        ]

    def ord_of(self, feature_id):
        r = self.conn.execute(
            'SELECT ord FROM vplan WHERE "Feature_ID" = ? ORDER BY ord LIMIT 1',
            (feature_id,),
        ).fetchone()
        return r[0] if r else None

    def feature_ids(self):
        return [
            r[0]
            for r in self.conn.execute('SELECT "Feature_ID" FROM vplan ORDER BY ord')
        ]

    # ── writing ─────────────────────────────────────────────────────────
    def _begin_write(self):
        """Switch from open()'s read snapshot to a fresh write transaction.

        open() begins a deferred transaction so a read-only process writes
        nothing. Upgrading that snapshot to a write transaction fails with
        SQLITE_BUSY_SNAPSHOT (the busy handler is not run for it) whenever
        another process committed since open. Writers instead end the read
        transaction and BEGIN IMMEDIATE: a held write lock is plain
        SQLITE_BUSY, which the busy handler retries until the other writer
        commits. The read snapshot is gone, so no stale-snapshot upgrade
        can occur. Temp objects survive the COMMIT, so derived tables need
        no rebuild.
        """
        if self._in_write_txn:
            return
        if self.conn.in_transaction:
            self.conn.commit()
        self.conn.execute("BEGIN IMMEDIATE")
        self._in_write_txn = True

    def append(self, values):
        self._begin_write()
        cols = self.schema.names
        nxt = self.conn.execute("SELECT COALESCE(MAX(ord), 0) + 1 FROM vplan").fetchone()[0]
        self.conn.execute(
            "INSERT INTO vplan (ord, %s) VALUES (?, %s)"
            % (", ".join(_ident(c) for c in cols), ", ".join("?" for _ in cols)),
            [nxt] + [values.get(c, "") for c in cols],
        )

    def update(self, ord_, assignments):
        self._begin_write()
        sets = ", ".join("%s = ?" % _ident(c) for c in assignments)
        self.conn.execute(
            "UPDATE vplan SET %s WHERE ord = ?" % sets,
            list(assignments.values()) + [ord_],
        )

    def delete(self, ord_):
        self._begin_write()
        self.conn.execute("DELETE FROM vplan WHERE ord = ?", (ord_,))

    def rename_ids(self, mapping):
        """Rename Feature_IDs in one write transaction.

        `mapping` is a list of (old, new) pairs. The whole rename is one
        transaction, so a crash mid-rename cannot leave half the rows under
        their new IDs.
        """
        self._begin_write()
        for old, new in mapping:
            self.conn.execute(
                'UPDATE vplan SET "Feature_ID" = ? WHERE "Feature_ID" = ?', (new, old)
            )

    def commit(self):
        """Persist the table and refresh the content digest in `_meta`."""
        self._update_meta()
        self.conn.commit()
        self._in_write_txn = False

    # ── meta / digest ───────────────────────────────────────────────────
    def content_sha(self):
        """SHA-256 of every row, ord order, raw values, NUL-separated.

        Each row hashed as "ord|Feature_ID|...|Cov\0": ord is the first field
        of the digest formula, so an external UPDATE that only renumbers ord
        still trips verify_meta.
        """
        h = hashlib.sha256()
        cols = self.schema.names
        sel = "ord, " + ", ".join(_ident(c) for c in cols)
        for r in self.conn.execute("SELECT %s FROM vplan ORDER BY ord" % sel):
            h.update(str(r[0]).encode("utf-8"))
            h.update(b"|")
            h.update("|".join([str(r[i]) for i in range(1, len(cols) + 1)]).encode("utf-8"))
            h.update(b"\x00")
        return h.hexdigest()

    def _update_meta(self):
        self.conn.execute(
            "INSERT OR REPLACE INTO _meta (key, value) VALUES ('content_sha', ?)",
            (self.content_sha(),),
        )

    def verify_meta(self):
        """Return (ok, expected, actual). expected may be None on first open."""
        row = self.conn.execute(
            "SELECT value FROM _meta WHERE key = 'content_sha'"
        ).fetchone()
        expected = row[0] if row else None
        actual = self.content_sha()
        return (expected is None or expected == actual), expected, actual

    # ── export ──────────────────────────────────────────────────────────
    def export_csv(self, path):
        """Write the table as CSV, atomically. The header is the schema's."""
        directory = os.path.dirname(os.path.abspath(path)) or "."
        fd, tmp = tempfile.mkstemp(prefix=".vplan_", suffix=".csv", dir=directory)
        try:
            with os.fdopen(fd, "w", newline="", encoding="utf-8", errors="surrogateescape") as fh:
                w = csv.writer(fh, lineterminator="\n")
                w.writerow(self.schema.names)
                w.writerows(self.rows())
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


def _base_id(fid):
    """Strip a numeric suffix and a .COVER suffix, in that order."""
    fid = re.sub(r"\.[0-9]+$", "", fid)
    fid = re.sub(r"\.COVER$", "", fid)
    return fid


def _re_match(pattern, text):
    if text is None:
        return 0
    return 1 if re.search(pattern, text) else 0


def die(msg, code=2, stream=None):
    print(msg, file=stream or sys.stdout)
    raise SystemExit(code)
