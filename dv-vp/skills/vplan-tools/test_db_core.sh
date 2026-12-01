#!/usr/bin/env bash
# test_db_core.sh — persistent-SQLite store core tests.
# Store-layer tests drive vplanlib.store directly through the Python API;
# command-layer tests drive the CLI (vplan.py): every data command takes a
# .db path, validate exports the review CSV when the gate passes, and
# export-csv/import-csv move data between the .db and the derived CSV.

set -o pipefail
VP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMPROOT="$(mktemp -d "$HOME/.cache/vplan-tools-test/db.XXXXXX")"
trap 'rm -rf "$TMPROOT"' EXIT
VP="python3 $VP_DIR/vplan.py"

# Python preamble for every snippet: sys.path at the vplan-tools dir, the
# store API imported, the schema loaded from VP_DIR/vplan_schema.tsv.
# Snippet bodies receive paths as sys.argv[2:], print machine-checkable
# lines, and must avoid $ and backticks (the preamble is expanded by bash).
PY_PRE='import sys
sys.path.insert(0, sys.argv[1])
import csv, sqlite3
from vplanlib.schema import Schema
from vplanlib.store import Store, StoreError, SQLITE_MAGIC
SCH = Schema(sys.argv[1] + "/vplan_schema.tsv")'

_py() { python3 - "$@"; }

_pass=0 _fail=0 _failed=""
_tname() { echo "[TEST] $1"; }
_pass_msg() { echo "  PASS: $1"; ((_pass++)) || true; }
_fail_msg() { echo "  FAIL: $1  (expected: $2, got: $3)"; ((_fail++)) || true; _failed="$_failed\n  $1"; }
_assert_eq() { local e="$1" a="$2" n="$3"; a="$(echo -n "$a" | xargs)"; e="$(echo -n "$e" | xargs)"
  [[ "$a" == "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "'$e'" "'$a'"; }
_assert_exit() { local ee="$1" n="$2"; shift 2; "$@" &>/dev/null; local a=$?
  [[ $a -eq $ee ]] && _pass_msg "$n" || _fail_msg "$n" "exit $ee" "exit $a"; }

test_init_creates_db() {
  _tname "init_creates_db"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local out; out="$(_py "$VP_DIR" "$d/vplan.db" <<PY
$PY_PRE

db = sys.argv[2]
s = Store.create(db, SCH)
s.conn.close()
with open(db, "rb") as fh:
    head = fh.read(16)
print("MAGIC", "OK" if head == SQLITE_MAGIC else "BAD")
PY
)"
  _assert_eq "MAGIC OK" "$out" "create makes a SQLite file"
}

test_csv_input_is_refused() {
  _tname "csv_input_is_refused"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  echo "Feature_ID" > "$d/old.csv"
  local out; out="$(_py "$VP_DIR" "$d/old.csv" <<PY
$PY_PRE

try:
    Store.open(sys.argv[2], SCH)
    print("NO-ERROR")
except StoreError as exc:
    print("StoreError:", exc)
PY
)"
  _assert_contains "$out" "StoreError" "a CSV path raises StoreError"
  _assert_contains "$out" "import-csv" "and names the migration command"
}

test_roundtrip_survives() {
  _tname "roundtrip_survives"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" "$d/export.csv" <<PY
$PY_PRE

db, exp = sys.argv[2], sys.argv[3]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01", "Description": "a value, with a comma"})
s.commit()
s.conn.close()

s = Store.open(db, SCH)
print("COUNT", s.count())
desc = s.schema.names.index("Description")
print("DESC", s.rows()[0][desc])
s.export_csv(exp)
s.conn.close()

with open(exp, newline="", encoding="utf-8") as fh:
    rows = list(csv.reader(fh))
print("EXPORT", rows[1][rows[0].index("Description")])
PY
)"
  _assert_eq "1" "$(sed -n '1s/^COUNT //p' <<<"$out")" "row count survives reopen"
  _assert_eq "a value, with a comma" "$(sed -n '2s/^DESC //p' <<<"$out")" "embedded comma survives reopen"
  _assert_eq "a value, with a comma" "$(sed -n '3s/^EXPORT //p' <<<"$out")" "and survives export_csv"
}

test_external_write_detected() {
  _tname "external_write_detected"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01", "Description": "original"})
s.commit()
s.conn.close()

tamper = sqlite3.connect(db)
tamper.execute("UPDATE vplan SET Description='tampered' WHERE Feature_ID='MOD.A.01'")
tamper.commit()
tamper.close()

s = Store.open(db, SCH)
ok, expected, actual = s.verify_meta()
print("TAMPER", ok, expected is not None, expected != actual)
s.conn.close()
PY
)"
  _assert_eq "TAMPER False True True" "$out" "external write fails verify_meta"
}

