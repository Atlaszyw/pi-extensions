"""Command implementations; chkgen.py only parses arguments."""
import csv
import json
import os
import re
import sys

from . import docs, schema, store, util
from .store import StoreError

DEFAULT_PRIO = {"spec": 0, "ruling": 10, "notes": -10}
ROLES = tuple(DEFAULT_PRIO)


def run(a, tool):
    fn = globals().get("cmd_" + a.cmd.replace("-", "_"))
    if fn is None:
        raise StoreError(f"command {a.cmd!r} is not available")
    return fn(a, tool)


def _parse_doc(spec):
    parts = spec.split(":")
    prio = None
    if len(parts) >= 3 and re.fullmatch(r"-?\d+", parts[-1]):
        prio = int(parts.pop())
    if len(parts) < 2 or parts[-1] not in ROLES:
        raise StoreError(f"--doc expects PATH:ROLE[:PRIO] with ROLE in {'/'.join(ROLES)}, got {spec!r}")
    role = parts.pop()
    path = ":".join(parts)
    if not os.path.isfile(path):
        raise StoreError(f"--doc file not found: {path}")
    return {"path": os.path.abspath(path), "role": role, "prio": DEFAULT_PRIO[role] if prio is None else prio}


def _inside(path, parent):
    p, q = os.path.realpath(path), os.path.realpath(parent)
    return p == q or p.startswith(q.rstrip(os.sep) + os.sep)


def cmd_init(a, tool):
    docs = [_parse_doc(s) for s in a.doc]
    for flag, d in (("--rtl", a.rtl), ("--env", a.env)):
        if not os.path.isdir(d):
            raise StoreError(f"{flag} directory not found: {d}")
    rx = a.rule_id_regex or ""  # empty disables rule-id scanning
    try:
        re.compile(rx)
    except re.error as e:
        raise StoreError(f"--rule-id-regex is not a valid regex: {e}")
    if os.path.exists(store.meta_path(a.out)) and not a.force:
        raise StoreError(f"{a.out} is already initialised; --force reinitialises it and empties every table")
    for flag, d in (("--env", a.env), ("--rtl", a.rtl)):
        if _inside(a.out, d):
            print(f"WARN: --out {a.out} is inside {flag} {d}; dispatch documents would leak the env/rtl path "
                  "to stages that must not see it; put the chk directory outside", file=sys.stderr)
    os.makedirs(a.out, exist_ok=True)
    glob = [g.strip() for g in (a.glob or "").split(",") if g.strip()]
    meta = {"docs": docs, "rtl": os.path.abspath(a.rtl), "env": os.path.abspath(a.env), "rule_id_regex": rx,
            "global": glob, "tables": {}, "rounds": [], "gen_hashes": {}, "verdicts": {}, "env_probe": None}
    with store.locked(a.out):
        for name in schema.TABLES:
            store.write_table(a.out, name, [], meta)
    print(f"init: {len(docs)} doc(s) -> {a.out}")
    return 0


# ---- write path -----------------------------------------------------------

def _table(name):
    if name not in schema.TABLES:
        raise StoreError(f"unknown table {name!r}; tables: {', '.join(schema.TABLES)}")
    return schema.TABLES[name]


def _pairs(items, flag):
    out = {}
    for p in items:
        k, eq, v = p.partition("=")
        if not eq or not k:
            raise StoreError(f"{flag} expects Col=Value, got {p!r}")
        out[k] = v.strip()
    return out


def _unknown_cols(t, cols):
    bad = sorted(set(cols) - set(t.cols))
    if bad:
        raise StoreError(f"{t.name} has no column(s) {bad}; columns: {', '.join(t.cols)}")


