"""Gate checks. Stage N runs every check registered for stages 1..N."""
import os
import re
import sys
from collections import namedtuple

from . import docs, schema, store, util

Finding = namedtuple("Finding", "level code where msg")
CHECKS = []
SPEC_REF_RE = re.compile(r"^§\d+(\.\d+)*(\s.*)?$")
THRESHOLD_RE = re.compile(r"^(\d+@§\S+|csr:[A-Z][A-Z0-9_]*@§\S+|\?)$")
RTL_NAME_RE = re.compile(r"\b\w+_(q|r|d|ff|reg|nxt)\b|\w\[\d")
THRESHOLD_CATS = {"LAT", "DISP", "LIVE"}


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
    """Everything a check may read: meta, the parsed tables and pending.md."""

    def __init__(self, d, upto_batch=None):
        self.dir = d
        self.upto_batch = upto_batch  # stage-1 batch gate (lint --upto-batch), see s1_coverage
        with store.locked(d):  # a snapshot consistent with meta, never one taken mid-write
            self.meta = store.load_meta(d)
            self.blobs = {n: store.read_bytes(d, n) for n in schema.TABLES}
        self.headers, self.t = {}, {}
        for n, b in self.blobs.items():
            self.headers[n], self.t[n] = store.parse(n, b) if b is not None else (None, [])
        p = os.path.join(d, "pending.md")
        self.pending = {}
        if os.path.exists(p):
            with open(p, encoding="utf-8-sig") as f:
                self.pending = util.parse_pending(f.read())


def run(d, stage, upto_batch=None):
    ctx, out = Ctx(d, upto_batch), []
    for n, b in ctx.blobs.items():
        if b is None or store.sha(b) != ctx.meta["tables"].get(n):
            out.append(E("ext/external-write", n, "table missing or changed outside chkgen.py; "
                                                  "inspect it, then run `chkgen.py rehash`"))
        if b is not None and ctx.headers[n] != schema.TABLES[n].cols:
            out.append(E("schema/header", n, f"header must be exactly {','.join(schema.TABLES[n].cols)}"))
    for name, t in schema.TABLES.items():
        seen = set()
        for r in ctx.t[name]:
            k = schema.key_of(t, r)
            where = f"{name} {'/'.join(k)}"
            if k in seen:
                out.append(E("schema/dup-key", where, "duplicate primary key"))
            seen.add(k)
            for msg in schema.validate_row(t, r):
                out.append(E("schema/invalid", where, msg))
    for st, fn in CHECKS:
        if st <= stage:
            out.extend(fn(ctx))
    return out


# ---- stage 1 ---------------------------------------------------------------

@check(1)
def s1_rows(ctx):
    out = []
    for r in ctx.t["checkers"]:
        cid, cat = r["Chk_ID"], r["Category"]
        w = f"checkers {cid}"
        for piece in docs.quote_found(ctx.meta, r["Spec_Quote"]):
            out.append(E("s1/quote-not-found", w, f"quote not found in any registered doc: {piece!r}"))
        if cat in schema.CATEGORIES:
            pass
        elif schema.NEW_RE.match(cat):
            out.append(W("s1/new-category", w, f"new category {cat}; confirm it is really not one of the 20"))
        else:
            out.append(E("s1/bad-category", w, f"Category={cat!r} is neither a known category nor NEW:<name>"))
        if not SPEC_REF_RE.match(r["Spec_Ref"]):
            out.append(E("s1/spec-ref", w, f"Spec_Ref={r['Spec_Ref']!r} must look like '§12.1' optionally followed by text"))
        thr = r["Threshold"]
        if ("?" in r["Switches"] or "?" in thr or r["Status"] == "pending") and cid not in ctx.pending:
            out.append(E("s1/pending-missing", w, "has an open question (? or Status=pending) but is not listed in pending.md"))
        if thr and not THRESHOLD_RE.match(thr):
            out.append(E("s1/threshold-form", w, f"Threshold={thr!r} must be '<n>@§<sec>', 'csr:<NAME>@§<sec>' or '?'"))
        if not thr and cat in THRESHOLD_CATS:
            out.append(W("s1/threshold-empty", w, f"{cat} row has no Threshold"))
        for col in ("Property", "Preconditions"):
            m = RTL_NAME_RE.search(r[col])
            if m:
                out.append(E("s1/rtl-name", w, f"{col} contains an RTL-looking name {m.group(0)!r}; use spec wording"))
        if not r["Status"]:
            out.append(E("s1/status-empty", w, "Status is empty"))
    return out


