"""Gate checks (spec section 7). Stage N runs every check registered for stages 1..N."""
import re
from collections import namedtuple

from . import inputs, scan_agent, schema, store
from .util import base_name, has_token, in_range, includes_zero, parse_int, range_parts, split_top, tokens

Finding = namedtuple("Finding", "level code where msg")
CHECKS = []
INACTIVE = {"nosim", "out-of-scope", "needs-input"}
RESP_EN = re.compile(r"\b(?:fsm|state machine|handshake|peer|idle|done|report|ack)\b", re.I)
RESP_ZH = re.compile(r"状态机|握手|对端|空闲|完成|上报")
QUIESCE_EN = re.compile(r"\b(?:quiesce\w*|drain\w*|all[_ ]idle|idle report\w*)\b", re.I)
QUIESCE_ZH = re.compile(r"静止|排空|空闲上报|全空闲")
FSM_RE = re.compile(r"\bfsm\b|\bstate machine\b|状态机", re.I)


def check(stage):
    def deco(fn):
        CHECKS.append((stage, fn))
        return fn
    return deco


def E(code, where, msg):
    return Finding("ERROR", code, where, msg)


def W(code, where, msg):
    return Finding("WARN", code, where, msg)


class Ctx:
    """Everything a check may read: meta, vPlan rows, all seven tables, lazy scan-agent result."""

    def __init__(self, d):
        self.dir = d
        with store.locked(d):  # a snapshot consistent with meta, never one taken mid-write
            self.meta = store.load_meta(d)
            self.blobs = {n: store.read_bytes(d, n) for n in schema.TABLES}
        cols, rows = inputs.load_vplan(self.meta["vplan"])
        self.vcols = cols
        self.vplan = {r["Feature_ID"]: r for r in rows}
        self.headers, self.t = {}, {}
        for n, b in self.blobs.items():
            self.headers[n], self.t[n] = store.parse(n, b) if b is not None else (None, [])
        self._scan = None

    @property
    def scan(self):
        if self._scan is None:
            self._scan = {c["class"]: c for c in scan_agent.scan(self.meta["agent_src"])}
        return self._scan

    def active(self):
        return [r for r in self.t["stim_plan"] if r["Status"] not in INACTIVE]

    def seq(self):
        return {r["Seq_ID"]: r for r in self.t["stim_seqlib"]}

    def items(self, agent=None):
        return [r for r in self.t["stim_items"]
                if agent is None or agent in {base_name(x) for x in tokens(r["Agent"])}]

    def scenarios(self):
        return {(r["Scenario"], r["Profile"]): r for r in self.t["stim_scenarios"]}


def run(d, stage):
    ctx, out = Ctx(d), []
    for n, b in ctx.blobs.items():
        if b is None or store.sha(b) != ctx.meta["tables"].get(n):
            out.append(E("ext/external-write", n, "table missing or changed outside stimplan.py; "
                                                  "inspect it, then run `stimplan.py rehash`"))
        if b is not None and ctx.headers[n] != schema.TABLES[n].cols:
            out.append(E("schema/header", n, f"header must be exactly {','.join(schema.TABLES[n].cols)}"))
    for name, t in schema.TABLES.items():
        seen = set()
        for r in ctx.t[name]:
            k = schema.key_of(t, r)
            if k in seen:
                out.append(E("schema/dup-key", f"{name} {'/'.join(k)}", "duplicate primary key"))
            seen.add(k)
            for msg in schema.validate_row(t, r):
                out.append(E("schema/invalid", f"{name} {'/'.join(schema.key_of(t, r))}", msg))
    for st, fn in CHECKS:
        if st <= stage:
            out.extend(fn(ctx))
    return out


def entries(r):
    return {e.split("@")[0] for e in filter(None, r.get("Entry", "").split("|"))}


def entry_agents(r):
    """{entry: agents it applies to}; an unqualified entry applies to every agent of the row."""
    out = {}
    for tok in filter(None, r.get("Entry", "").split("|")):
        e, at, a = tok.partition("@")
        out.setdefault(e, set()).update({a} if at else agents_of(r))
    return out


def structs(r):
    return set(filter(None, r.get("Structure", "").split("|")))


def agents_of(r):
    return {base_name(x) for x in tokens(r.get("Agents", ""))}


def knobs(s):
    try:
        return schema.parse_knobs(s)
    except ValueError:
        return []


def bindings(s):
    try:
        return schema.parse_bindings(s)
    except ValueError:
        return []


def claims(s):
    try:
        return schema.parse_claims(s)
    except ValueError:
        return {}