test_meta_is_stable_across_validates() {
  _tname "meta_is_stable_across_validates"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01", "Description": "same"})
s.commit()
s.conn.close()

s = Store.open(db, SCH)
ok1, e1, a1 = s.verify_meta()
ok2, e2, a2 = s.verify_meta()
s.conn.close()
s = Store.open(db, SCH)
ok3, e3, a3 = s.verify_meta()
s.conn.close()
print("STABLE", ok1, ok2, ok3, e1 == a1, e2 == a2, e3 == a3)
PY
)"
  _assert_eq "STABLE True True True True True True" "$out" "verify_meta ok, and again ok (no false trips)"
}

test_open_is_read_only() {
  _tname "open_is_read_only"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE
import hashlib

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01"})
s.commit()
s.conn.close()

def sha():
    with open(db, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()

before = sha()
s = Store.open(db, SCH)
ok, expected, actual = s.verify_meta()
s.conn.close()
after = sha()
print("READONLY", before == after, ok, expected == actual)
PY
)"
  _assert_eq "READONLY True True True" "$out" "open+close leaves the .db bytes untouched"
}

test_ord_tamper_detected() {
  _tname "ord_tamper_detected"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01"})
s.append({"Feature_ID": "MOD.B.02"})
s.commit()
s.conn.close()

tamper = sqlite3.connect(db)
tamper.execute("UPDATE vplan SET ord = 99 WHERE ord = 1")
tamper.execute("UPDATE vplan SET ord = 1 WHERE ord = 2")
tamper.execute("UPDATE vplan SET ord = 2 WHERE ord = 99")
tamper.commit()
tamper.close()

s = Store.open(db, SCH)
ok, expected, actual = s.verify_meta()
print("TAMPER-ORD", ok, expected is not None, expected != actual)
s.conn.close()
PY
)"
  _assert_eq "TAMPER-ORD False True True" "$out" "external ord renumbering fails verify_meta"
}

test_all_commands_accept_db() {
  _tname "all_commands_accept_db"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  $VP add-feature "$db" --id=MOD.A.02 >/dev/null
  $VP set-field "$db" --id=MOD.A.01 --method=sim --level=unit >/dev/null
  $VP rename-id "$db" --id=MOD.A.02 --to=MOD.A.99 >/dev/null
  $VP delete-feature "$db" --id=MOD.A.99 >/dev/null
  _assert_eq "1" "$($VP query "$db" --count)" "full write cycle works on .db"
  $VP stats "$db" >/dev/null 2>&1
  _assert_eq "0" "$?" "stats works on .db"
  $VP stage-columns "$db" >/dev/null 2>&1
  _assert_eq "0" "$?" "stage-columns works on .db"
}

test_validate_auto_exports_csv() {
  _tname "validate_auto_exports_csv"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 --feature=f --sub-feature=s --method=sim \
    --level=unit --priority=basic --coverage-method=Testcase \
    --test-type=Other --tb-component=some_agent >/dev/null
  $VP validate "$db" >/dev/null 2>&1
  _assert_eq "0" "$?" "validate exits 0 on a clean table"
  _assert_eq "Feature_ID" "$(head -1 "$d/vplan.csv" | cut -d, -f1)" \
    "validate auto-exports vplan.csv with the schema header"
}

test_export_csv_manual() {
  _tname "export_csv_manual"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 --sub-feature="s" >/dev/null
  $VP export-csv "$db" --out="$d/out.csv" >/dev/null
  _assert_eq "MOD.A.01" "$(cut -d, -f1 "$d/out.csv" | tail -1)" \
    "export-csv writes the row"
}

test_write_does_not_auto_export() {
  _tname "write_does_not_auto_export"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  [[ ! -e "$d/vplan.csv" ]] && _pass_msg "add-feature does not export CSV" \
    || _fail_msg "add-feature does not export CSV" "no vplan.csv" "it exists"
}

test_import_csv_lists_every_missing_column() {
  _tname "import_csv_lists_every_missing_column"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/imp.db"
  # Schema header with Method and Level removed: exactly two missing columns.
  printf 'Feature_ID,Req_Location,Spec_Hash,Feature,Sub_Feature,Description,Verification_Goal,Pass_Fail,Test_Type,Priority,Coverage_Method,Link_to_Coverage,Cov,Missing_Coverage,FV_Type,Gen,Chk,TB_Component\n' > "$d/bad.csv"
  local out rc
  out="$($VP import-csv "$d/bad.csv" --output="$db" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "import-csv with two missing columns exits 2"
  _assert_contains "$out" "missing column: Method" "error lists Method"
  _assert_contains "$out" "missing column: Level" "error lists Level"
}