def _spec_sections(ctx):
    for d in ctx.meta["docs"]:
        if d["role"] == "spec":
            yield from docs.load_sections(d["path"])


def _batch_scope(ctx):
    """upto_batch=B -> (spec sections of batches 1..B as (doc, sid), sids of batches after B); else (None, set())."""
    if ctx.upto_batch is None:
        return None, set()
    bs = docs.batch_sections(ctx.meta)
    early = {(s.doc, s.sid) for b in bs[:ctx.upto_batch] for s in b}
    later = {s.sid for b in bs[ctx.upto_batch:] for s in b}
    return early, later


@check(1)
def s1_coverage(ctx):
    out = []
    early, later = _batch_scope(ctx)
    rows, secs = ctx.t["checkers"], ctx.t["sections"]
    text = "\n".join(r["Spec_Ref"] + "\n" + r["Spec_Quote"] for r in rows)
    notes = "\n".join(s["Note"] for s in secs if s["Disposition"] == "interface")
    for rid, sids in sorted(docs.rule_ids(ctx.meta).items()):
        pat = re.compile(r"(?<!\w)" + re.escape(rid) + r"(?!\w)")
        if later & set(sids):  # a later batch may still cover it
            continue
        if not pat.search(text) and not pat.search(notes):
            out.append(E("s1/rule-id-uncovered", f"rule {rid}",
                         f"{rid} ({', '.join(sids)}) appears in no Spec_Ref/Spec_Quote nor in an interface section Note"))
    refs = {r["Spec_Ref"].split(None, 1)[0] for r in rows if r["Spec_Ref"].strip()}
    have = {s["Section"] for s in secs}
    for s in _spec_sections(ctx):
        if early is not None and (s.doc, s.sid) not in early:
            continue
        if s.leaf and not s.sid.startswith("§H:") and s.sid not in refs and s.sid not in have:
            out.append(E("s1/section-uncovered", f"{os.path.basename(s.doc)} {s.sid}",
                         f"leaf section {s.sid} {s.title} has no checker row and no sections row"))
    for s in secs:
        if s["Disposition"] in ("none", "interface") and not s["Note"].strip():
            out.append(E("s1/section-note", f"sections {s['Doc']}/{s['Section']}",
                         f"Disposition={s['Disposition']} needs a Note"))
    return out


# ---- stage 2 ---------------------------------------------------------------

EVIDENCE_RE = re.compile(r"^(.+):(\d+)$")
KEY_SPLIT_RE = re.compile(r"[,;\s]+")


def _artifact_list(cell):
    return [k for k in KEY_SPLIT_RE.split(cell.strip()) if k]


def _evidence_problem(rtl, ev):
    m = EVIDENCE_RE.match(ev.strip())
    if not m:
        return "must look like <file>:<line>"
    f, ln = m.group(1), int(m.group(2))
    p = os.path.join(rtl, f)
    if not os.path.isfile(p):
        return f"{f} does not exist under the rtl dir"
    with open(p, encoding="utf-8", errors="replace") as fh:
        n = sum(1 for _ in fh)
    if ln < 1 or ln > n:
        return f"line {ln} is outside {f} (1..{n})"
    return None


@check(2)
def s2_rows(ctx):
    out = []
    smap = {r["Concept"]: r for r in ctx.t["signal_map"]}
    for r in ctx.t["checkers"]:
        if r["Status"] == "pending":
            continue
        cid = r["Chk_ID"]
        w = f"checkers {cid}"
        keys = util.map_keys(r["Map_Keys"])
        if not keys or not r["Observability"].strip():
            out.append(E("s2/unmapped", w, "Map_Keys or Observability is empty"))
        for k in keys:
            c = smap.get(k)
            if c is None:
                out.append(E("s2/unknown-key", w, f"Map_Keys concept {k!r} is not in signal_map"))
            elif c["Confidence"] == "ambiguous":
                out.append(E("s2/ambiguous-used", w, f"concept {k} has Confidence=ambiguous"))
            elif c["Confidence"] == "inferred" and r["Observability"] == "internal":
                out.append(W("s2/inferred-internal", w, f"internal observation relies on inferred concept {k}"))
    return out