RANK = {"None": 0, "Shared": 1, "Exclusive": 2}


def clash(a, b):
    """Infra IDs on which two claim maps conflict: Exclusive against any non-None claim."""
    return sorted(k for k in set(a) & set(b) if "None" not in (a[k], b[k]) and "Exclusive" in (a[k], b[k]))


def scenario_claims(ctx):
    """Scenario name -> strongest claim per Infra_ID over all its profiles."""
    agg = {}
    for (n, _p), r in ctx.scenarios().items():
        a = agg.setdefault(n, {})
        for i, lv in claims(r["Claims"]).items():
            a[i] = max(a.get(i, "None"), lv, key=RANK.get)
    return agg


def used_by(ctx):
    """Seq_ID -> names of scenarios that reach it through compose steps or Calls."""
    seq, used = ctx.seq(), {}

    def mark(sid, scn, seen):
        if sid in seen or sid not in seq:
            return
        seen.add(sid)
        used.setdefault(sid, set()).add(scn)
        for c in tokens(seq[sid]["Calls"]):
            mark(c, scn, seen)

    for c in ctx.t["stim_compose"]:
        if not c["Seq_ID"].startswith("scn:"):
            mark(c["Seq_ID"], c["Scenario"], set())
    return used


# ---- stage 1: classification ----------------------------------------------

@check(1)
def s1_rows(ctx):
    out = []
    plan = {r["Feature_ID"] for r in ctx.t["stim_plan"]}
    for fid, v in ctx.vplan.items():
        if inputs.is_sim(v) and fid not in plan:
            out.append(E("s1/missing-row", fid, "sim/emulation row has no stim_plan row"))
    for fid in sorted(plan - set(ctx.vplan)):
        out.append(E("s1/orphan-row", fid, "Feature_ID not in vPlan"))
    return out


@check(1)
def s1_axes(ctx):
    out = []
    for r in ctx.t["stim_plan"]:
        fid, st = r["Feature_ID"], r["Status"]
        if (r["Control"] == "C-NOSIM") != (st == "nosim"):
            out.append(E("s1/nosim-mismatch", fid, "Control=C-NOSIM and Status=nosim must go together"))
        if st in ("out-of-scope", "needs-input"):
            v = ctx.vplan.get(fid, {})
            if v.get("Link_to_Coverage", "").strip() and not _declared_na(v):
                out.append(W("s1/cov-inactive", fid, f"Status={st} but the vPlan links coverage; "
                                                     "stage 6 will require a mapping (s6/cov-unmapped)"))
            continue
        need = ["Control"] if st == "nosim" else ["Entry", "Structure", "Control"]
        miss = [c for c in need if not r[c].strip()]
        if miss:
            out.append(E("s1/missing-axis", fid, f"missing {', '.join(miss)}"))
        if st == "nosim":
            continue
        text = inputs.row_text(ctx.vplan.get(fid, {}))
        if (RESP_EN.search(text) or RESP_ZH.search(text)) and not entries(r) & {"E-PEER", "E-RESP"}:
            out.append(W("s1/resp-side", fid, "text suggests response-side behaviour but Entry has no E-PEER/E-RESP"))
        if (QUIESCE_EN.search(text) or QUIESCE_ZH.search(text)) and "S-QUIESCE" not in structs(r):
            out.append(W("s1/quiesce-hint", fid, "text suggests drain/idle determination but Structure has no S-QUIESCE"))
        if r["Control"] == "C-PRELOAD" and FSM_RE.search(text):
            out.append(W("s1/preload-fsm", fid, "C-PRELOAD on an FSM row; control FSMs must not be forced"))
        if not r["Ops"].strip():
            out.append(W("s1/ops-empty", fid, "Ops is empty"))
    return out


# ---- stage 2: transaction layer ---------------------------------------------

CONSTRAINT_NAME = re.compile(r"\bc_\w+")
TXN_ID = re.compile(r"txn_?id|tag", re.I)