test_import_csv_missing_src_clean_error() {
  _tname "import_csv_missing_src_clean_error"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local out rc
  out="$($VP import-csv "$d/nope.csv" --output="$d/imp.db" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "import-csv with nonexistent src exits 2"
  _assert_contains "$out" "no such file" "clean error names the problem"
}

test_import_csv_non_utf8_clean_error() {
  _tname "import_csv_non_utf8_clean_error"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/imp.db"
  local hdr; hdr="$(grep -v '^#' "$VP_DIR/vplan_schema.tsv" | cut -f1 | paste -sd, -)"
  # A legacy file with a raw 0xff byte in a free-text column: the reader
  # (surrogateescape) accepts it, but sqlite binding must not traceback.
  printf '%s\nMOD.A.01,,,,,legacy \xff byte here\n' "$hdr" > "$d/legacy.csv"
  local out rc
  out="$($VP import-csv "$d/legacy.csv" --output="$db" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "import-csv on a non-UTF-8 legacy CSV exits 2"
  _assert_not_contains "$out" "Traceback" "no raw traceback"
  _assert_contains "$out" "cannot parse" "clean StoreError names the problem"
}

test_init_missing_parent_dir_clean_error() {
  _tname "init_missing_parent_dir_clean_error"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local out rc
  out="$($VP init "$d/no/such/dir/vplan.db" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "init into a missing parent dir exits 2"
  _assert_not_contains "$out" "Traceback" "no raw traceback"
  _assert_contains "$out" "cannot create" "clean StoreError names the problem"
  # Same defect class on import-csv --output, which writes via its own connect.
  local hdr; hdr="$(grep -v '^#' "$VP_DIR/vplan_schema.tsv" | cut -f1 | paste -sd, -)"
  printf '%s\nMOD.A.01\n' "$hdr" > "$d/ok.csv"
  out="$($VP import-csv "$d/ok.csv" --output="$d/no/such/dir/imp.db" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "import-csv --output into a missing parent dir exits 2"
  _assert_contains "$out" "cannot create" "and reports the clean error"
}

test_snapshot_bad_db_no_snapdir_left() {
  _tname "snapshot_bad_db_no_snapdir_left"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local out rc
  out="$($VP snapshot "$d/nope.db" --tag=x 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "snapshot on a missing .db exits 2"
  _assert_not_contains "$out" "Traceback" "no raw traceback"
  [[ ! -e "$d/.vplan-snapshots" ]] && _pass_msg "no .vplan-snapshots dir left behind" \
    || _fail_msg "no .vplan-snapshots dir left behind" "dir absent" "it exists"
}

test_snapshot_db() {
  _tname "snapshot_db"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  $VP snapshot "$db" --tag=baseline >/dev/null
  _assert_eq "1" "$(ls "$d/.vplan-snapshots/" 2>/dev/null | grep -c 'baseline\.db')" \
    "snapshot stores a .db file"
  $VP add-feature "$db" --id=MOD.A.02 >/dev/null
  # `query --since=<tag>` reads the snapshot's .db and emits a keyed diff: a
  # header row plus -/+ rows. Only MOD.A.02 differs from the baseline, so it
  # appears as the added row.
  local diffout; diffout="$($VP query "$db" --since=baseline --fields=Feature_ID 2>/dev/null)"
  _assert_contains "$diffout" "MOD.A.02" "--since reads the snapshot .db"
}

test_merge_db_inputs() {
  _tname "merge_db_inputs"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  $VP init "$d/w1.db" >/dev/null
  $VP init "$d/w2.db" >/dev/null
  $VP add-feature "$d/w1.db" --id=L2.RD.TIMEOUT --feature=Read \
    --sub-feature="timeout handling" --desc="read path timeout" >/dev/null
  $VP add-feature "$d/w2.db" --id=L2.WR.TIMEOUT --feature=Write \
    --sub-feature="timeout handling" --desc="write path timeout" >/dev/null
  $VP merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" >/dev/null 2>&1
  _assert_eq "2" "$($VP query "$d/m.db" --count)" "merge keeps both rows"
  _assert_eq "Feature_ID" "$(head -1 "$d/m.csv" | cut -d, -f1)" \
    "merge auto-exports the merged .csv"
  _assert_eq "0" "$($VP validate "$d/m.db" >/dev/null 2>&1; echo $?)" \
    "merged db validates"
}

test_merge_dedupe_still_works() {
  _tname "merge_dedupe_still_works"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  $VP init "$d/w1.db" >/dev/null
  $VP init "$d/w2.db" >/dev/null
  $VP add-feature "$d/w1.db" --id=L2.AAA.DUP --sub-feature=dup --desc=d --goal=g >/dev/null
  $VP add-feature "$d/w2.db" --id=L2.ZZZ.DUP --sub-feature=dup --desc=d --goal=g >/dev/null
  $VP merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" --report="$d/r.md" >/dev/null 2>&1
  _assert_eq "1" "$($VP query "$d/m.db" --count)" "full triple duplicate collapses"
  _assert_contains "$(cat "$d/r.md")" "L2.ZZZ.DUP" "report names the dropped ID"
}