def _authorise(t, stage, cols, row_before, op):
    """Three checks in order: column ownership, writable Status values, status the row is in now."""
    allowed = t.owners.get(stage)
    if allowed is None:
        raise StoreError(f"stage {stage} may not {op} {t.name} "
                         f"(owner stage(s): {', '.join(map(str, sorted(t.owners)))})")
    if allowed != schema.ALL:
        if op in ("add", "delete") and not set(t.key) <= allowed:
            raise StoreError(f"stage {stage} may not {op} rows of {t.name}")
        bad = sorted(set(cols) - allowed - set(t.key))
        if bad:
            raise StoreError(f"stage {stage} may not write {t.name} column(s) {bad}"
                             + (" (tool-only)" if set(bad) <= {"Fix_Count", "Sem_Hash"} else ""))
    if t.name != "checkers":
        return
    if op == "delete" and (int(row_before.get("Fix_Count") or 0) > 0 or row_before.get("Status") == "reextract"):
        raise StoreError(f"{row_before.get('Chk_ID')}: refusing to delete a row with Fix_Count>0 or Status=reextract "
                         "(it would reset the fix counter); use set in re-extract mode")
    if stage == 3 and cols.get("Status") == "fix_map" and op == "set":
        raise StoreError("stage 3 sets Status=fix_map only through `remap --chk=ID --concept=NAME --reason=TEXT` "
                         "(once per row); a second gap must go to pending")
    if "Status" in cols and cols["Status"] not in schema.STAGE_STATUS[stage]:
        raise StoreError(f"stage {stage} may only set Status to {sorted(schema.STAGE_STATUS[stage])}, "
                         f"not {cols['Status']!r}")
    before = row_before.get("Status", "")
    if before not in schema.STAGE_FROM[stage]:
        raise StoreError(f"stage {stage} may not {op} a row in Status={before!r} "
                         f"(allowed: {sorted(schema.STAGE_FROM[stage])})")


def _finish(t, row):
    if t.name == "checkers":
        row["Fix_Count"] = row.get("Fix_Count") or "0"
    errs = schema.validate_row(t, row)
    if errs:
        raise StoreError(f"{t.name} {'/'.join(schema.key_of(t, row))}: " + "; ".join(errs))
    if t.name == "checkers":
        row["Sem_Hash"] = util.sem_hash(row)


def _key(t, items):
    k = _pairs(items, "--key")
    if set(k) != set(t.key):
        raise StoreError(f"--key must name exactly {', '.join(t.key)} for {t.name}")
    return tuple(k[c] for c in t.key)


def _find(t, rows, key):
    for i, r in enumerate(rows):
        if schema.key_of(t, r) == key:
            return i
    raise StoreError(f"{t.name}: no row with key {'/'.join(key)}")


def cmd_add(a, tool):
    t = _table(a.table)
    vals = _pairs(a.set, "--set")
    _unknown_cols(t, vals)
    row = {c: "" for c in t.cols}
    row.update(vals)
    _authorise(t, a.as_stage, vals, {}, "add")
    _finish(t, row)
    key = schema.key_of(t, row)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, t.name, meta)
        rows = store.read_table(a.dir, t.name)
        if any(schema.key_of(t, r) == key for r in rows):
            raise StoreError(f"{t.name}: key {'/'.join(key)} already exists; use set")
        rows.append(row)
        store.write_table(a.dir, t.name, rows, meta, stage_write=True)
    print(f"added {t.name} {'/'.join(key)}")
    return 0


def cmd_set(a, tool):
    t = _table(a.table)
    key = _key(t, a.key)
    vals = _pairs(a.set, "--set")
    _unknown_cols(t, vals)
    if set(vals) & set(t.key):
        raise StoreError("key columns cannot be changed with set; delete and re-add the row")
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, t.name, meta)
        rows = store.read_table(a.dir, t.name)
        i = _find(t, rows, key)
        new = dict(rows[i])
        new.update(vals)
        _authorise(t, a.as_stage, vals, rows[i], "set")
        _finish(t, new)
        old_row = rows[i]
        rows[i] = new
        moved = []
        if t.name == "signal_map" and a.as_stage == 2 and new != old_row:
            moved = _regen_users(a.dir, meta, old_row["Concept"])
        if t.name == "checkers" and a.as_stage == 2 and vals.get("Status") in ("mapped", "pending"):
            store.close_remap(meta, key[0])
        store.write_table(a.dir, t.name, rows, meta, stage_write=True)
    print(f"updated {t.name} {'/'.join(key)}")
    if moved:
        print(f"moved to mapped (regenerate): {' '.join(moved)}")
    return 0