@check(2)
def s2_items(ctx):
    out = []
    used = set()
    for r in ctx.active():
        used |= agents_of(r)
    have = set()
    for r in ctx.items():
        have |= {base_name(x) for x in tokens(r["Agent"])}
    for a in sorted(used - have):
        out.append(E("s2/agent-no-items", a, "agent used by stim_plan has no stim_items rows"))
    by_item = {}
    for r in ctx.items():
        by_item.setdefault(r["Item"], []).append(r)
    for item, rows in sorted(by_item.items()):
        agent_f = {r["Field"] for r in rows if r["Origin"] == "agent"}
        ext_f = {r["Field"] for r in rows if r["Origin"] == "ext"}
        scanned, cons = set(), set()
        if item not in ctx.scan:
            if agent_f:
                out.append(W("s2/scan-unknown-item", item, "scan-agent did not find this class; inventory unchecked"))
        else:
            scanned, cons, macros = scan_agent.all_fields(ctx.scan, item)
            for f in sorted(scanned - agent_f):
                out.append(E("s2/scan-missing", f"{item}.{f}", "field found by scan-agent is missing (Origin=agent)"))
            for f in sorted(agent_f - scanned):
                out.append(W("s2/scan-extra", f"{item}.{f}", "Origin=agent field not found by scan-agent; confirm it"))
            rand = scan_agent.field_rand(ctx.scan, item)
            for r in rows:
                if r["Origin"] == "agent" and r["Field"] in rand and r["Rand"] != rand[r["Field"]]:
                    out.append(E("s2/rand-mismatch", f"{item}.{r['Field']}",
                                 f"source declares rand={rand[r['Field']]}; an extension cannot change that"))
            if macros:
                out.append(W("s2/scan-macros", item,
                             f"{macros} macro line(s); fields declared by macros are invisible to scan-agent"))
        for f in sorted(ext_f & (scanned | agent_f)):
            out.append(E("s2/ext-dup", f"{item}.{f}", "Origin=ext field duplicates an existing field"))
        legal = set(cons)
        for r in rows:
            legal |= set(CONSTRAINT_NAME.findall(r["Legal_Constraint"]))
        for r in rows:
            out += _item_row(r, legal)
    return out


def _item_row(r, legal):
    out, w, g, rand = [], f"{r['Item']}.{r['Field']}", r["Group"], r["Rand"] == "y"
    if g == "TIMING" and rand:
        z = includes_zero(r["Range"])
        if z is False:
            out.append(E("s2/timing-no-zero", w, f"TIMING range {r['Range']!r} excludes 0"))
        elif z is None:
            out.append(W("s2/range-unparsed", w, f"cannot decide whether {r['Range']!r} includes 0"))
    if g == "INJECT" and not (has_token(r["Range"], "NONE") or includes_zero(r["Range"])):
        if any(k == "span" and (a is None or b is None) for k, a, b, _raw in range_parts(r["Range"])):
            out.append(W("s2/range-unparsed", w, f"cannot decide whether {r['Range']!r} holds NONE or 0"))
        else:
            out.append(E("s2/inject-no-none", w, "INJECT range needs NONE (or 0 for masks), e.g. {NONE,ERR_A}"))
    if g == "INJECT":
        if not r["Paired_Legal"].strip():
            out.append(E("s2/paired-legal-missing", w, "INJECT field needs Paired_Legal"))
        for c in CONSTRAINT_NAME.findall(r["Paired_Legal"]):
            if c not in legal:
                out.append(E("s2/paired-legal-unknown", w, f"Paired_Legal names unknown constraint {c}"))
    if g == "OBS" and rand:
        out.append(E("s2/obs-rand", w, "OBS fields must not be rand"))
    if g in ("TIMING", "CTRL", "INJECT", "OBS") and not r["Driver_Req"].strip():
        out.append(E("s2/driver-req-empty", w, f"{g} field needs Driver_Req ('existing' if already implemented)"))
    if g == "PROTO" and rand and not r["Default_Dist"].strip():
        out.append(W("s2/proto-no-dist", w, "PROTO field has no Default_Dist"))
    if r["Source"] == "inferred":
        out.append(W("s2/inferred", w, "legal range inferred; needs confirmation"))
    return out


