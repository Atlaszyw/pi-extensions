#!/usr/bin/env python3
"""vplan.py — SQLite-backed vPlan CLI.

A vPlan is a persistent SQLite database (.db). Every operation is a
transaction against it; the CSV is a derived artifact produced by
`export-csv` (manually or at gates). Nothing outside vplan.py may write
the .db -- `validate` verifies a content digest and reports any external
write as `external-write`.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from vplanlib import commands, explain  # noqa: E402
from vplanlib.export import cmd_export_groups  # noqa: E402
from vplanlib.gencov import cmd_gen_cov  # noqa: E402
from vplanlib.scan import cmd_scan_rtl  # noqa: E402
from vplanlib.schema import Schema, SchemaError  # noqa: E402
from vplanlib.store import StoreError  # noqa: E402

VP_DIR = os.path.dirname(os.path.abspath(__file__))
SCHEMA_FILE = os.path.join(VP_DIR, "vplan_schema.tsv")

SUBCOMMANDS = (
    "init add-feature set-field delete-feature rename-id query validate"
    " explain columns stats snapshot stage-columns merge scan-rtl gen-cov"
    " export-csv import-csv export-groups"
)

DISPATCH = {
    "init": commands.cmd_init,
    "add-feature": commands.cmd_add,
    "set-field": commands.cmd_set,
    "delete-feature": commands.cmd_delete,
    "rename-id": commands.cmd_rename,
    "query": commands.cmd_query,
    "validate": commands.cmd_validate,
    "columns": commands.cmd_columns,
    "stats": commands.cmd_stats,
    "snapshot": commands.cmd_snapshot,
    "stage-columns": commands.cmd_stagecolumns,
    "merge": commands.cmd_merge,
    "scan-rtl": cmd_scan_rtl,
    "gen-cov": cmd_gen_cov,
    "export-csv": commands.cmd_export_csv,
    "import-csv": commands.cmd_import_csv,
    "export-groups": cmd_export_groups,
}


def cmd_explain(argv, sch):
    cats = argv or explain.ORDER
    for cat in cats:
        print(explain.TEXT.get(cat, "unknown: %s" % cat))
        print()
    return 0


DISPATCH["explain"] = cmd_explain


def usage():
    print("Usage: python3 vplan.py <subcommand> [args...]")
    print("Subcommands: %s" % SUBCOMMANDS)


def main(argv):
    if not argv:
        usage()
        return 0
    cmd, rest = argv[0], argv[1:]
    if cmd in ("help", "--help", "-h"):
        usage()
        return 0
    fn = DISPATCH.get(cmd)
    if fn is None:
        print("ERROR: unknown subcommand: %s" % cmd)
        return 2
    try:
        sch = Schema(SCHEMA_FILE)
    except SchemaError as exc:
        print("ERROR: %s" % exc)
        return 2
    try:
        return fn(rest, sch)
    except StoreError as exc:
        print("ERROR: %s" % exc)
        return 2
    except BrokenPipeError:
        os._exit(0)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
