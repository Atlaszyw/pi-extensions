#!/usr/bin/env bash
# test_db_race.sh — concurrency and crash-recovery tests for the .db store.

set -o pipefail
VP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VP="python3 $VP_DIR/vplan.py"
TMPROOT="$(mktemp -d "$HOME/.cache/vplan-tools-test/race.XXXXXX")"
trap 'rm -rf "$TMPROOT"' EXIT

PY_PRE='import sys, os
sys.path.insert(0, sys.argv[1])
from vplanlib.schema import Schema
from vplanlib.store import Store, StoreError
SCH = Schema(sys.argv[1] + "/vplan_schema.tsv")'

_py() { python3 - "$@"; }

_pass=0 _fail=0 _failed=""
_tname() { echo "[TEST] $1"; }
_pass_msg() { echo "  PASS: $1"; ((_pass++)) || true; }
_fail_msg() { echo "  FAIL: $1  (expected: $2, got: $3)"; ((_fail++)) || true; _failed="$_failed\n  $1"; }
_assert_eq() { local e="$1" a="$2" n="$3"; a="$(echo -n "$a" | xargs)"; e="$(echo -n "$e" | xargs)"
  [[ "$a" == "$e" ]] && _pass_msg "$n" || _fail_msg "$n" "'$e'" "'$a'"; }

test_concurrent_writers_do_not_lose_rows() {
  _tname "concurrent_writers_do_not_lose_rows"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  # Two processes race to add 20 rows each with distinct IDs.
  for p in A B; do
    ( for i in $(seq -w 1 20); do
        $VP add-feature "$db" --id=MOD.$p.$i >/dev/null 2>&1
      done ) &
  done
  wait
  local n; n="$($VP query "$db" --count)"
  _assert_eq "40" "$n" "all 40 concurrent rows survive"
  local out rc=0; out="$($VP validate "$db" 2>&1)" || rc=$?
  _assert_eq "0" "$rc" "the raced table still validates"
  _assert_not_contains "$out" "external-write" "no digest trip after racing"
}

test_crash_mid_write_leaves_table_intact() {
  _tname "crash_mid_write_leaves_table_intact"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  # Start a write and kill it before it finishes. The write itself is a ~20 ms
  # commit, so this kill lands after commit on most machines; the
  # crash-mid-merge test below is the one that kills inside an open
  # transaction. This one only pins the recovery of a small raced write.
  ( $VP set-field "$db" --id=MOD.A.01 --description="slow write in progress" & echo $! > "$TMPROOT/pid" ) 
  # Give the child a moment to open the db, then kill.
  sleep 0.3
  kill -9 "$(cat "$TMPROOT/pid")" 2>/dev/null
  wait 2>/dev/null
  local n; n="$($VP query "$db" --count)"
  _assert_eq "1" "$n" "the committed row is still there"
  local out rc=0; out="$($VP validate "$db" 2>&1)" || rc=$?
  _assert_eq "0" "$rc" "the table still validates after a killed writer"
}

test_rename_serializes_against_writer() {
  _tname "rename_serializes_against_writer"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"; local db="$d/vplan.db"
  $VP init "$db" >/dev/null
  $VP add-feature "$db" --id=MOD.A.01 >/dev/null
  $VP add-feature "$db" --id=MOD.B.01 >/dev/null
  # A helper holds BEGIN IMMEDIATE for 1.5 s while rename-id runs. Without
  # _begin_write (the C1 regression: cmd_rename UPDATE'd store.conn directly)
  # the rename dies with `database is locked`; with it, the busy handler
  # waits out the holder and the rename lands.
  python3 - "$VP_DIR" "$db" <<PY >"$d/holder.out" 2>&1 &
$PY_PRE
import time
s = Store.open(sys.argv[2], SCH)
s.append({"Feature_ID": "MOD.C.01"})
time.sleep(1.5)
s.commit()
s.conn.close()
PY
  local hpid=$!
  sleep 0.3
  local out rc=0; out="$($VP rename-id "$db" --id=MOD.B.01 --to=MOD.B.99 2>&1)" || rc=$?
  _assert_eq "0" "$rc" "rename-id survives a held write lock (busy handler)"
  wait "$hpid" 2>/dev/null
  _assert_eq "1" "$($VP query "$db" --count --id=MOD.B.99)" "the rename landed"
  _assert_eq "1" "$($VP query "$db" --count --id=MOD.C.01)" "and the other writer's row landed"
  _assert_eq "3" "$($VP query "$db" --count)" "no row was lost to the race"
  local vout vrc=0; vout="$($VP validate "$db" 2>&1)" || vrc=$?
  _assert_eq "0" "$vrc" "the raced table still validates"
  _assert_not_contains "$vout" "external-write" "no digest trip after the rename race"
}