@check(2)
def s2_roles(ctx):
    out, need_txn, roles, err_agents = [], set(), set(), set()
    for r in ctx.active():
        ea, st, ags = entry_agents(r), structs(r), agents_of(r)
        resp = ea.get("E-RESP", set()) | ea.get("E-PEER", set())
        need_txn |= ags if st & {"S-INTERLEAVE", "S-CONC"} else resp
        if "S-ERR" in st:
            err_agents |= ags
        roles |= {(a, "master") for a in ea.get("E-INIT", ())} | {(a, "slave") for a in resp}
    for a in sorted(need_txn):
        its = ctx.items(a)
        if its and not any(r["Group"] == "CTRL" and TXN_ID.search(r["Field"]) for r in its):
            out.append(E("s2/no-txn-id", a, "outstanding/out-of-order traffic but no CTRL txn_id/tag field"))
    for a in sorted(err_agents):
        its = ctx.items(a)
        if its and not any(r["Group"] == "INJECT" for r in its):
            out.append(W("s2/err-no-inject", a, "agent has S-ERR rows but no INJECT fields"))
    l1 = [s for s in ctx.t["stim_seqlib"] if s["Layer"] == "L1"]
    for a, role in sorted(roles):
        if not any(s["Role"] == role and a in {base_name(x) for x in tokens(s["Agents"])} for s in l1):
            out.append(E("s2/role-no-l1", f"{a}:{role}", "no L1 atomic seq for this agent and role"))
    fields = {}
    for r in ctx.items():
        fields.setdefault(r["Item"], set()).add(r["Field"])
    for s in l1:
        if s["Item"] not in fields:
            out.append(E("s2/l1-unknown-item", s["Seq_ID"], f"Item {s['Item']!r} not in stim_items"))
            continue
        for name, *_rest in knobs(s["Knobs"]):
            if name != "n_items" and name not in fields[s["Item"]]:
                out.append(E("s2/l1-bad-knob", s["Seq_ID"], f"knob {name!r} is not a field of {s['Item']}"))
    return out


# ---- stage 3: infrastructure ------------------------------------------------

INJ_REF = re.compile(r"item:(\w+)\.(\w+)")
AGENTLESS = {"E-CLKRST", "E-SIG", "E-BACKDOOR", "E-REG"}  # covered by entry kind, not by the row's bus agents


@check(3)
def s3_cover(ctx):
    out, infra = [], ctx.t["stim_infra"]

    def covers(e, a):
        return [i for i in infra
                if e in entries(i) and (a is None or a in {base_name(x) for x in tokens(i["Interfaces"])})]

    def targets(r, e):
        return [None] if e in AGENTLESS else (sorted(entry_agents(r).get(e, ())) or [None])

    for r in ctx.active():
        fid = r["Feature_ID"]
        for e in sorted(entries(r)):
            for a in targets(r, e):
                if not covers(e, a):
                    out.append(E("s3/entry-uncovered", fid, f"no infra covers {e}" + (f" on {a}" if a else "")))
        if "S-ERR" in structs(r) and not any(i["Injection_Channels"].strip()
                                             for e in entries(r) for a in targets(r, e) for i in covers(e, a)):
            out.append(E("s3/err-no-channel", fid, "S-ERR row but no covering infra has Injection_Channels"))
    return out


@check(3)
def s3_infra(ctx):
    out, infra, seq = [], ctx.t["stim_infra"], ctx.seq()
    inject = {(r["Item"], r["Field"]) for r in ctx.items() if r["Group"] == "INJECT"}
    eng_ids = {i["Infra_ID"] for i in infra if i["Kind"] in schema.ENG_KINDS}
    for i in infra:
        w = i["Infra_ID"]
        for item, field in INJ_REF.findall(i["Injection_Channels"]):
            if (item, field) not in inject:
                out.append(E("s3/inject-field-unknown", w, f"item:{item}.{field} is not an INJECT field"))
        if i["Kind"] == "peer" and not i["Consistency_Rules"].strip():
            out.append(E("s3/peer-no-rules", w, "peer model needs Consistency_Rules"))
        for s in sorted(tokens(i["Uses_L1"])):
            if seq.get(s, {}).get("Layer") != "L1":
                out.append(E("s3/uses-l1-unknown", w, f"Uses_L1 {s!r} is not an L1 seq"))
        if i["Kind"] == "preset" and i["Preset_Of"] not in eng_ids:
            out.append(E("s3/preset-of-unknown", w, f"Preset_Of {i['Preset_Of']!r} is not an engine/service infra"))
        if i["Kind"] in schema.ENG_KINDS and seq.get(w, {}).get("Layer") != "ENG":
            out.append(E("s3/eng-missing", w, "needs an ENG seqlib row whose Seq_ID equals the Infra_ID"))
    for s in ctx.t["stim_seqlib"]:
        if s["Layer"] == "ENG" and s["Seq_ID"] not in eng_ids:
            out.append(E("s3/eng-orphan", s["Seq_ID"], "ENG seq has no engine/service infra row"))
    probes = [i for i in infra if i["Kind"] == "probe"]
    if any(r["Control"] == "C-TRIG" for r in ctx.active()) and not probes:
        out.append(E("s3/trig-no-probe", "stim_infra", "C-TRIG rows exist but no probe infra"))
    if probes:
        rtl = ""
        for p in inputs.source_files(ctx.meta["rtl"]):
            with open(p, encoding="utf-8", errors="replace") as f:
                rtl += f.read() + "\n"
        for i in probes:
            for path in sorted(tokens(i["Interfaces"])):
                leaf = path.split(".")[-1]
                if not re.search(rf"\b{re.escape(leaf)}\b", rtl):
                    out.append(W("s3/probe-not-in-rtl", i["Infra_ID"], f"{leaf!r} not found in RTL"))
    return out