REGEN_FROM = ("generated", "compiled", "smoke_ok", "not_activated")


def _regen_users(d, meta, concept):
    """Stage 2 changed the mapping of `concept`: checkers rows that use it and already have code go back to
    `mapped` (tool-internal write: no table_round, Fix_Count untouched) and are logged in triage_log.md."""
    store.assert_untampered(d, "checkers", meta)
    rows = store.read_table(d, "checkers")
    moved = []
    for r in rows:
        if concept in util.map_keys(r.get("Map_Keys", "")) and r["Status"] in REGEN_FROM:
            r["Status"] = "mapped"
            moved.append(r["Chk_ID"])
    if moved:
        store.write_table(d, "checkers", rows, meta)
        with open(os.path.join(d, "triage_log.md"), "a", encoding="utf-8") as f:
            f.write("".join(f"{i}: mapping of '{concept}' changed \u2192 regenerate\n" for i in moved))
    return moved


def cmd_delete(a, tool):
    t = _table(a.table)
    key = _key(t, a.key)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, t.name, meta)
        rows = store.read_table(a.dir, t.name)
        i = _find(t, rows, key)
        _authorise(t, a.as_stage, {}, rows[i], "delete")
        del rows[i]
        store.write_table(a.dir, t.name, rows, meta, stage_write=True)
    print(f"deleted {t.name} {'/'.join(key)}")
    return 0