@check(2)
def s2_signal_map(ctx):
    out = []
    rtl = ctx.meta.get("rtl", "")
    for r in ctx.t["signal_map"]:
        w = f"signal_map {r['Concept']}"
        if not schema.SIGNAL_RE.match(r["Signal"]):
            out.append(E("s2/signal-form", w, f"Signal={r['Signal']!r} must be a signal name or bit slice"))
        bad = _evidence_problem(rtl, r["Evidence"])
        if bad:
            out.append(E("s2/bad-evidence", w, f"Evidence={r['Evidence']!r}: {bad}"))
    return out


def _slang_db():
    """slang_db from dv-debug's fsdb-tool (this package), or next to chkgen in a flat install."""
    import importlib
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(here))))
    for d in (os.path.join(repo, "dv-tools", "fsdb-tool"), here):
        if os.path.isfile(os.path.join(d, "slang_db.py")):
            if d not in sys.path:
                sys.path.insert(0, d)
            return importlib.import_module("slang_db")
    return None


def _design(ctx):
    """(index, dut_path) of the design slang builds from env.toml's build.compile in the env
    directory (unscoped: package typedefs are needed for widths); (None, why) when it cannot be
    had. Built once per lint."""
    if hasattr(ctx, "_design"):
        return ctx._design
    from . import envcfg
    ctx._design = None, "no design"
    try:
        cfg = envcfg.load(ctx.dir)
    except store.StoreError as e:
        ctx._design = None, f"env.toml unreadable ({e})"
        return ctx._design
    comp = cfg.get("build", {}).get("compile")
    dut = cfg.get("env", {}).get("dut_path")
    if not isinstance(comp, str) or not isinstance(dut, str) or not dut:
        ctx._design = None, "env.toml has no build.compile or env.dut_path yet"
        return ctx._design
    S = _slang_db()
    if S is None:
        ctx._design = None, "slang_db.py not found (dv-tools/fsdb-tool)"
        return ctx._design
    exe = find_slang()
    if not (os.path.isfile(exe) and os.access(exe, os.X_OK)):
        ctx._design = None, f"slang not found ({exe}); set CHKGEN_SLANG"
        return ctx._design
    old = os.environ.get("FSDBQ_SLANG")
    os.environ["FSDBQ_SLANG"] = exe
    try:
        ix = S.load_sources([comp], _env_root(ctx))
    except S.SlangUnavailable as e:
        ctx._design = None, f"slang could not index build.compile: {e}"
        return ctx._design
    finally:
        if old is None:
            os.environ.pop("FSDBQ_SLANG", None)
        else:
            os.environ["FSDBQ_SLANG"] = old
    if dut not in ix.instances():
        first = f" (first slang error: {ix.errors[0]})" if ix.errors else ""
        ctx._design = None, f"env.dut_path {dut} is not an instance in the design built from build.compile{first}"
        return ctx._design
    # slang's design may not be the simulator's: an error in an RTL file (a missing include or
    # macro, often a path that exists only on the remote host), or an option it cannot apply
    rtl = os.path.realpath(ctx.meta.get("rtl", "") or "/nonexistent")
    for e in ix.errors:
        f = e.split(":", 1)[0]
        if not f or os.path.realpath(os.path.join(_env_root(ctx), f)).startswith(rtl + os.sep):
            ctx._design = None, f"slang reported an error in the RTL: {e}"
            return ctx._design
    dropped = S.design_options([comp], _env_root(ctx))
    if dropped:
        ctx._design = None, f"slang cannot apply {', '.join(dropped)} from build.compile"
        return ctx._design
    ctx._design = ix, dut
    return ctx._design


_SLICE_RE = re.compile(r"^(\w+)(?:\[(\d+)(?::(\d+))?\])?$")