# ---- stage 4: sequence library -----------------------------------------------

DUP_JACCARD = 0.7


@check(4)
def s4_ops(ctx):
    out, seq = [], ctx.seq()
    want = {(r["Feature_ID"], op.strip()) for r in ctx.active() for op in r["Ops"].split(";") if op.strip()}
    have = {(m["Feature_ID"], m["Op"]): m for m in ctx.t["stim_ops_map"]}
    for fid, op in sorted(want - set(have)):
        out.append(E("s4/op-unmapped", f"{fid}:{op}", "op has no stim_ops_map row"))
    for (fid, op), m in sorted(have.items()):
        if (fid, op) not in want:
            out.append(E("s4/opsmap-orphan", f"{fid}:{op}", "ops_map row matches no stim_plan op"))
        if seq.get(m["Seq_ID"], {}).get("Layer") not in ("L1", "L2"):
            out.append(E("s4/opsmap-bad-seq", f"{fid}:{op}", f"Seq_ID {m['Seq_ID']!r} is not an L1/L2 seq"))
    return out


@check(4)
def s4_lib(ctx):
    out, seq = [], ctx.seq()
    for s in ctx.t["stim_seqlib"]:
        w = s["Seq_ID"]
        if s["Layer"] == "L2":
            try:
                c = schema.parse_contract(s["Contract"])
            except ValueError:
                c = {}
            miss = [k for k in schema.CONTRACT_KEYS if k not in c]
            if miss or not s["Pre"].strip() or not s["Post"].strip():
                out.append(E("s4/l2-no-contract", w, "L2 needs every contract key plus Pre and Post"
                             + (f" (missing {', '.join(miss)})" if miss else "")))
        for callee in sorted(tokens(s["Calls"])):
            tgt = seq.get(callee)
            if tgt is None:
                out.append(E("s4/calls-unknown", w, f"Calls {callee!r} is not in stim_seqlib"))
            elif s["Layer"] != "L2" or tgt["Layer"] not in ("L1", "L2") or callee == w:
                out.append(E("s4/calls-layer", w, f"{s['Layer']} may not call {tgt['Layer']} {callee!r}"))
            elif tgt["Layer"] == "L1" and tgt["Role"] == "slave":
                out.append(E("s4/calls-slave-l1", w, f"slave L1 {callee!r} runs only inside its service; "
                                                     "steer it with POLICY on that service"))
    groups = {}
    for s in ctx.t["stim_seqlib"]:
        if s["Layer"] in ("L1", "L2"):
            ags = frozenset(base_name(x) for x in tokens(s["Agents"]))
            key = (s["Layer"], ags, s["Item"], s["Role"]) if s["Layer"] == "L1" else (s["Layer"], ags)
            groups.setdefault(key, []).append(s)
    for ss in groups.values():
        for i in range(len(ss)):
            for j in range(i + 1, len(ss)):
                a = {k[0] for k in knobs(ss[i]["Knobs"])}
                b = {k[0] for k in knobs(ss[j]["Knobs"])}
                if a and b and len(a & b) / len(a | b) >= DUP_JACCARD:
                    out.append(W("s4/dup-suspect", f"{ss[i]['Seq_ID']}~{ss[j]['Seq_ID']}",
                                 f"same layer and agents, knob Jaccard {len(a & b) / len(a | b):.2f}; consider merging"))
    return out


# ---- stage 5: scenario composition ---------------------------------------------

META_OPS = {"repeat": {"REPEAT"}, "weight": {"CHOOSE"}, "preset": {"POLICY"}, "profile": set()}


class _Cycle(Exception):
    pass


def _values(v):
    """'3' -> [3]; '{0,1,±2}' -> [0, 1, 2, -2]; symbolic parts are skipped."""
    raw = split_top(v[1:-1]) if v.startswith("{") and v.endswith("}") else [v]
    out = []
    for x in raw:
        x = x.strip()
        n = parse_int(x[1:] if x.startswith("±") else x)
        if n is not None:
            out += [n, -n] if x.startswith("±") else [n]
    return out


