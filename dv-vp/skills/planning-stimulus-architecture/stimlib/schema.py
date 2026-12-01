"""Single source of truth for the seven stimulus-plan tables (spec section 5)."""
import re

from .util import split_top

ENTRY = ["E-INIT", "E-RESP", "E-PEER", "E-STREAM", "E-LAYER", "E-REG", "E-SIG", "E-CLKRST", "E-BACKDOOR"]
STRUCTURE = ["S-BASIC", "S-CORNER", "S-CAUSAL", "S-CONC", "S-INTERLEAVE", "S-RACE", "S-EVENT", "S-ERR",
             "S-RECONF", "S-LIFE", "S-QUIESCE", "S-INTERACT", "S-STRESS", "S-PERF", "S-CSR"]
CONTROL = ["C-RAND", "C-TRIG", "C-PRELOAD", "C-NOSIM"]
DRIVER_SIDE = ["INIT", "RESP", "MIXED"]
STATUS = ["classified", "mapped", "needs-input", "nosim", "out-of-scope"]
CAMPAIGN_ROLES = ["none", "quiesce", "lifecycle", "overlay", "stress"]
ITEM_GROUPS = ["PROTO", "TIMING", "CTRL", "RSP", "INJECT", "OBS"]
ORIGIN = ["agent", "ext"]
SOURCE = ["agent", "rtl", "vplan", "inferred"]
YN = ["y", "n"]
INFRA_KINDS = ["engine", "service", "peer", "stream_src", "stream_sink", "translator", "sig_api",
               "clkrst", "backdoor_api", "injector", "probe", "preset"]
ENG_KINDS = {"engine", "service", "peer", "stream_src", "stream_sink", "translator"}
LAYERS = ["L1", "ENG", "L2"]
LAYER_OWNER = {"L1": 2, "ENG": 3, "L2": 4}
ROLES = ["master", "slave"]
REUSE = ["agent", "module", "private"]
OPS = ["SEQ", "PAR", "BG", "ALIGN", "REPEAT", "CHOOSE", "POLICY"]
META_BINDING_KEYS = {"repeat", "weight", "profile", "preset"}
SCN_LAYERS = ["L3", "L4"]
L4_ROLES = ["none", "pair", "quiesce", "lifecycle", "overlay", "stress"]
TIERS = ["ci", "nightly", "weekly"]
CONTRACT_KEYS = ["is_background", "needs_exclusive", "changes_config", "reset_safe", "excludes_lifecycle"]
CLAIM_LEVELS = ["None", "Shared", "Exclusive"]
RESET_STATE = "ST_RESET"
ALL = "*"


class Table:
    def __init__(self, name, cols, key, enums=None, multi=(), required=(), owners=None, qualified=()):
        self.name = name
        self.qualified = set(qualified)  # values may carry an '@<agent>' suffix
        self.cols = cols
        self.key = key
        self.enums = enums or {}
        self.multi = set(multi)
        self.required = set(required) | set(key)
        # {stage: set_of_columns | ALL}; None means stim_seqlib, which is owned per Layer.
        self.owners = owners