test_crash_mid_merge_leaves_table_intact() {
  _tname "crash_mid_merge_leaves_table_intact"
  local d; d="$(mktemp -d "$TMPROOT/t.XXXXXX")"
  local n=50000; local total=$((2 * n))
  # Two lint-clean workers whose rows are all distinct, so merge keeps all of
  # them and the append loop -- the whole on-disk write phase -- is long.
  _py "$VP_DIR" "$d/w1.db" "$d/w2.db" <<PY
$PY_PRE

for path in sys.argv[2:]:
    s = Store.create(path, SCH)
    pfx = "W1" if "w1" in path else "W2"
    for i in range($n):
        s.append({"Feature_ID": "MOD.%s.%05d" % (pfx, i), "Sub_Feature": "s",
                  "Description": "desc %s %d" % (pfx, i), "Method": "sim",
                  "Level": "unit", "Priority": "basic",
                  "Coverage_Method": "Testcase", "Test_Type": "Other",
                  "TB_Component": "some_agent"})
    s.commit()
    s.conn.close()
PY
  # Time a full merge to budget the kill point: 45% of the duration lands
  # mid-append-loop (the append window is ~27-68% of the merge on this box),
  # i.e. inside the open write transaction, not after its commit.
  local t0 t1 probe_ms
  t0=$(date +%s%N)
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/probe.db" \
    >/dev/null 2>&1
  t1=$(date +%s%N)
  probe_ms=$(( (t1 - t0) / 1000000 ))
  _assert_eq "$total" "$($VP query "$d/probe.db" --count)" "probe merge keeps all rows"
  # Kill the same merge mid-write.
  python3 "$VP_DIR/vplan.py" merge --inputs="$d/w1.db,$d/w2.db" --output="$d/m.db" \
    >"$d/victim.out" 2>"$d/victim.err" &
  local pid=$!
  local kill_at; kill_at=$(awk "BEGIN{printf \"%.3f\", ${probe_ms} * 0.45 / 1000}")
  sleep "$kill_at"
  local killed=0
  kill -9 "$pid" 2>/dev/null && killed=1
  _assert_eq "1" "$killed" "victim was still running when killed (kill at ${kill_at}s)"
  local wrc=0; wait "$pid" 2>/dev/null; wrc=$?
  _assert_eq "137" "$wrc" "killed merge died of SIGKILL"
  _assert_not_contains "$(cat "$d/victim.err")" "Traceback" "no traceback from the killed merge"
  # The outcome must be a whole transaction: no .db, a rolled-back empty .db,
  # or the complete merge -- never a partial row set with a stale digest.
  local out; out="$(_py "$VP_DIR" "$d/m.db" <<PY 2>&1
$PY_PRE

db = sys.argv[2]
if not os.path.isfile(db):
    print("ABSENT")
else:
    try:
        s = Store.open(db, SCH)
    except StoreError as exc:
        print("BAD", exc)
    else:
        ok, e, a = s.verify_meta()
        print("STATE", s.count(), ok)
        s.conn.close()
PY
)"
  _assert_not_contains "$out" "Traceback" "no raw traceback reading the killed db"
  case "$out" in
    ABSENT*)
      _pass_msg "killed merge left no output .db (clean)"
      ;;
    "STATE 0 True"|"STATE $total True")
      _pass_msg "killed merge recovered to a whole transaction ($out)"
      ;;
    STATE*)
      _fail_msg "killed merge leaves only whole transactions" "STATE 0 True or STATE $total True" "$out"
      ;;
    BAD*)
      _fail_msg "killed merge leaves an openable .db" "openable" "$out"
      ;;
    *)
      _fail_msg "killed merge outcome parseable" "ABSENT/STATE/BAD" "$out"
      ;;
  esac
  if [[ "$out" == "STATE 0 True" ]]; then
    local vrc=0; $VP validate "$d/m.db" >/dev/null 2>&1 || vrc=$?
    _assert_eq "0" "$vrc" "a rolled-back merge still validates"
  fi
}

_assert_not_contains() { [[ "$1" != *"$2"* ]] && _pass_msg "$3" || _fail_msg "$3" "not contain '$2'" "found it"; }

for t in test_concurrent_writers_do_not_lose_rows \
         test_crash_mid_write_leaves_table_intact \
         test_rename_serializes_against_writer \
         test_crash_mid_merge_leaves_table_intact; do "$t"; done

echo ""
echo "========================================"
echo "Tests: $((_pass + _fail)) total, $_pass pass, $_fail fail"
[[ $_fail -gt 0 ]] && echo -e "Failed:$_failed"
[[ $_fail -gt 0 ]] && exit 1 || exit 0