def _want_width(d, sl):
    """The Width a Signal with slice sl ((hi, lo), (i, None) or None) must have, from the
    declaration slang resolved (typedefs included), or None when it does not tell (an unsized
    type, a range of an unpacked array, an index into a multi-dimensional unpacked array)."""
    if d["width"] is None:
        return None
    if sl is None:
        return f"{d['width']}{d['unpacked']}"
    if d["unpacked"]:
        return str(d["width"]) if sl[1] is None and d["unpacked"].count("x") == 1 and "?" not in d["unpacked"] else None
    if d.get("elem") is None:
        return None
    n = 1 if sl[1] is None else abs(int(sl[0]) - int(sl[1])) + 1
    return str(n * d["elem"])


@check(2)
def s2_design(ctx):
    rows = [r for r in ctx.t["signal_map"] if schema.SIGNAL_RE.match(r["Signal"])]
    if not rows:
        return []
    ix, dut = _design(ctx)
    if ix is None:
        return [W("s2/slang-skipped", "signal_map", f"Signal, Width and Evidence not checked against the design: {dut}")]
    rtl = ctx.meta.get("rtl", "")
    out = []
    for r in rows:
        w = f"signal_map {r['Concept']}"
        m = _SLICE_RE.match(r["Signal"])
        name = m.group(1)
        sl = (m.group(2), m.group(3)) if m.group(2) is not None else None
        full = ".".join(x for x in (dut, r["Scope"].strip(), name) if x)
        under = [u for u in ix.unknown_modules() if full.startswith(u[0] + ".")]
        if under:
            out.append(W("s2/slang-skipped", w, f"{full} is inside {under[0][0]}, an instance of {under[0][1]}, "
                                                 "a module not in build.compile's sources: not checked"))
            continue
        if full not in ix.names:
            same = sorted(n[len(dut) + 1:] for n in ix.names
                          if n.startswith(dut + ".") and n.rsplit(".", 1)[-1] == name)
            hint = ("; a " + name + " is at " + ", ".join(
                f"Scope={x.rsplit('.', 1)[0] if '.' in x else ''!r}" for x in same[:5])) if same else ""
            out.append(E("s2/no-signal", w, f"{full} is not in the design (slang, from build.compile){hint}"))
            continue
        d = ix.decl(full)
        want = _want_width(d, sl) if d else None
        if want is not None and r["Width"].strip() and r["Width"].strip() != want:
            out.append(E("s2/width", w, f"Width={r['Width']} but {full}{'[' + ':'.join(x for x in sl if x) + ']' if sl else ''} "
                                        f"is {want} bits ({d['type'].split(' ', 1)[-1] if d['type'][:1].isdigit() else d['type']}, "
                                        f"{os.path.basename(d['loc'])})"))
        f, _, ln = r["Evidence"].strip().rpartition(":")
        if rtl and f and ln.isdigit():
            ev = f"{os.path.realpath(os.path.join(rtl, f))}:{ln}"
            related = {x[1] for x in ix.drivers(full) + ix.loads(full)}
            if d:
                related.add(d["loc"])
            if ev not in related:
                out.append(W("s2/evidence-unrelated", w,
                             f"Evidence={r['Evidence']} neither declares, drives, reads nor connects {full}"))
    return out


@check(2)
def s2_env(ctx):
    from . import envcfg
    need_uvm = any(r["Form"] == "uvm_comp" for r in ctx.t["checkers"])
    try:
        cfg = envcfg.load(ctx.dir)
    except store.StoreError as e:
        return [E("s2/env-invalid", "env.toml", str(e))]
    out = [E("s2/env-invalid", "env.toml", m) for m in envcfg.validate(cfg, need_uvm)]
    if ctx.meta.get("env_probe") != "ok":
        out.append(E("s2/env-unprobed", "env.toml", "environment not probed; run `compile --baseline`"))
    return out


# ---- stage 3 ---------------------------------------------------------------

SLANG_DEFAULT = "/home/main/Projects/slang/build/bin/slang"


def find_slang():
    """CHKGEN_SLANG, else slang on PATH, else ~/.local/bin/slang, else
    SLANG_DEFAULT (returned even when missing: s3/slang-missing names it)."""
    env = os.environ.get("CHKGEN_SLANG")
    if env:
        return env
    for d in os.environ.get("PATH", "").split(os.pathsep):
        p = os.path.join(d, "slang")
        if d and os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    p = os.path.expanduser("~/.local/bin/slang")
    if os.path.isfile(p) and os.access(p, os.X_OK):
        return p
    return SLANG_DEFAULT