def cmd_query(a, tool):
    t = _table(a.table)
    store.load_meta(a.dir)
    rows = store.read_table(a.dir, t.name)
    for cond in a.where:
        tilde, eq = cond.find("~"), cond.find("=")
        if tilde != -1 and (eq == -1 or tilde < eq):
            col, _, val = cond.partition("~")
            _unknown_cols(t, [col])
            rows = [r for r in rows if val in r.get(col, "")]
        elif eq != -1:
            col, _, val = cond.partition("=")
            _unknown_cols(t, [col])
            rows = [r for r in rows if r.get(col, "") == val]
        else:
            raise StoreError(f"--where expects Col=Value or Col~Text, got {cond!r}")
    cols = a.fields.split(",") if a.fields else t.cols
    _unknown_cols(t, cols)
    rows = [{c: r.get(c, "") for c in cols} for r in rows]
    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        w = csv.DictWriter(sys.stdout, fieldnames=cols, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    return 0


def cmd_rehash(a, tool):
    t = _table(a.table)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        data = store.read_bytes(a.dir, t.name)
        if data is None:
            raise StoreError(f"{t.name}.csv is missing; nothing to accept")
        header, rows = store.parse(t.name, data)
        problems = [] if header == t.cols else [f"header must be exactly {','.join(t.cols)} (got {','.join(header)})"]
        seen = set()
        for r in rows:
            k = schema.key_of(t, r)
            if k in seen:
                problems.append(f"duplicate key {'/'.join(k)}")
            seen.add(k)
            problems += [f"{'/'.join(k)}: {m}" for m in schema.validate_row(t, r)]
        if problems:
            raise StoreError(f"refusing to accept {t.name}.csv: " + "; ".join(problems[:10]))
        if t.name == "checkers":
            for r in rows:
                r["Sem_Hash"] = util.sem_hash(r)
        store.write_table(a.dir, t.name, rows, meta, stage_write=True)  # rewritten canonically: no BOM, LF endings
        meta.setdefault("external_accepts", []).append({"table": t.name, "reason": a.reason})
        store.save_meta(a.dir, meta)
    print(f"rehashed {t.name}: {a.reason}")
    return 0


def cmd_lint(a, tool):
    from . import lint
    if a.upto_batch is not None:
        n = len(docs.batches(store.load_meta(a.dir)))
        if not 1 <= a.upto_batch <= n:
            raise StoreError(f"--upto-batch={a.upto_batch} is out of range; stage 1 has {n} batch(es)")
    fs = lint.run(a.dir, a.stage, upto_batch=a.upto_batch)
    ne = sum(f.level == "ERROR" for f in fs)
    nw = len(fs) - ne
    if a.json:
        print(json.dumps({"errors": ne, "warnings": nw, "findings": [f._asdict() for f in fs]},
                         ensure_ascii=False, indent=1))
    else:
        for f in fs:
            print(f"{f.level:5} [{f.code}] {f.where}: {f.msg}")
        print(f"lint stage {a.stage}: {ne} error(s), {nw} warning(s)")
    return 1 if ne else 0


def _sec_dict(s):
    return {"doc": docs.doc_name(s.doc), "sid": s.sid, "title": s.title, "level": s.level,
            "line": s.line, "leaf": s.leaf, "chars": len(s.text)}


def _sec_block(s):
    return f"=== {docs.doc_name(s.doc)} {s.sid} {s.title} ===\n{s.text}\n"


def cmd_sections(a, tool):
    meta = store.load_meta(a.dir)
    if a.show:
        hits = [s for _, s in docs.find_targets(meta, a.show)]
        if not hits:
            raise StoreError(f"no section {a.show.strip()} in the registered docs "
                             "(list them with `sections --dir=...`; <doc>:<sid> names one doc's section)")
        if not a.json:
            print(docs.show_text(meta, a.show))
        else:
            rel = docs.related_to(meta, hits)
            print(json.dumps({"section": {**_sec_dict(hits[0]), "text": hits[0].text},
                              "sections": [{**_sec_dict(s), "text": s.text} for s in hits],
                              "related": [{**_sec_dict(s), "text": s.text} for s in rel]},
                             ensure_ascii=False, indent=1))
        return 0
    if a.batches:
        b = docs.batches(meta)
        if a.json:
            print(json.dumps(b, ensure_ascii=False))
        else:
            for i, sids in enumerate(b, 1):
                print(f"batch {i}: {' '.join(sids)}")
        return 0
    rows = [_sec_dict(s) for d, secs in docs._all(meta) for s in secs]
    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        for r in rows:
            print(f"{r['doc']}\t{r['sid']}\t{r['title']}\t{r['chars']}")
    return 0


def cmd_scaffold(a, tool):
    from . import scaffold
    gen = scaffold.scaffold(a.dir)
    print(f"scaffold: wrote chk_pkg.sv chk_report.sv chk_dump.sv checkers.f -> {gen}")
    return 0


# ---- remote runs ------------------------------------------------------------

COMPILE_TIMEOUT, SMOKE_TIMEOUT = 3600, 3600


def _load_cfg(a, rows):
    from . import envcfg
    cfg = envcfg.load(a.dir)
    errs = envcfg.validate(cfg, need_uvm=any(r["Form"] == "uvm_comp" for r in rows))
    if errs:
        raise StoreError("env.toml invalid: " + "; ".join(errs))
    return cfg


def _gen_hashes(env_dir):
    from . import scaffold
    gen = scaffold.gen_dir(env_dir)
    out = {}
    for root, _, files in os.walk(gen):
        for n in files:
            p = os.path.join(root, n)
            out[os.path.relpath(p, gen).replace(os.sep, "/")] = store.file_sha(p)
    return dict(sorted(out.items()))


def cmd_compile(a, tool):
    from . import remote, scaffold
    meta = store.load_meta(a.dir)
    cfg = _load_cfg(a, store.read_table(a.dir, "checkers"))
    scaffold.scaffold(a.dir)
    env_dir = meta["env"]
    rc, out = remote.sync_up(cfg, env_dir)
    if rc:
        raise StoreError(f"rsync failed: {out}")
    log = "chk_compile_baseline.log" if a.baseline else "chk_compile.log"
    chk_f = "" if a.baseline else "-f checkers/gen/checkers.f"
    cmd = cfg["build"]["compile"].replace("{CHK_F}", chk_f)
    rc, out = remote.run_script(cfg, f"( {cmd}\n) > {log} 2>&1", cfg["build"].get("compile_timeout", COMPILE_TIMEOUT),
                                env_dir=env_dir)
    local = os.path.join(a.dir, "runs", "compile_baseline.log" if a.baseline else "compile.log")
    if not remote.fetch(cfg, log, local, env_dir=env_dir):
        os.makedirs(os.path.dirname(local), exist_ok=True)
    text = ""
    if os.path.isfile(local):
        with open(local, encoding="utf-8", errors="replace") as f:
            text = f.read()
    if rc:
        errs = [l for l in text.splitlines() if "Error-[" in l][:30]
        print("\n".join(errs) or (text + out).strip()[-2000:])
        print(f"compile failed (exit {rc}); log: {local}", file=sys.stderr)
        return 1
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        if a.baseline:
            meta["env_probe"] = "ok"
            store.save_meta(a.dir, meta)
        else:
            store.assert_untampered(a.dir, "checkers", meta)
            rows = store.read_table(a.dir, "checkers")
            for r in rows:
                if r["Status"] == "generated":
                    r["Status"] = "compiled"
            meta["gen_hashes"] = _gen_hashes(env_dir)
            meta.pop("fix_scope", None)
            store.write_table(a.dir, "checkers", rows, meta)
    print(f"compile{' (baseline)' if a.baseline else ''}: ok; log: {local}")
    return 0


SMOKE_ROW_STATUS = {"compiled", "smoke_ok", "not_activated", "failing"}


def cmd_smoke(a, tool):
    from . import logs, remote
    meta = store.load_meta(a.dir)
    rows = store.read_table(a.dir, "checkers")
    cfg = _load_cfg(a, rows)
    env_dir = meta["env"]
    known = {r["Chk_ID"] for r in rows}
    plus = ""
    if any(r["Form"] == "uvm_comp" for r in rows):
        plus = f"+uvm_set_type_override={cfg['env']['env_class']},chk_env"
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        n = max([r["n"] for r in meta.get("rounds", [])], default=0) + 1
        rnd = {"n": n, "sem_baseline": {r["Chk_ID"]: r["Sem_Hash"] for r in rows},
               "status_baseline": {r["Chk_ID"]: r["Status"] for r in rows}, "missing": []}
        meta.setdefault("rounds", []).append(rnd)
        store.save_meta(a.dir, meta)
    rdir = os.path.join(a.dir, "runs", f"round{n}")
    os.makedirs(rdir, exist_ok=True)
    rc, out = remote.sync_up(cfg, env_dir)
    if rc:
        raise StoreError(f"rsync failed: {out}")
    per_seed, missing = {}, []
    for seed in cfg["build"]["seeds"]:
        name = f"chk_r{n}_s{seed}.log"
        cmd = cfg["build"]["smoke"].replace("{SEED}", str(seed)).replace("{LOG}", name).replace("{PLUSARGS}", plus)
        rc, out = remote.run_script(cfg, cmd, cfg["build"].get("smoke_timeout", SMOKE_TIMEOUT), env_dir=env_dir)
        local = os.path.join(rdir, name)
        text = None
        if rc != remote.TIMEOUT_RC and remote.fetch(cfg, name, local, env_dir=env_dir):
            with open(local, encoding="utf-8", errors="replace") as f:
                text = f.read()
        if text is None or not logs.has_stat(text):
            missing.append(seed)
            continue
        per_seed[seed] = logs.parse_log(text, known)
    if missing:
        with store.locked(a.dir):
            meta = store.load_meta(a.dir)
            meta["rounds"][-1]["missing"] = missing
            store.save_meta(a.dir, meta)
        print(f"smoke round {n}: missing or empty log for {', '.join(f'seed {m}' for m in missing)}; no status updated",
              file=sys.stderr)
        return 1
    failures, activation = logs.merge(per_seed)
    unknown = sorted(set().union(*(p[2] for p in per_seed.values())))
    for fn, data in (("failures", failures), ("activation", activation), ("unknown", unknown)):
        with open(os.path.join(rdir, fn + ".json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, "checkers", meta)
        rows = store.read_table(a.dir, "checkers")
        for r in rows:
            if r["Status"] not in SMOKE_ROW_STATUS:
                continue
            cid, act = r["Chk_ID"], activation.get(r["Chk_ID"], {"act": 0, "fail": 0})
            if cid in failures or act["fail"] > 0:
                r["Status"] = "failing"
            elif act["act"] == 0:
                r["Status"] = "not_activated"
            else:
                r["Status"] = "smoke_ok"
        store.write_table(a.dir, "checkers", rows, meta)
    counts = {}
    for r in rows:
        counts[r["Status"]] = counts.get(r["Status"], 0) + 1
    print(f"smoke round {n}: {json.dumps(counts, sort_keys=True)}")
    if unknown:
        print(f"unknown-id: {', '.join(unknown)} (logged but not in the checkers table)")
    return 0


# ---- stage 4 ----------------------------------------------------------------

def cmd_stats(a, tool):
    from . import report
    store.load_meta(a.dir)
    print(report.stats_text(report._rows(a.dir)))
    return 0


def cmd_status(a, tool):
    from . import report
    st = report.status(a.dir)
    if a.json:
        print(json.dumps(st, ensure_ascii=False, indent=1))
    else:
        print(f"round {st['round']}  next: {st['next']}  {json.dumps(st['by_status'], sort_keys=True)}")
    return 0


def cmd_report(a, tool):
    from . import report
    store.load_meta(a.dir)
    print(f"wrote {report.report(a.dir)}")
    return 0


# ---- triage -------------------------------------------------------------------

def cmd_triage_batch(a, tool):
    from . import triage
    ids = triage.select_batch(a.dir, a.k)
    if a.json:
        print(json.dumps(ids))
    else:
        print("\n".join(ids))
    return 0


def cmd_window(a, tool):
    from . import triage
    print(f"window: {triage.window(a.dir, a.chk)}")
    return 0


def cmd_package(a, tool):
    from . import triage
    print(f"package: {triage.package(a.dir, a.chk, tool)}")
    return 0


def cmd_verdict(a, tool):
    from . import triage
    print(f"verdict: {a.chk} -> {triage.verdict(a.dir, a.chk, a.file, a.no_wave)}")
    return 0


def cmd_review(a, tool):
    from . import triage
    print(f"review: {a.chk} -> {triage.review(a.dir, a.chk, a.file)}")
    return 0


# ---- dispatch -----------------------------------------------------------------

def cmd_batches(a, tool):
    from . import dispatch
    b = dispatch.batches(a.dir, a.stage)
    if a.json:
        print(json.dumps(b, ensure_ascii=False))
    else:
        for i, ids in enumerate(b, 1):
            print(f"batch {i}: {' '.join(ids)}")
    return 0


def cmd_dispatch(a, tool):
    from . import dispatch
    out = dispatch.render(a.dir, tool, stage=a.stage, batch=a.batch, fix=a.fix, reextract=a.reextract,
                          chk=a.chk, review=a.review)
    if a.stage == 3 and a.fix:  # the scope accumulates until the next compile
        with store.locked(a.dir):
            meta = store.load_meta(a.dir)
            cur = meta.get("fix_scope") or []
            cur = [cur] if isinstance(cur, str) else list(cur)
            if a.fix not in cur:
                cur.append(a.fix)
            meta["fix_scope"] = cur
            store.save_meta(a.dir, meta)
    print(f"dispatch: {out}")
    return 0


REMAP_CAP = 1


def cmd_remap(a, tool):
    """Stage 3: a needed concept is missing from signal_map. Sets Status=fix_map and records concept/reason in
    meta.remaps[ID] = {count, concept, reason}. Not a triage fix: Fix_Count is untouched. Cap: once per row."""
    if a.as_stage != 3:
        raise StoreError("remap is only available to stage 3")
    concept = (a.concept or "").strip()
    reason = (a.reason or "").strip()
    for name, v in (("--concept", concept), ("--reason", reason)):
        if not v:
            raise StoreError(f"{name} must not be empty")
        if len(v.splitlines()) != 1:
            raise StoreError(f"{name} must be a single line")
    raw = a.concept or ""
    if "`" in raw or ";" in raw or len(raw.splitlines()) != 1 or raw != raw.strip():
        raise StoreError(f"--concept={raw!r} must be a concept name: one line, no backticks or `;`, "
                         "no leading/trailing whitespace (inner spaces are fine)")
    t = _table("checkers")
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, "checkers", meta)
        rows = store.read_table(a.dir, "checkers")
        i = _find(t, rows, (a.chk,))
        if rows[i].get("Status") != "mapped":
            raise StoreError(f"{a.chk}: remap needs Status=mapped, the row is in Status={rows[i].get('Status')!r}")
        keys = [k.strip() for k in rows[i].get("Map_Keys", "").split(";")]
        if concept in keys:
            raise StoreError(f"{a.chk}: concept {concept!r} is already in Map_Keys; remap is for a concept "
                             "missing from the row (an unusable mapping goes to pending)")
        done = (meta.get("remaps") or {}).get(a.chk, {}).get("count", 0)
        if done >= REMAP_CAP:
            raise StoreError(f"{a.chk}: already remapped {done} time(s) (cap {REMAP_CAP}); "
                             "use `set Status=pending` + `pending --as-stage=3` instead")
        new = dict(rows[i])
        new["Status"] = "fix_map"
        _authorise(t, 3, {"Status": "fix_map"}, rows[i], "remap")
        _finish(t, new)
        rows[i] = new
        meta.setdefault("remaps", {})[a.chk] = {"count": done + 1, "concept": concept, "reason": reason,
                                      "open": True}
        store.write_table(a.dir, "checkers", rows, meta, stage_write=True)
    print(f"remap: {a.chk} -> fix_map (concept {concept})")
    return 0


def cmd_pending(a, tool):
    """Append `- [<ID>] <ref> — <question>` to pending.md (stages 1, 2 and 3 only)."""
    if a.as_stage not in (1, 2, 3):
        raise StoreError("pending is only available to stages 1, 2 and 3")
    if not schema.CHK_ID_RE.match(a.chk):
        raise StoreError(f"--chk={a.chk!r} must look like CHK_<CAT>_<NNN>")
    ref, q = (a.ref or "").strip(), (a.question or "").strip()
    for name, v in (("--ref", ref), ("--question", q)):
        if not v:
            raise StoreError(f"{name} must not be empty")
        if len(v.splitlines()) != 1:
            raise StoreError(f"{name} must be a single line")
    with store.locked(a.dir):
        p = os.path.join(a.dir, "pending.md")
        old = ""
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                old = f.read()
        with open(p, "a", encoding="utf-8") as f:
            f.write(("\n" if old and not old.endswith("\n") else "") + f"- [{a.chk}] {ref} \u2014 {q}\n")
    print(f"pending: {a.chk}")
    return 0
