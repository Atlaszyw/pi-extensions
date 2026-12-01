"""Single source of truth for the three checker tables."""
import re

CATEGORIES = ["ORD", "LAT", "SHAPE", "DISP", "ARB", "GATE", "CAP", "STARVE", "LIFE", "ONCE", "CANCEL",
              "STATUS", "EFFECT", "CNT", "LOSSY", "SAMPLE", "RACE", "QSC", "LIVE", "ISO"]
FOCUS = {"ORD", "DISP", "ARB"}
NEW_RE = re.compile(r"^NEW:[A-Za-z][A-Za-z0-9_-]*$")
SIGNAL_RE = re.compile(r"^[A-Za-z_]\w*(\[\d+(:\d+)?\])?$")
CHK_ID_RE = re.compile(r"^CHK_([A-Za-z0-9]+)_(\d{3})$")

STATUS = ["draft", "pending", "mapped", "generated", "compiled", "smoke_ok", "not_activated", "failing",
          "mapping_review", "fix_map", "fix_code", "reextract", "dut_bug", "env_issue", "stuck"]
STAGE_STATUS = {1: {"draft", "pending"}, 2: {"mapped", "pending"}, 3: {"generated", "pending", "fix_map"}}  # fix_map only via `remap` (set refuses it)
STAGE_FROM = {1: {"", "draft", "pending", "reextract"},
              2: {"draft", "mapped", "fix_map", "pending"},
              3: {"mapped", "generated", "fix_code", "pending"}}
DISPOSITION = ["rows", "none", "interface"]
ALL = "*"


class Table:
    def __init__(self, name, cols, key, enums=None, required=(), owners=None):
        self.name = name
        self.cols = cols
        self.key = key
        self.enums = enums or {}
        self.required = set(required) | set(key)
        self.owners = owners  # {stage: set(cols) | ALL}


_C1 = ["Chk_ID", "Spec_Ref", "Spec_Quote", "Category", "Property", "Preconditions", "Switches", "Threshold"]

TABLES = {t.name: t for t in [
    Table("checkers",
          _C1 + ["Observability", "Map_Keys", "Form", "Artifact", "Status", "Fix_Count", "Sem_Hash"],
          ("Chk_ID",), enums={"Status": STATUS}, required=("Category",),
          owners={1: set(_C1) | {"Status"}, 2: {"Observability", "Map_Keys", "Status"},
                  3: {"Form", "Artifact", "Status"}}),
    Table("signal_map", ["Concept", "Scope", "Signal", "Width", "Align", "Evidence", "Confidence"],
          ("Concept",), owners={2: ALL}),
    Table("sections", ["Doc", "Section", "Title", "Disposition", "Note"], ("Doc", "Section"),
          enums={"Disposition": DISPOSITION}, required=("Disposition",), owners={1: ALL}),
]}


def key_of(t, row):
    return tuple(row.get(c, "") for c in t.key)


def validate_row(t, row):
    errs = []
    for c in sorted(t.required):
        if not row.get(c, ""):
            errs.append(f"{c} is required")
    for c, allowed in t.enums.items():
        if row.get(c, "") and row[c] not in allowed:
            errs.append(f"{c}={row[c]!r} not in {allowed}")
    if t.name == "checkers":
        cat, cid = row.get("Category", ""), row.get("Chk_ID", "")
        if cat and cat not in CATEGORIES and not NEW_RE.match(cat):
            errs.append(f"Category={cat!r} is neither one of the {len(CATEGORIES)} categories nor NEW:<name>")
        m = CHK_ID_RE.match(cid)
        if cid and not m:
            errs.append(f"Chk_ID={cid!r} must look like CHK_<CAT>_<NNN>")
        elif m and cat:
            want = "NEW" if cat.startswith("NEW:") else cat
            if m.group(1) != want:
                errs.append(f"Chk_ID {cid} does not match Category {cat} (expected CHK_{want}_<NNN>)")
        fc = row.get("Fix_Count", "")
        if fc and not fc.isdigit():
            errs.append("Fix_Count must be a non-negative integer")
    if t.name == "signal_map" and row.get("Signal") and not SIGNAL_RE.match(row["Signal"]):
        errs.append(f"Signal={row['Signal']!r} must be a signal name or bit slice")
    return errs
