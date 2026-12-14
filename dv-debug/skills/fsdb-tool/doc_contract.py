"""What test_skill_docs.py holds the skill docs to: retired wording, required statements, column and parameter references."""

import re

# Wording of behavior that is gone; each later change appends what it retires.
STALE = [
    r"object field exits? 2",
    r"exits? 2 with a hint",
    r"Exit codes: 2 = name not found",
    r"\b\w+_ps\b",
    r"values? (are )?bare hex",
    r"--depth-limit",
    r"\$Q rc\b",
    r"\brc --(check|verify|note|color)",
    r"--check\b",
    r"unresolved",
    r"exits? 5",
    r"Xvfb",
    r"\bT1-T2\b",
    r"exact FSDB ticks",
    r"Header only",
    r"@<[^>]*-1>",
    r"\+ ?\d* ?clocks?>|- ?\d+ clocks?>",
    r"bare number",
    r"(?<![\w.@])@\d+(?![\d.]*(fs|ps|ns|us|ms|s|cyc))\b",
    r"\bobjs F\b",
    r"\bfsdb_objs\b",
    r"FSDBQ_BUILDDIR",
    r"FSDBQ_DEBUG=1 adds the compiler",
    r"-kdb -lca",                         # tracing needs no -kdb compile (slang reads vcs_rebuild)
    r"-debug_access\+all -kdb",          # objq dumps need no -kdb either (checked on THU)
    r"KDB is unavailable",
    r"missing signal or KDB",
    r"TB or interface signal",            # slang follows interface port connections
    r"FSDB and KDB loaded",
    # analyses retired: the tools read, the agent judges
    r"\bfsdb_(timeline|errors|state|hs)\b",
    r"\$Q (timeline|errors|state|hs)\b",
    r"\bfsdbq (timeline|errors|state|hs)\b",
    r"\brtl_(fsm|cdc|uninit)\b",
    r"\bcov_why\b",
    r"`cause`",
    r"inputs@produce",
    r"--timeline\b",
    r"--errors\b",
]
# (doc, column word, command): the word must be in fsdbq_core.COLS[command]
# ('objq <cmd>': objq.COLS[cmd]).
COLUMN_REFS = [
    ("debugging-with-waveforms/hang.md", "last_change", "last-activity"),
    ("fsdb-class-objects/SKILL.md", "born", "objq list"),
    ("fsdb-tool/SKILL.md", "rel", "changes"),
    ("debugging-with-waveforms/SKILL.md", "rel", "sample"),
]
# Doc texts that must stay (they state an exit code's meaning).
MUST_SAY = [
    ("debugging-with-waveforms/preparing-dumps.md", "exit 2"),
    ("debugging-with-waveforms/preparing-dumps.md", "Exit 1"),
    ("fsdb-class-objects/SKILL.md", "exit 1 ("),
]
QUOTED_PREFIXES = ("# note:", "# at", "# window", "(none", "try:", "did you mean:")

LOG_KEYS = {"n", "exp", "got", "sent", "received", "started", "offending"}  # run.log fields: log text, not fsdbq output


# The tools are the dv-tools package's: skills call them by command name (on PATH; in pi the
# dv-tools extension puts dv-tools/bin there) or as MCP tools, never by a path into a skill.
OLD_TOOL_PATHS = re.compile(
    r"<this skill's directory>/(fsdbq|covq|objq|fsdbrc|rtlq)|<fsdb-tool dir>|<fsdb-rc dir>|"
    r"rtlq/rtlq\.(py|md)|python3 <rtlq>|\$RT/rtlq|\$VT/rtlq|dv-debug/skills/fsdb-tool/rtlq|dv-debug/mcp/")

CALL_HEAD = re.compile(r"^(fsdb|cov|obj)_[a-z_]+(\s|$)")
NUM_PARAMS = ("max", "depth", "max_stages", "first")