test_gen_cov_reads_db() {
  _tname "gen_cov_reads_db"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 --link-to-coverage=pkg.x_cg.point \
    --description="grant goes to highest priority requester" \
    --verification-goal="verify highest priority wins contention" >/dev/null
  local out; out="$($VP gen-cov "$db" --out="$d/cov" 2>&1)"
  _assert_eq "0" "$?" "gen-cov reads a .db"
  _assert_contains "$out" "coverpoints" "gen-cov emits its summary"
}

test_gen_cov_missing_file() {
  _tname "gen_cov_missing_file"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local out rc
  out="$($VP gen-cov "$d/missing.db" --out="$d/cov" 2>&1)"; rc=$?
  _assert_eq "2" "$rc" "gen-cov on a missing .db exits 2"
  _assert_contains "$out" "no such vPlan" "clean error names the missing file"
}

test_batch_appends_share_one_transaction() {
  _tname "batch_appends_share_one_transaction"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE
import sqlite3

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01"})
s.append({"Feature_ID": "MOD.A.02"})
# A second connection sees only committed rows: both appends must still be
# inside one open transaction, or the first append committed on its own.
c2 = sqlite3.connect(db)
print("BEFORE", c2.execute("SELECT COUNT(*) FROM vplan").fetchone()[0])
s.append({"Feature_ID": "MOD.A.03"})
print("MID", c2.execute("SELECT COUNT(*) FROM vplan").fetchone()[0])
c2.close()
s.commit()
print("AFTER", s.count())
s.conn.close()
PY
)"
  _assert_eq "BEFORE 0" "$(sed -n '1p' <<<"$out")" "first appends are not committed per row"
  _assert_eq "MID 0" "$(sed -n '2p' <<<"$out")" "and stay uncommitted until commit()"
  _assert_eq "AFTER 3" "$(sed -n '3p' <<<"$out")" "one commit() persists all appends"
}

test_rename_ids_single_transaction() {
  _tname "rename_ids_single_transaction"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  local out; out="$(_py "$VP_DIR" "$db" <<PY
$PY_PRE
import sqlite3

db = sys.argv[2]
s = Store.create(db, SCH)
s.append({"Feature_ID": "MOD.A.01"})
s.append({"Feature_ID": "MOD.A.02"})
s.append({"Feature_ID": "MOD.A.03"})
s.commit()
s.rename_ids([("MOD.A.01", "MOD.A.99"), ("MOD.A.02", "MOD.A.98")])
c2 = sqlite3.connect(db)
print("BEFORE", sorted(r[0] for r in c2.execute('SELECT "Feature_ID" FROM vplan')))
c2.close()
s.commit()
ok, e, a = s.verify_meta()
print("AFTER", s.feature_ids(), ok)
s.conn.close()
PY
)"
  _assert_eq "BEFORE ['MOD.A.01', 'MOD.A.02', 'MOD.A.03']" "$(sed -n '1p' <<<"$out")" \
    "rename_ids is one transaction"
  _assert_eq "AFTER ['MOD.A.99', 'MOD.A.98', 'MOD.A.03'] True" "$(sed -n '2p' <<<"$out")" \
    "one commit() lands the whole rename"
}

_assert_contains() { [[ "$1" == *"$2"* ]] && _pass_msg "$3" || _fail_msg "$3" "contains '$2'" "not found"; }
_assert_not_contains() { [[ "$1" != *"$2"* ]] && _pass_msg "$3" || _fail_msg "$3" "not contains '$2'" "found"; }

for t in test_init_creates_db test_csv_input_is_refused test_roundtrip_survives \
         test_external_write_detected test_meta_is_stable_across_validates \
         test_open_is_read_only test_ord_tamper_detected \
         test_all_commands_accept_db test_validate_auto_exports_csv \
         test_export_csv_manual test_write_does_not_auto_export \
         test_import_csv_lists_every_missing_column test_import_csv_missing_src_clean_error \
         test_import_csv_non_utf8_clean_error test_init_missing_parent_dir_clean_error \
         test_snapshot_bad_db_no_snapdir_left \
         test_snapshot_db          test_merge_db_inputs test_merge_dedupe_still_works \
         test_gen_cov_reads_db test_gen_cov_missing_file \
         test_batch_appends_share_one_transaction test_rename_ids_single_transaction; do "$t"; done

echo ""
echo "========================================"
echo "Tests: $((_pass + _fail)) total, $_pass pass, $_fail fail"
[[ $_fail -gt 0 ]] && echo -e "Failed:$_failed"
[[ $_fail -gt 0 ]] && exit 1 || exit 0