UVM_SRC_DEFAULT = "/home/main/Projects/uvm_learn/src"
LINE_COMMENT_RE = re.compile(r"//[^\n]*")
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
RAW_REPORT_RE = re.compile(r"\[CHK(_STAT)?:")
FORBIDDEN_SVA_RE = re.compile(r"s_eventually|##\s*\[[^\]]*:\s*\$\s*\]|##\s*\[\s*[+*]\s*\]")
INFRA_FILES = ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv")  # scaffold's own files; chk_uvm_pkg.sv is scanned


def _env_root(ctx):
    return ctx.meta.get("env", "")


def _gen_dir(ctx):
    from . import scaffold
    return scaffold.gen_dir(_env_root(ctx))


def _artifact_paths(ctx, row):
    """Artifact paths of a row, absolute; relative ones resolve against the env root."""
    return [p if os.path.isabs(p) else os.path.join(_env_root(ctx), p) for p in _artifact_list(row["Artifact"])]


def _read(p, strip=False):
    with open(p, encoding="utf-8", errors="replace") as f:
        t = f.read()
    return LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", t)) if strip else t


@check(3)
def s3_rows(ctx):
    out = []
    for r in ctx.t["checkers"]:
        cid, pending = r["Chk_ID"], r["Status"] == "pending"
        w = f"checkers {cid}"
        paths = _artifact_paths(ctx, r)
        missing = [p for p in paths if not os.path.isfile(p)]
        if not paths or missing:
            if not pending:
                out.append(E("s3/no-artifact", w, "Artifact is empty" if not paths
                             else f"Artifact file not found: {', '.join(missing)}"))
            continue
        text = "\n".join(_read(p, strip=True) for p in paths)
        a_re = re.compile(rf"(?<![\w$])a_{re.escape(cid)}(?!\w)")
        if pending:
            if a_re.search(text):
                out.append(E("s3/pending-active", w, f"pending row has an active assertion a_{cid}; "
                                                     f"leave only a TODO(pending:{cid}) comment"))
            continue
        c_re = re.compile(rf"(?<![\w$])c_{re.escape(cid)}(?!\w)")
        reg_re = re.compile(rf'chk_register\s*\(\s*"{re.escape(cid)}"\s*\)')
        absent = [n for n, rx in ((f"a_{cid}", a_re), (f"c_{cid}", c_re), (f'chk_register("{cid}")', reg_re))
                  if not rx.search(text)]
        if absent:
            out.append(E("s3/label-missing", w, f"missing in artifact: {', '.join(absent)}"))
        if FORBIDDEN_SVA_RE.search(text):
            out.append(E("s3/forbidden-sva", w, "s_eventually and ##[m:$] are not allowed"))
    return out


@check(3)
def s3_raw_report(ctx):
    out = []
    gen = _gen_dir(ctx)
    if not os.path.isdir(gen):
        return out
    for n in sorted(os.listdir(gen)):
        if n.startswith("chk_") and n.endswith(".sv") and n not in INFRA_FILES:
            if RAW_REPORT_RE.search(_read(os.path.join(gen, n), strip=True)):
                out.append(E("s3/raw-report", n, "contains a literal [CHK: / [CHK_STAT: line; "
                                                 "report only through chk_pkg::chk_fail"))
    return out


@check(3)
def s3_out_of_scope(ctx):
    scope = ctx.meta.get("fix_scope")
    if not scope:
        return []
    ids = {scope} if isinstance(scope, str) else set(scope)
    gen = _gen_dir(ctx)
    allowed = set()
    for r in ctx.t["checkers"]:
        if r["Chk_ID"] in ids:
            allowed |= {os.path.relpath(p, gen) for p in _artifact_paths(ctx, r)}
    out = []
    for name, want in sorted((ctx.meta.get("gen_hashes") or {}).items()):
        if name in allowed or name in INFRA_FILES or name == "checkers.f":
            continue
        if store.file_sha(os.path.join(gen, name)) != want:
            out.append(E("s3/out-of-scope-edit", name, f"changed (or removed) outside the fix scope "
                                                        f"{', '.join(sorted(ids))}"))
    return out