@check(5)
def s5_compose(ctx):
    out, seq, scen = [], ctx.seq(), ctx.scenarios()
    names = {k[0] for k in scen}
    infra = {i["Infra_ID"]: i for i in ctx.t["stim_infra"]}
    for c in ctx.t["stim_compose"]:
        w = f"{c['Scenario']}:{c['Profile']}#{c['Step']}"
        if (c["Scenario"], c["Profile"]) not in scen:
            out.append(E("s5/compose-no-scenario", w, "Scenario:Profile is not in stim_scenarios"))
        ref, op, b = c["Seq_ID"], c["Op"], dict(bindings(c["Bindings"]))
        for k, want in META_OPS.items():
            if k in b and op not in want and not (k == "profile" and ref.startswith("scn:")):
                out.append(E("s5/meta-misuse", w, f"{k!r} only applies to {'/'.join(sorted(want))}"
                                                  + (" or a scn: reference" if k == "profile" else "")))
        if op == "POLICY" and not b:
            out.append(E("s5/policy-empty", w, "POLICY needs preset=<Infra_ID> or knob values"))
        if ref.startswith("scn:"):
            if ref[4:] not in names:
                out.append(E("s5/anon-seq", w, f"{ref} names no scenario"))
                continue
            if op in ("POLICY", "ALIGN"):
                out.append(E("s5/op-layer", w, f"{op} may not reference a scenario"))
            if (ref[4:], b.get("profile", "")) not in scen:
                out.append(E("s5/scn-ref-profile", w, f"{ref} needs Bindings profile=<existing profile>"))
            for k in sorted(set(b) - schema.META_BINDING_KEYS):
                out.append(E("s5/binding-unknown-knob", w, f"{k!r} is not allowed on a scenario reference"))
            continue
        s = seq.get(ref)
        if s is None:
            out.append(E("s5/anon-seq", w, f"{ref!r} is not in stim_seqlib"))
            continue
        layer = s["Layer"]
        if layer == "L1" and s["Role"] == "slave":
            out.append(E("s5/slave-l1-direct", w, f"slave L1 {ref!r} runs only inside its service; "
                                                  "steer it with POLICY on that service"))
        if (op == "POLICY") != (layer == "ENG"):
            out.append(E("s5/op-layer", w, "POLICY must reference ENG, and only POLICY may"))
        if op == "ALIGN" and layer not in ("L1", "L2"):
            out.append(E("s5/op-layer", w, "ALIGN only references L1/L2"))
        if op == "BG" and layer == "L1":
            out.append(E("s5/op-layer", w, "BG may not reference L1"))
        known = {k[0]: k[3] for k in knobs(s["Knobs"])}
        if layer == "ENG":
            policy = {p.split(":")[0].strip() for p in split_top(infra.get(ref, {}).get("Policies", ""), ";")}
            for k, v in b.items():
                if k == "preset":
                    p = infra.get(v)
                    if not p or p["Kind"] != "preset" or p["Preset_Of"] != ref:
                        out.append(E("s5/binding-unknown-knob", w, f"preset {v!r} is not a preset of {ref}"))
                elif k not in policy and k not in known:
                    out.append(E("s5/binding-unknown-knob", w, f"{k!r} is not a policy knob of {ref}"))
            continue
        for k, v in b.items():
            if k in schema.META_BINDING_KEYS:
                continue
            if k not in known:
                out.append(E("s5/binding-unknown-knob", w, f"{k!r} is not a knob of {ref}"))
                continue
            for val in _values(v):
                if in_range(val, known[k]) is False:
                    out.append(E("s5/binding-oob", w, f"{k}={v} is outside {known[k]}"))
    have = {(c["Scenario"], c["Profile"]) for c in ctx.t["stim_compose"]}
    for k, r in sorted(scen.items()):
        w = f"{k[0]}:{k[1]}"
        if r["Layer"] == "L3" and k not in have:
            out.append(E("s5/scenario-no-compose", w, "L3 scenario has no compose steps"))
        if r["Layer"] == "L4" and k in have:
            out.append(E("s5/l4-composed", w, "L4 is registry data run by the generic scheduler; "
                                              "put the steps in an L3 and give that L3 an L4_Role"))
        if r["Layer"] == "L3":
            try:
                c = schema.parse_contract(r["Contract"])
            except ValueError:
                c = {}
            miss = [x for x in schema.CONTRACT_KEYS if x not in c]
            if miss or not r["Pre"].strip() or not r["Post"].strip():
                out.append(E("s5/l3-no-contract", w, "L3 needs every contract key plus Pre and Post"
                                                     + (f" (missing {', '.join(miss)})" if miss else "")))
    return out


