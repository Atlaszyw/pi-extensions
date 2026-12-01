"""Command implementations; stimplan.py only parses arguments."""
import csv
import json
import os
import sys

from . import inputs, schema, store
from .store import StoreError


def run(a, tool):
    fn = globals().get("cmd_" + a.cmd.replace("-", "_"))
    if fn is None:
        raise StoreError(f"command {a.cmd!r} is not available")
    return fn(a, tool)


def cmd_init(a, tool):
    cols, rows = inputs.load_vplan(a.vplan)
    inputs.check_columns(cols, rows)
    rtl = inputs.file_digests(a.rtl)
    agent = inputs.file_digests(a.agent_src)
    if os.path.exists(store.meta_path(a.out)) and not a.force:
        raise StoreError(f"{a.out} is already initialised; --force reinitialises it and empties every table")
    os.makedirs(a.out, exist_ok=True)
    meta = {"version": 1, "vplan": os.path.abspath(a.vplan), "rtl": os.path.abspath(a.rtl),
            "agent_src": os.path.abspath(a.agent_src), "vplan_cols": cols,
            "vplan_rows": {r["Feature_ID"]: inputs.class_digest(r) for r in rows},
            "vplan_full": {r["Feature_ID"]: inputs.row_digest(r) for r in rows},
            "rtl_files": rtl, "agent_files": agent, "tables": {}, "external_accepts": []}
    with store.locked(a.out):
        for name in schema.TABLES:
            store.write_table(a.out, name, [], meta)
    nsim = sum(inputs.is_sim(r) for r in rows)
    print(f"init: {len(rows)} vPlan rows ({nsim} sim/emulation), {len(rtl)} RTL file(s), "
          f"{len(agent)} agent file(s) -> {a.out}")
    absent = [c for c in inputs.OPTIONAL if c not in cols]
    if absent:
        print("optional vPlan columns absent (degraded): " + ", ".join(absent))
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


def _authorise(t, stage, cols, layers, op):
    if t.owners is None:  # stim_seqlib: each Layer has exactly one owner stage
        if "Owner" in cols:
            raise StoreError("Owner is derived from Layer and cannot be written")
        for layer in layers:
            need = schema.LAYER_OWNER.get(layer)
            if need is not None and need != stage:
                raise StoreError(f"stim_seqlib Layer={layer} belongs to stage {need}; "
                                 f"stage {stage} may not {op} it")
        return
    allowed = t.owners.get(stage)
    if allowed is None:
        raise StoreError(f"stage {stage} may not {op} {t.name} "
                         f"(owner stage(s): {', '.join(map(str, sorted(t.owners)))})")
    if allowed == schema.ALL:
        return
    if op in ("add", "delete") and not set(t.key) <= allowed:
        raise StoreError(f"stage {stage} may not {op} rows of {t.name}")
    bad = sorted(set(cols) - allowed - set(t.key))
    if bad:
        raise StoreError(f"stage {stage} may not write {t.name} column(s) {bad}")


def _finish(t, row):
    if t.name == "stim_seqlib" and row.get("Layer") in schema.LAYER_OWNER:
        row["Owner"] = str(schema.LAYER_OWNER[row["Layer"]])
    errs = schema.validate_row(t, row)
    if errs:
        raise StoreError(f"{t.name} {'/'.join(schema.key_of(t, row))}: " + "; ".join(errs))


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
    _authorise(t, a.as_stage, vals, [row.get("Layer", "")], "add")
    _finish(t, row)
    key = schema.key_of(t, row)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, t.name, meta)
        rows = store.read_table(a.dir, t.name)
        if any(schema.key_of(t, r) == key for r in rows):
            raise StoreError(f"{t.name}: key {'/'.join(key)} already exists; use set")
        rows.append(row)
        store.write_table(a.dir, t.name, rows, meta)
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
        _authorise(t, a.as_stage, vals, {rows[i].get("Layer", ""), new.get("Layer", "")}, "set")
        _finish(t, new)
        rows[i] = new
        store.write_table(a.dir, t.name, rows, meta)
    print(f"updated {t.name} {'/'.join(key)}")
    return 0


def cmd_delete(a, tool):
    t = _table(a.table)
    key = _key(t, a.key)
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        store.assert_untampered(a.dir, t.name, meta)
        rows = store.read_table(a.dir, t.name)
        i = _find(t, rows, key)
        _authorise(t, a.as_stage, [], [rows[i].get("Layer", "")], "delete")
        del rows[i]
        store.write_table(a.dir, t.name, rows, meta)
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
            rows = [r for r in rows if val in r.get(col, "")]
        elif eq != -1:
            col, _, val = cond.partition("=")
            rows = [r for r in rows if r.get(col, "") == val]
        else:
            raise StoreError(f"--where expects Col=Value or Col~Text, got {cond!r}")
        _unknown_cols(t, [col])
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
        store.write_table(a.dir, t.name, rows, meta)  # rewritten canonically: no BOM, LF endings
        meta.setdefault("external_accepts", []).append({"table": t.name, "reason": a.reason})
        store.save_meta(a.dir, meta)
    print(f"rehashed {t.name}: {a.reason}")
    return 0


