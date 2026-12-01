#!/usr/bin/env python3
"""chkgen - the only writer of a chk/ work directory.

Subcommands so far: init, add, set, delete, query, rehash, sections, lint, scaffold, compile, smoke, triage-batch, window, package, verdict, review, stats, status, report, batches, dispatch, pending, remap. Exit codes: 0 ok,
1 lint or run failure, 2 usage or input error."""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from chklib import commands  # noqa: E402
from chklib.store import StoreError  # noqa: E402

TOOL = os.path.abspath(__file__)
STAGES = (1, 2, 3)
LINT_STAGES = (1, 2, 3, 4)


def build_parser():
    p = argparse.ArgumentParser(prog="chkgen.py")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="create a chk directory from docs + RTL + env")
    s.add_argument("--doc", action="append", default=[], required=True, help="PATH:ROLE[:PRIO], ROLE=spec|ruling|notes")
    s.add_argument("--rtl", required=True)
    s.add_argument("--env", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--rule-id-regex")
    s.add_argument("--global", dest="glob", help="comma-separated global sections, e.g. §0,§13")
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

    s = sub.add_parser("sections", help="list doc sections, show one with its related sections, or batch them")
    s.add_argument("--dir", required=True)
    s.add_argument("--show", metavar="SID", help="print every registered doc's section with this number (or only "
                   "<doc>:<sid>, e.g. RULINGS.md:§1) and the sections related to it, e.g. §5")
    s.add_argument("--batches", action="store_true", help="spec leaf sections packed into batches")
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("lint", help="run the gate checks of stages 1..N")
    s.add_argument("--dir", required=True)
    s.add_argument("--stage", type=int, required=True, choices=LINT_STAGES)
    s.add_argument("--upto-batch", type=int, metavar="B",
                   help="stage-1 batch gate: s1/section-uncovered only for sections of batches 1..B of "
                        "`batches --stage=1`, s1/rule-id-uncovered only for IDs with no section in a later batch")
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("scaffold", help="write chk_pkg/chk_report/chk_dump and checkers.f under <env>/checkers/gen")
    s.add_argument("--dir", required=True)

    s = sub.add_parser("compile", help="scaffold, sync, run build.compile; promote generated rows to compiled")
    s.add_argument("--dir", required=True)
    s.add_argument("--baseline", action="store_true", help="compile the env without checkers (records env_probe)")

    s = sub.add_parser("smoke", help="one smoke round over build.seeds; updates statuses from the logs")
    s.add_argument("--dir", required=True)

    s = sub.add_parser("triage-batch", help="failing rows to triage this round (cascade-aware)")
    s.add_argument("--dir", required=True)
    s.add_argument("--k", type=int, default=5)
    s.add_argument("--json", action="store_true")

    for name, h in (("window", "sample the signals around the first failure into triage/<ID>/window.tsv"),
                    ("package", "write triage/<ID>/package.md for the judge"),
                    ("verdict", "validate and apply a judge verdict JSON"),
                    ("review", "validate and apply a mapping review JSON")):
        s = sub.add_parser(name, help=h)
        s.add_argument("--dir", required=True)
        s.add_argument("--chk", required=True)
        if name in ("verdict", "review"):
            s.add_argument("--file", required=True)
        if name == "verdict":
            s.add_argument("--no-wave", action="store_true", help="no waveform exists; only UNDECIDABLE/ENV_VIOLATES_CONTRACT")

    s = sub.add_parser("stats", help="Category x Status counts and the number of covered categories")
    s.add_argument("--dir", required=True)

    s = sub.add_parser("status", help="round, status counts and the next orchestration step")
    s.add_argument("--dir", required=True)
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("report", help="write chk/report.md")
    s.add_argument("--dir", required=True)

    s = sub.add_parser("batches", help="batches of section ids (stage 1) or Chk_IDs (stage 2: draft, stage 3: mapped)")
    s.add_argument("--dir", required=True)
    s.add_argument("--stage", type=int, required=True, choices=STAGES)
    s.add_argument("--json", action="store_true")

    s = sub.add_parser("dispatch", help="write the dispatch document for one subagent task")
    s.add_argument("--dir", required=True)
    s.add_argument("--stage", type=int, choices=(1, 2, 3, 4))
    s.add_argument("--batch", type=int)
    s.add_argument("--fix", metavar="ID")
    s.add_argument("--reextract", metavar="ID")
    s.add_argument("--chk", metavar="ID")
    s.add_argument("--review", action="store_true")

    s = sub.add_parser("pending", help="append an open question to pending.md (stages 1, 2 and 3)")
    s.add_argument("--dir", required=True)
    s.add_argument("--as-stage", type=int, required=True)
    s.add_argument("--chk", required=True)
    s.add_argument("--ref", required=True, help="Spec_Ref, e.g. '§5 R3'")
    s.add_argument("--question", required=True)

    s = sub.add_parser("remap", help="stage 3: a needed concept is missing from signal_map (once per row)")
    s.add_argument("--dir", required=True)
    s.add_argument("--as-stage", type=int, required=True)
    s.add_argument("--chk", required=True)
    s.add_argument("--concept", required=True)
    s.add_argument("--reason", required=True)

    s = sub.add_parser("rehash", help="accept a reviewed external edit of one table")
    s.add_argument("table")
    s.add_argument("--dir", required=True)
    s.add_argument("--reason", required=True)
    return p


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        return commands.run(a, TOOL) or 0
    except StoreError as e:
        print(f"error: {e}", file=sys.stderr)
        return getattr(e, "exit_code", 2)
    except Exception as e:  # exit 1 is reserved for lint/run failures
        print(f"error: internal: {type(e).__name__}: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