@check(5)
def s5_nesting(ctx):
    out, edges, memo = [], {}, {}
    for c in ctx.t["stim_compose"]:
        if c["Seq_ID"].startswith("scn:"):
            edges.setdefault(c["Scenario"], set()).add(c["Seq_ID"][4:])

    def depth(n, stack):
        if n in stack:
            raise _Cycle(n)
        if n not in memo:
            memo[n] = 1 + max((depth(m, stack | {n}) for m in edges.get(n, ())), default=0)
        return memo[n]

    for n in sorted(edges):
        try:
            d = depth(n, frozenset())
            if d > 2:
                out.append(E("s5/nesting", n, f"scenario nesting depth {d} exceeds 2"))
        except _Cycle as x:
            out.append(E("s5/nesting", n, f"scenario reference cycle through {x.args[0]}"))
    return out


def _ops_of(ctx, key, seen):
    """Ops used by a scenario, following scn: references."""
    if key in seen:
        return set()
    seen.add(key)
    ops = set()
    for c in ctx.t["stim_compose"]:
        if (c["Scenario"], c["Profile"]) == key:
            ops.add(c["Op"])
            if c["Seq_ID"].startswith("scn:"):
                ops |= _ops_of(ctx, (c["Seq_ID"][4:], dict(bindings(c["Bindings"])).get("profile", "")), seen)
    return ops


@check(5)
def s5_plan(ctx):
    out, scen = [], ctx.scenarios()
    names = {k[0] for k in scen}
    for r in ctx.t["stim_plan"]:
        fid, st = r["Feature_ID"], r["Status"]
        if st == "classified":
            out.append(E("s5/row-unmapped", fid, "still classified; needs Scenario:Profile and Status=mapped"))
            continue
        if st != "mapped":
            continue
        if (r["Scenario"], r["Profile"]) not in scen:
            out.append(E("s5/row-unmapped", fid, f"{r['Scenario']}:{r['Profile']} is not in stim_scenarios"))
        roles, st_ = set(filter(None, r["Campaign_Role"].split("|"))), structs(r)
        need = []
        if "S-INTERACT" in st_ and not any(x.startswith("pair:") for x in roles):
            need.append("pair:<Scenario>")
        if "S-QUIESCE" in st_ and "quiesce" not in roles:
            need.append("quiesce")
        if "S-LIFE" in st_ and "lifecycle" not in roles:
            need.append("lifecycle")
        if need:
            out.append(E("s5/l4-role-missing", fid, f"Campaign_Role needs {', '.join(need)}"))
        if "S-RACE" in st_ and "ALIGN" not in _ops_of(ctx, (r["Scenario"], r["Profile"]), set()):
            out.append(E("s5/race-no-align", fid, f"S-RACE row but {r['Scenario']}:{r['Profile']} has no ALIGN step"))
        elif "S-RACE" in st_:
            offs = [_values(c["Offset"].strip()) for c in ctx.t["stim_compose"]
                    if (c["Scenario"], c["Profile"]) == (r["Scenario"], r["Profile"]) and c["Op"] == "ALIGN"]
            if offs and all(v and 0 not in v for v in offs):
                out.append(E("s5/race-offset", fid, "S-RACE ALIGN offsets exclude 0; same-cycle alignment is never "
                                                    "produced (use e.g. {0,±1,±2})"))
        for x in sorted(roles):
            if x.startswith("pair:") and x[5:] not in names:
                out.append(E("s5/pair-unknown", fid, f"{x} names no scenario"))
    for k, s in sorted(scen.items()):
        if s["L4_Role"] == "pair" and s["Pair_With"] not in names:
            out.append(E("s5/pair-unknown", f"{k[0]}:{k[1]}", f"Pair_With {s['Pair_With']!r} names no scenario"))
    return out