TABLES = {t.name: t for t in [
    Table("stim_plan",
          ["Feature_ID", "Group", "Entry", "Multi", "Structure", "Control", "Driver_Side", "Agents", "Ops",
           "Scenario", "Profile", "Campaign_Role", "Status", "Notes"],
          ("Feature_ID",),
          enums={"Entry": ENTRY, "Structure": STRUCTURE, "Control": CONTROL,
                 "Driver_Side": DRIVER_SIDE, "Status": STATUS},
          multi=("Entry", "Structure"), required=("Status",), qualified=("Entry",),
          owners={1: {"Feature_ID", "Group", "Entry", "Multi", "Structure", "Control", "Driver_Side",
                      "Agents", "Ops", "Status", "Notes"},
                  5: {"Scenario", "Profile", "Campaign_Role", "Status", "Notes"}}),
    Table("stim_items",
          ["Agent", "Item", "Field", "Origin", "Group", "Type", "Rand", "Range", "Legal_Constraint",
           "Default_Dist", "Paired_Legal", "Driver_Req", "Source", "Notes"],
          ("Item", "Field"),
          enums={"Origin": ORIGIN, "Group": ITEM_GROUPS, "Rand": YN, "Source": SOURCE},
          required=("Agent", "Origin", "Group", "Type", "Rand"), owners={2: ALL}),
    Table("stim_infra",
          ["Infra_ID", "Kind", "Entry", "Interfaces", "Policies", "Injection_Channels", "Consistency_Rules",
           "Uses_L1", "Preset_Of", "Notes"],
          ("Infra_ID",), enums={"Kind": INFRA_KINDS, "Entry": ENTRY}, multi=("Entry",),
          required=("Kind",), owners={3: ALL}),
    Table("stim_seqlib",
          ["Seq_ID", "Layer", "Owner", "Agents", "Item", "Role", "Knobs", "Calls", "Pre", "Post", "Contract",
           "Claims", "Reuse_Scope", "Private_Reason", "Intent"],
          ("Seq_ID",), enums={"Layer": LAYERS, "Role": ROLES, "Reuse_Scope": REUSE},
          required=("Layer", "Reuse_Scope", "Intent"), owners=None),
    Table("stim_compose",
          ["Scenario", "Profile", "Step", "Op", "Seq_ID", "Bindings", "Anchor", "Offset"],
          ("Scenario", "Profile", "Step"), enums={"Op": OPS}, required=("Op", "Seq_ID"), owners={5: ALL}),
    Table("stim_scenarios",
          ["Scenario", "Profile", "Layer", "Group", "Intent", "Contract", "Claims", "Pre", "Post", "L4_Role",
           "Pair_With", "Regression_Tier", "Weight"],
          ("Scenario", "Profile"),
          enums={"Layer": SCN_LAYERS, "L4_Role": L4_ROLES, "Regression_Tier": TIERS},
          required=("Layer", "Group", "Intent", "L4_Role", "Regression_Tier", "Weight"), owners={5: ALL}),
    Table("stim_ops_map", ["Feature_ID", "Op", "Seq_ID", "Bindings"], ("Feature_ID", "Op"),
          required=("Seq_ID",), owners={4: ALL}),
]}

KNOB_RE = re.compile(r"^(\w+):(\w[\w ]*?(?:\s*\[[^\]]*\])*):([^:]*):(.+)$")
CLAIM_RE = re.compile(r"^(\w+):(None|Shared|Exclusive)$")


def parse_knobs(s):
    """'n:int:1:[1:16];addr:bit[31:0]:0:[0:255]' -> [(name, type, default, range)]."""
    out = []
    for part in split_top(s or "", ";"):
        m = KNOB_RE.match(part)
        if not m:
            raise ValueError(f"bad knob {part!r} (want name:type:default:range)")
        out.append(tuple(x.strip() for x in m.groups()))
    return out


def parse_contract(s):
    out = {}
    for part in split_top(s or "", ";"):
        k, eq, v = part.partition("=")
        k, v = k.strip(), v.strip()
        if not eq or k not in CONTRACT_KEYS or v not in ("0", "1"):
            raise ValueError(f"bad contract item {part!r} (want key=0|1, keys: {', '.join(CONTRACT_KEYS)})")
        out[k] = v
    return out


def parse_claims(s):
    out = {}
    for part in split_top(s or "", ";"):
        m = CLAIM_RE.match(part)
        if not m:
            raise ValueError(f"bad claim {part!r} (want Infra_ID:None|Shared|Exclusive)")
        out[m.group(1)] = m.group(2)
    return out