# ---- analysis ------------------------------------------------------------

def cmd_scan_agent(a, tool):
    from . import scan_agent
    if a.agent_src:
        path = a.agent_src
    elif a.dir:
        path = store.load_meta(a.dir)["agent_src"]
    else:
        raise StoreError("scan-agent needs --agent-src or --dir")
    classes = scan_agent.scan(path)
    if a.json:
        print(json.dumps(classes, ensure_ascii=False, indent=1))
        return 0
    for c in classes:
        print(f"{c['class']} extends {c['base']}  ({c['file']})")
        for f in c["fields"]:
            print(f"  {'rand ' if f['rand'] == 'y' else ''}{f['name']} : {f['type']}")
        print(f"  constraints: {', '.join(c['constraints']) or '-'}")
        print(f"  macro lines: {c['macro_lines']}")
    return 0


def cmd_lint(a, tool):
    from . import lint
    fs = lint.run(a.dir, a.stage)
    ne = sum(f.level == "ERROR" for f in fs)
    nw = len(fs) - ne
    if a.json:
        print(json.dumps({"stage": a.stage, "errors": ne, "warnings": nw,
                          "findings": [f._asdict() for f in fs]}, ensure_ascii=False, indent=1))
    else:
        for f in fs:
            print(f"{f.level:5} [{f.code}] {f.where}: {f.msg}")
        print(f"lint stage {a.stage}: {ne} error(s), {nw} warning(s)")
    return 1 if ne else 0


def cmd_stats(a, tool):
    from . import stats
    print(stats.render(a.dir))
    return 0


def _fdiff(old, new):
    return sorted(set(old) ^ set(new) | {k for k in set(old) & set(new) if old[k] != new[k]})


def cmd_diff_inputs(a, tool):
    from . import scan_agent
    with store.locked(a.dir):
        meta = store.load_meta(a.dir)
        cols, rows = inputs.load_vplan(meta["vplan"])
        now = {r["Feature_ID"]: inputs.class_digest(r) for r in rows}
        full = {r["Feature_ID"]: inputs.row_digest(r) for r in rows}
        old, old_full = meta["vplan_rows"], meta.get("vplan_full", {})
        added = sorted(set(now) - set(old))
        removed = sorted(set(old) - set(now))
        modified = sorted(k for k in set(now) & set(old) if now[k] != old[k])
        other = sorted(k for k in set(full) & set(old_full) if full[k] != old_full[k] and k not in modified)
        cols_added = [c for c in cols if c not in meta["vplan_cols"]]
        cols_removed = [c for c in meta["vplan_cols"] if c not in cols]
        rtl = inputs.file_digests(meta["rtl"])
        agent = inputs.file_digests(meta["agent_src"])
        rtl_d, agent_d = _fdiff(meta["rtl_files"], rtl), _fdiff(meta["agent_files"], agent)
        classes = {c["class"]: c for c in scan_agent.scan(meta["agent_src"])}
        items = store.read_table(a.dir, "stim_items")
        inv = []
        for item in sorted({r["Item"] for r in items if r["Origin"] == "agent"}):
            if item not in classes:
                continue
            scanned = scan_agent.all_fields(classes, item)[0]
            have = {r["Field"] for r in items if r["Item"] == item and r["Origin"] == "agent"}
            if scanned - have:
                inv.append(f"  {item}: not in stim_items: {', '.join(sorted(scanned - have))}")
            if have - scanned:
                inv.append(f"  {item}: not found by scan-agent: {', '.join(sorted(have - scanned))}")
        if not (added or removed or modified or other or cols_added or cols_removed or rtl_d or agent_d or inv):
            print("no input changes")
        else:
            print(f"vPlan: +{len(added)} -{len(removed)} ~{len(modified)}")
            for label, ks in (("added", added), ("removed", removed), ("modified", modified),
                              ("other columns changed", other)):
                if ks:
                    print(f"  {label}: {', '.join(ks)}")
            if cols_added:
                print(f"vPlan columns added: {', '.join(cols_added)}")
            if cols_removed:
                print(f"vPlan columns removed: {', '.join(cols_removed)}")
            print(f"RTL files changed: {len(rtl_d)}")
            for f in rtl_d:
                print(f"  {f}")
            print(f"agent files changed: {len(agent_d)}")
            for f in agent_d:
                print(f"  {f}")
            if inv:
                print("item inventory vs scan-agent:")
                print("\n".join(inv))
        if a.rebaseline:
            meta.update(vplan_cols=cols, vplan_rows=now, vplan_full=full, rtl_files=rtl, agent_files=agent)
            store.save_meta(a.dir, meta)
            print("baseline updated")
    return 0


def cmd_dispatch(a, tool):
    from . import dispatch
    print(dispatch.render(os.path.abspath(a.dir), a.stage, tool))
    return 0


def cmd_export_mas(a, tool):
    from . import export_mas
    with open(a.out, "w", encoding="utf-8") as f:
        f.write(export_mas.render(a.dir))
    print(f"wrote {a.out}")
    return 0