@check(5)
def s5_claims(ctx):
    out, seq, scen = [], ctx.seq(), ctx.scenarios()
    infra = {i["Infra_ID"] for i in ctx.t["stim_infra"]}
    owners = [(s["Seq_ID"], s["Claims"]) for s in ctx.t["stim_seqlib"]]
    owners += [(f"{k[0]}:{k[1]}", r["Claims"]) for k, r in sorted(scen.items())]
    for where, cl in owners:
        for i in sorted(claims(cl)):
            if i not in infra:
                out.append(E("s5/claim-unknown", where, f"claim on unknown infra {i!r}"))

    def step_claims(c):
        ref = c["Seq_ID"]
        if c["Op"] == "POLICY":
            return {ref: "Exclusive"}
        if ref.startswith("scn:"):
            prof = dict(bindings(c["Bindings"])).get("profile", "")
            return claims(scen.get((ref[4:], prof), {}).get("Claims", ""))
        return claims(seq.get(ref, {}).get("Claims", ""))

    steps = {}
    for c in ctx.t["stim_compose"]:
        steps.setdefault((c["Scenario"], c["Profile"]), []).append(c)
    for k, cs in sorted(steps.items()):
        conc = [c for c in cs if c["Op"] in ("PAR", "BG", "ALIGN")]
        pairs = {}
        for x in conc:
            for y in conc:
                if x is not y:
                    pairs[frozenset((x["Step"], y["Step"]))] = (x, y)
        for x in (c for c in cs if c["Op"] == "BG"):
            for y in cs:
                if y is not x:
                    pairs[frozenset((x["Step"], y["Step"]))] = (x, y)
        for x, y in pairs.values():
            for i in clash(step_claims(x), step_claims(y)):
                out.append(E("s5/claim-conflict", f"{k[0]}:{k[1]}",
                             f"steps {x['Step']} and {y['Step']} run concurrently and conflict on {i}"))
    agg = scenario_claims(ctx)
    for k, r in sorted(scen.items()):
        if r["L4_Role"] == "pair" and r["Pair_With"] in agg:
            for i in clash(claims(r["Claims"]), agg[r["Pair_With"]]):
                out.append(E("s5/pair-conflict", f"{k[0]}:{k[1]}", f"paired with {r['Pair_With']} but both claim {i}"))
    return out


@check(5)
def s5_states(ctx):
    out, edges, uses = [], set(), []
    for s in ctx.t["stim_seqlib"]:
        if s["Layer"] == "L2" and s["Pre"]:
            uses.append((s["Seq_ID"], s["Pre"]))
            if s["Post"]:
                edges.add((s["Pre"], s["Post"]))
    for (n, p), r in sorted(ctx.scenarios().items()):
        if r["Pre"]:
            uses.append((f"{n}:{p}", r["Pre"]))
            if r["Post"]:
                edges.add((r["Pre"], r["Post"]))
    reach, grown = {schema.RESET_STATE}, True
    while grown:
        grown = False
        for a, b in edges:
            if a in reach and b not in reach:
                reach.add(b)
                grown = True
    for where, pre in uses:
        if pre not in reach:
            out.append(E("s5/unreachable-pre", where, f"pre_state {pre!r} is unreachable from {schema.RESET_STATE}"))
    return out


@check(5)
def s5_reuse(ctx):
    out, used = [], used_by(ctx)
    infra_l1 = set()
    for i in ctx.t["stim_infra"]:
        infra_l1 |= tokens(i["Uses_L1"])
    for s in ctx.t["stim_seqlib"]:
        sid, layer, n = s["Seq_ID"], s["Layer"], len(used.get(s["Seq_ID"], ()))
        if layer == "L2" and n == 1 and s["Reuse_Scope"] != "private":
            out.append(W("s5/l2-single-use", sid, "L2 seq used by one scenario; reuse it or mark it private"))
        if layer in ("L1", "L2") and n == 0 and sid not in infra_l1:
            out.append(W("s5/unused-seq", sid, "seq is never referenced"))
    presets = {i["Infra_ID"] for i in ctx.t["stim_infra"] if i["Kind"] == "preset"}
    refd = {v for c in ctx.t["stim_compose"] for k, v in bindings(c["Bindings"]) if k == "preset"}
    for p in sorted(presets - refd):
        out.append(W("s5/preset-unused", p, "preset is never used by a POLICY step"))
    return out


# ---- stage 6: audit ----------------------------------------------------------

@check(6)
def s6_cov(ctx):
    if "Link_to_Coverage" not in ctx.vcols:
        return []
    plan, out = {r["Feature_ID"]: r for r in ctx.t["stim_plan"]}, []
    for fid, v in ctx.vplan.items():
        if not (inputs.is_sim(v) and v.get("Link_to_Coverage", "").strip()):
            continue
        if plan.get(fid, {}).get("Status") == "mapped":
            continue
        if _declared_na(v):
            out.append(W("s6/cov-declared-na", fid, "vPlan declares Coverage_Method=N/A yet links coverage; "
                                                    "not mapped here, raise the dangling link upstream"))
        else:
            out.append(E("s6/cov-unmapped", fid, "row has coverage links but no mapped stimulus"))
    return out


def _declared_na(v):
    return v.get("Coverage_Method", "").strip().upper() in ("N/A", "NA", "NONE")