def _precheck_files(ctx, root):
    """env.toml build.precheck (env-root-relative); absent -> the .sv/.svh/.v tokens of build.compile before {CHK_F}."""
    from . import envcfg
    try:
        build = envcfg.load(ctx.dir).get("build", {})
    except store.StoreError:
        return []
    pre = build.get("precheck")
    if isinstance(pre, list):
        return [x for x in pre if isinstance(x, str) and x]
    comp = build.get("compile")
    if not isinstance(comp, str) or "{CHK_F}" not in comp:
        return []
    out = []
    for tok in comp.split("{CHK_F}")[0].split():
        if tok.startswith(("-", "+")) or not tok.endswith((".sv", ".svh", ".v")):
            continue
        if os.path.isfile(os.path.join(root, tok)):
            out.append(tok)
    return out


@check(3)
def s3_slang(ctx):
    """Precheck with local slang: checkers.f entries (`+`-prefixed lines ignored) + every .sv under the rtl dir,
    cwd = env root. report=uvm adds -I $CHKGEN_UVM_SRC $CHKGEN_UVM_SRC/uvm_pkg.sv. chk_uvm_pkg.sv (it imports the
    env package) and chk_report.sv (which imports it) are skipped with a WARN; the VCS compile is the real gate."""
    import glob
    import subprocess
    from . import envcfg, scaffold
    root = _env_root(ctx)
    flist = os.path.join(scaffold.gen_dir(root), "checkers.f")
    if not os.path.isfile(flist):
        return [E("s3/no-filelist", "checkers.f", "checkers.f not found; run `chkgen.py scaffold`")]
    exe = find_slang()
    if not (os.path.isfile(exe) and os.access(exe, os.X_OK)):
        return [W("s3/slang-missing", exe, "slang not found; set CHKGEN_SLANG; precheck skipped")]
    with open(flist, encoding="utf-8") as f:
        files = [ln.strip() for ln in f if ln.strip() and not ln.strip().startswith("+")]
    out = []
    if any(os.path.basename(x) == "chk_uvm_pkg.sv" for x in files):
        files = [x for x in files if os.path.basename(x) not in ("chk_uvm_pkg.sv", "chk_report.sv")]
        out.append(W("s3/slang-skip-uvm-pkg", "chk_uvm_pkg.sv",
                     "chk_uvm_pkg.sv and chk_report.sv are not precompiled by slang; the VCS compile is the gate"))
    uvm = []
    try:
        if envcfg.load(ctx.dir).get("env", {}).get("report") == "uvm":
            src = os.environ.get("CHKGEN_UVM_SRC", UVM_SRC_DEFAULT)
            uvm = ["-I", src, os.path.join(src, "uvm_pkg.sv")]
    except store.StoreError:
        pass
    rtl = sorted(glob.glob(os.path.join(ctx.meta.get("rtl", ""), "**", "*.sv"), recursive=True))
    pre = _precheck_files(ctx, root)
    seen, allf = set(), []
    for x in pre + rtl + files:
        k = os.path.realpath(os.path.join(root, x))
        if k not in seen:
            seen.add(k)
            allf.append(x)
    try:
        p = subprocess.run([exe, *uvm, *allf], cwd=root, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        return out + [E("s3/slang", "slang", "slang precheck timed out")]
    if p.returncode != 0:
        tail = "\n".join((p.stdout + p.stderr).strip().splitlines()[-15:])
        out.append(E("s3/slang", "slang", f"precheck failed (exit {p.returncode}):\n{tail}"))
    return out


# ---- stage 4 ---------------------------------------------------------------

OPEN_FIX = {"fix_map", "fix_code", "reextract", "mapping_review"}
COMPILED_ONCE = {"compiled", "smoke_ok", "not_activated", "failing", "mapping_review", "fix_map", "fix_code",
                 "dut_bug", "env_issue", "stuck"}
SEM_REASONS = {"RULE_MISREAD", "UNDECIDABLE"}


def _rows_in(ctx, *statuses):
    return [r for r in ctx.t["checkers"] if r["Status"] in statuses]


def _latest_json(ctx, name, default):
    import json
    rounds = ctx.meta.get("rounds") or []
    if not rounds:
        return default
    p = os.path.join(ctx.dir, "runs", f"round{rounds[-1]['n']}", name + ".json")
    if not os.path.isfile(p):
        return None
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except ValueError:
        return None


def stale_tables(meta):
    """Tables written by a stage (add/set/delete/rehash) since the latest smoke round started."""
    rounds = meta.get("rounds") or []
    if not rounds:
        return []
    n = rounds[-1]["n"]
    return sorted(t for t, r in (meta.get("table_round") or {}).items() if r >= n)


@check(4)
def s4_status(ctx):
    out = []
    for r in _rows_in(ctx, "failing"):
        out.append(E("s4/untriaged", f"checkers {r['Chk_ID']}", "failing row has not been triaged"))
    for r in _rows_in(ctx, *OPEN_FIX):
        out.append(E("s4/open-fix", f"checkers {r['Chk_ID']}", f"Status={r['Status']} is an open fix"))
    for r in _rows_in(ctx, "generated"):
        out.append(E("s4/not-compiled", f"checkers {r['Chk_ID']}", "generated row has not been compiled"))
    for r in _rows_in(ctx, "not_activated"):
        out.append(W("s4/not-activated", f"checkers {r['Chk_ID']}", "precondition never activated in the smoke seeds"))
    for r in _rows_in(ctx, "stuck"):
        out.append(W("s4/stuck", f"checkers {r['Chk_ID']}", "fix budget exhausted; needs a human"))
    pend = _rows_in(ctx, "pending")
    if pend:
        out.append(W("s4/pending", "checkers", f"{len(pend)} pending row(s): {', '.join(r['Chk_ID'] for r in pend)}"))
    live = {r["Category"] for r in ctx.t["checkers"] if r["Status"] != "pending"}
    for c in sorted(schema.FOCUS):
        if c not in live:
            out.append(W("s4/focus-missing", f"category {c}", f"focus category {c} has no non-pending row"))
    return out


@check(4)
def s4_stale_round(ctx):
    stale = stale_tables(ctx.meta)
    if not stale:
        return []
    n = ctx.meta["rounds"][-1]["n"]
    return [E("s4/stale-round", ", ".join(stale),
              f"written by stage 1-3 after smoke round {n}; run compile/smoke again")]


@check(4)
def s4_sem(ctx):
    """Between consecutive snapshots a changed Sem_Hash needs a reason: (a) a RULE_MISREAD/UNDECIDABLE verdict
    in that round, (b) the row was pending at the snapshot, (c) the row is absent from the snapshot."""
    rounds = ctx.meta.get("rounds") or []
    cur = {r["Chk_ID"]: r["Sem_Hash"] for r in ctx.t["checkers"]}
    verdicts = ctx.meta.get("verdicts") or {}
    out = []
    for i, rd in enumerate(rounds):
        nxt = rounds[i + 1].get("sem_baseline", {}) if i + 1 < len(rounds) else cur
        for cid, h in sorted(rd.get("sem_baseline", {}).items()):
            if cid not in nxt or nxt[cid] == h:
                continue
            if any(v.get("round") == rd["n"] and v.get("verdict") in SEM_REASONS for v in verdicts.get(cid, [])):
                continue
            if (rd.get("status_baseline") or {}).get(cid) == "pending":
                continue
            out.append(E("s4/sem-unjustified", f"checkers {cid}",
                         f"Sem_Hash changed after round {rd['n']} without a RULE_MISREAD/UNDECIDABLE verdict in that round"))
    return out


@check(4)
def s4_stats(ctx):
    out = []
    act = _latest_json(ctx, "activation", {})
    for r in _rows_in(ctx, *COMPILED_ONCE):
        if act is None or r["Chk_ID"] not in act:
            out.append(E("s4/no-stat", f"checkers {r['Chk_ID']}", "not in the latest round's activation.json"))
    unk = _latest_json(ctx, "unknown", [])
    if unk:
        out.append(E("s4/unknown-id", "unknown.json", f"ids in the log but not in the table: {', '.join(unk)}"))
    return out
