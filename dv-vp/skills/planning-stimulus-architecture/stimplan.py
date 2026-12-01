#!/usr/bin/env python3
"""stimplan - the only writer of a stimulus-plan directory.

Subcommands: init, add, set, delete, query, rehash, scan-agent, lint, stats,
diff-inputs, dispatch, export-mas. Exit codes: 0 ok, 1 lint errors, 2 usage
or input error."""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from stimlib import commands  # noqa: E402
from stimlib.inputs import InputError  # noqa: E402
from stimlib.store import StoreError  # noqa: E402

TOOL = os.path.abspath(__file__)
STAGES = range(1, 7)


def build_parser():
    p = argparse.ArgumentParser(prog="stimplan.py")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="create a stim directory from vPlan + RTL + agent sources")
    s.add_argument("--vplan", required=True)
    s.add_argument("--rtl", required=True)
    s.add_argument("--agent-src", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--force", action="store_true")

    for name in ("add", "set", "delete"):
        s = sub.add_parser(name, help=f"{name} one row (the only write path)")
        s.add_argument("table")
        s.add_argument("--dir", required=True)
        s.add_argument("--as-stage", type=int, required=True, choices=STAGES)
        if name != "add":
            s.add_argument("--key", action="append", default=[], required=True, help="Col=Value, once per key column")
        if name != "delete":
            s.add_argument("--set", action="append", default=[], required=True, help="Col=Value")

    s = sub.add_parser("query", help="read a table")
    s.add_argument("table")
    s.add_argument("--dir", required=True)
    s.add_argument("--where", action="append", default=[], help="Col=Value (exact) or Col~Text (contains)")
    s.add_argument("--fields")
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("rehash", help="accept a reviewed external edit of one table")
    s.add_argument("table")
    s.add_argument("--dir", required=True)
    s.add_argument("--reason", required=True)

    s = sub.add_parser("scan-agent", help="regex inventory of uvm_sequence_item classes")
    s.add_argument("--dir")
    s.add_argument("--agent-src")
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("lint", help="gate checks for stages 1..N")
    s.add_argument("--dir", required=True)
    s.add_argument("--stage", type=int, required=True, choices=STAGES)
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("stats", help="statistics block for reports and DV MAS")
    s.add_argument("--dir", required=True)

    s = sub.add_parser("diff-inputs", help="what changed in vPlan / RTL / agent sources since init")
    s.add_argument("--dir", required=True)
    s.add_argument("--rebaseline", action="store_true")

    s = sub.add_parser("dispatch", help="write the dispatch document for one stage")
    s.add_argument("--dir", required=True)
    s.add_argument("--stage", type=int, required=True, choices=STAGES)

    s = sub.add_parser("export-mas", help="write the DV MAS stimulus chapter tables")
    s.add_argument("--dir", required=True)
    s.add_argument("--out", required=True)
    return p


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        return commands.run(a, TOOL) or 0
    except (StoreError, InputError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    except Exception as e:  # exit 1 is reserved for lint ERRORs
        print(f"error: internal: {type(e).__name__}: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