def parse_bindings(s):
    out = []
    for part in split_top(s or "", ","):
        k, eq, v = part.partition("=")
        if not eq or not re.fullmatch(r"\w+", k.strip()):
            raise ValueError(f"bad binding {part!r} (want knob=value)")
        out.append((k.strip(), v.strip()))
    return out


def key_of(t, row):
    return tuple(row.get(k, "").strip() for k in t.key)


def _try(errs, label, fn, value):
    try:
        fn(value)
    except ValueError as x:
        errs.append(f"{label}: {x}")


def _v_plan(r):
    e = []
    agents = {x.strip().split("[")[0] for x in r.get("Agents", "").split("|") if x.strip()}
    for tok in filter(None, r.get("Entry", "").split("|")):
        _, at, agent = tok.partition("@")
        if at and agent not in agents:
            e.append(f"Entry: {tok!r} names agent {agent!r} that is not in Agents")
    m = r.get("Multi", "").strip()
    if m and not (m == "N" or m.isdigit()):
        e.append("Multi must be empty, an integer or N")
    for tok in filter(None, r.get("Campaign_Role", "").split("|")):
        if tok not in CAMPAIGN_ROLES and not re.fullmatch(r"pair:\w+", tok):
            e.append(f"Campaign_Role: illegal token {tok!r}")
    return e


def _v_infra(r):
    if r.get("Kind") == "preset" and not r.get("Preset_Of", "").strip():
        return ["Kind=preset requires Preset_Of"]
    return []


def _v_seqlib(r):
    e = []
    _try(e, "Knobs", parse_knobs, r.get("Knobs", ""))
    _try(e, "Contract", parse_contract, r.get("Contract", ""))
    _try(e, "Claims", parse_claims, r.get("Claims", ""))
    if r.get("Layer") == "L1":
        if not r.get("Item", "").strip():
            e.append("L1 requires Item")
        if r.get("Role", "") not in ROLES:
            e.append("L1 requires Role master|slave")
        if r.get("Reuse_Scope") != "agent":
            e.append("L1 requires Reuse_Scope=agent")
    if r.get("Reuse_Scope") == "private" and not r.get("Private_Reason", "").strip():
        e.append("Reuse_Scope=private requires Private_Reason")
    return e


def _v_compose(r):
    e = []
    if not r.get("Step", "").strip().isdigit():
        e.append("Step must be a non-negative integer")
    _try(e, "Bindings", parse_bindings, r.get("Bindings", ""))
    if r.get("Op") == "ALIGN" and not (r.get("Anchor", "").strip() and r.get("Offset", "").strip()):
        e.append("ALIGN requires Anchor and Offset")
    return e


def _v_scen(r):
    e = []
    w = r.get("Weight", "").strip()
    if w and not (w.isdigit() and int(w) > 0):
        e.append("Weight must be a positive integer")
    _try(e, "Contract", parse_contract, r.get("Contract", ""))
    _try(e, "Claims", parse_claims, r.get("Claims", ""))
    if r.get("L4_Role") == "pair" and not r.get("Pair_With", "").strip():
        e.append("L4_Role=pair requires Pair_With")
    return e


_EXTRA = {"stim_plan": _v_plan, "stim_infra": _v_infra, "stim_seqlib": _v_seqlib,
          "stim_compose": _v_compose, "stim_scenarios": _v_scen}


def validate_row(t, row):
    """Every per-row rule for table t; returns a list of messages (empty when valid)."""
    errs = [f"{c} is required" for c in sorted(t.required) if not row.get(c, "").strip()]
    for c, allowed in t.enums.items():
        v = row.get(c, "").strip()
        if not v:
            continue
        vals = v.split("|") if c in t.multi else [v]
        bad = [x for x in vals if (x.split("@")[0] if c in t.qualified else x) not in allowed]
        if bad:
            errs.append(f"{c}: illegal value(s) {', '.join(bad)}; legal: {'|'.join(allowed)}")
    errs += _EXTRA.get(t.name, lambda _r: [])(row)
    return errs
