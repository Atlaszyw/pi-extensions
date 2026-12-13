"""Where the dv-tools package is, for flow scripts in other packages that import its
Python tools (rtlq, slang_db). Packages outside dv-tools carry a byte-identical copy
(dv-tools/scripts/test_dvtools_path.py checks them): edit dv-tools/scripts/dvtools_path.py.

Order: the dv-tools directory beside an ancestor of this file's real path (the
repository, also when the skill is reached through a link such as ~/.claude/skills/*),
then $DV_TOOLS, then ~/Tools/fsdb_tool (the flat install: the files side by side).
The repository comes first so that a worktree uses its own dv-tools even when pi's
dv-tools extension has set DV_TOOLS to another checkout's.
Python 3.6 compatible, standard library only.
"""
import os

WHY = "dv-tools not found (install the dv-tools pi package or set DV_TOOLS)"


def find(rel, here=None):
    """The directory holding rel, a path inside dv-tools such as
    'fsdb-tool/rtlq.py' (so .../dv-tools/fsdb-tool), or ~/Tools/fsdb_tool when
    only the flat install has it; None when dv-tools is nowhere."""
    d = os.path.dirname(os.path.realpath(here or __file__))
    while True:
        cand = os.path.join(d, "dv-tools", rel)
        if os.path.isfile(cand):
            return os.path.dirname(cand)
        up = os.path.dirname(d)
        if up == d:
            break
        d = up
    env = os.environ.get("DV_TOOLS")
    if env:
        cand = os.path.join(os.path.expanduser(env), rel)
        if os.path.isfile(cand):
            return os.path.dirname(cand)
    flat = os.path.expanduser(os.path.join("~", "Tools", "fsdb_tool"))
    if os.path.isfile(os.path.join(flat, os.path.basename(rel))):
        return flat
    return None


def why():
    return WHY
