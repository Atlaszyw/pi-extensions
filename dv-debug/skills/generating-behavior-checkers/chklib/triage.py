"""Triage: batch selection, signal window, the judge's package, verdicts and mapping reviews.

The package given to the judge never contains checker code, RTL paths or signal_map Scope/Evidence."""
import json
import os
import re
import shlex
import types
import time

from . import docs, envcfg, remote, store, util
from .store import StoreError

K_WINDOW = 32
AFTER = 2
MAX_FIX = 2
VERDICTS = ("DUT_VIOLATES", "DUT_CONFORMS", "RULE_MISREAD", "ENV_VIOLATES_CONTRACT", "UNDECIDABLE")
NO_WAVE_OK = {"UNDECIDABLE", "ENV_VIOLATES_CONTRACT"}
INF = float("inf")


class RunFailure(StoreError):
    """A failed run or missing record (exit 1), as opposed to bad input (exit 2)."""
    exit_code = 1


# ---- shared lookups -----------------------------------------------------------

def _round(d, meta):
    rounds = meta.get("rounds", [])
    if not rounds:
        raise StoreError("no smoke round has run yet")
    return rounds[-1]["n"], rounds[-1]


def _failures(d, meta):
    n, _ = _round(d, meta)
    p = os.path.join(d, "runs", f"round{n}", "failures.json")
    if not os.path.isfile(p):
        raise StoreError(f"{p} not found; run smoke first")
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _row(d, chk):
    for r in store.read_table(d, "checkers"):
        if r["Chk_ID"] == chk:
            return r
    raise StoreError(f"no checkers row {chk}")


def _keys(row):
    return util.map_keys(row["Map_Keys"])


def _first_failure(d, meta, chk):
    fl = _failures(d, meta).get(chk)
    if not fl:
        raise RunFailure(f"{chk}: no first-failure record in the latest round (fail count without a printed line?)")
    return fl


def _tdir(d, chk):
    return os.path.join(d, "triage", chk)


def _window_path(d, chk):
    return os.path.join(_tdir(d, chk), "window.tsv")


def _smap(d):
    return {r["Concept"]: r for r in store.read_table(d, "signal_map")}


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _append(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(text)


# ---- batch --------------------------------------------------------------------

def select_batch(d, k=5):
    meta = store.load_meta(d)
    rows = [r for r in store.read_table(d, "checkers") if r["Status"] == "failing"]
    try:
        fl = _failures(d, meta)
    except StoreError:
        fl = {}

    def when(r):
        e = fl.get(r["Chk_ID"])
        return e["first_time"] if e else INF

    rows.sort(key=lambda r: (when(r), r["Chk_ID"]))
    chosen, taken = [], []
    for r in rows:
        keys = set(_keys(r))
        if any(keys & t for t, tt in taken if when(r) > tt):
            continue
        chosen.append(r["Chk_ID"])
        taken.append((keys, when(r)))
        if len(chosen) >= k:
            break
    return chosen


# ---- window -------------------------------------------------------------------

def _full_paths(cfg, row, smap):
    out = []
    for key in _keys(row):
        s = smap.get(key)
        if s is None:
            raise StoreError(f"{row['Chk_ID']}: Map_Keys names {key!r} which is not in signal_map")
        out.append(".".join(p for p in (cfg["env"]["dut_path"], s["Scope"], s["Signal"]) if p))
    return out


def _exists(cfg, rel, env_dir):
    rc, _ = remote.run_script(cfg, f"test -f {shlex.quote(rel)}", 120, env_dir=env_dir)
    return rc == 0


def _ensure_dump(d, meta, cfg, rows, seed, env_dir):
    n, rnd = _round(d, meta)
    rel = rnd.get("dumps", {}).get(str(seed)) or f"build/chk_dump_s{seed}.fsdb"
    if not _exists(cfg, rel, env_dir):
        plus = ""
        if any(r["Form"] == "uvm_comp" for r in rows):
            plus = f"+uvm_set_type_override={cfg['env']['env_class']},chk_env"
        plus = f"{plus} +CHK_DUMP={rel}".strip()
        rc, out = remote.sync_up(cfg, env_dir)
        if rc:
            raise StoreError(f"rsync failed: {out}")
        cmd = (cfg["build"]["smoke"].replace("{SEED}", str(seed)).replace("{LOG}", f"chk_dump_run_s{seed}.log")
               .replace("{PLUSARGS}", plus))
        remote.run_script(cfg, cmd, cfg["build"].get("smoke_timeout", 3600), env_dir=env_dir)
        if not _exists(cfg, rel, env_dir):
            raise RunFailure(f"no dump produced for seed {seed} (expected {rel} under remote.dir)")
    with store.locked(d):
        meta = store.load_meta(d)
        meta["rounds"][-1].setdefault("dumps", {})[str(seed)] = rel
        store.save_meta(d, meta)
    return rel


def window(d, chk, env_dir=None):
    meta = store.load_meta(d)
    rows = store.read_table(d, "checkers")
    row = next((r for r in rows if r["Chk_ID"] == chk), None)
    if row is None:
        raise StoreError(f"no checkers row {chk}")
    local = _window_path(d, chk)
    if os.path.isfile(local):
        os.remove(local)
    fl = _first_failure(d, meta, chk)
    from .commands import _load_cfg  # env.toml validation shared with compile/smoke
    cfg = _load_cfg(types.SimpleNamespace(dir=d), rows)
    env_dir = meta["env"]
    paths = _full_paths(cfg, row, _smap(d))
    if not paths:
        raise StoreError(f"{chk} has no Map_Keys; nothing to sample")
    seed, t = fl["first_seed"], fl["first_time"]
    T = cfg["env"]["clk_period_ticks"]
    rel = _ensure_dump(d, meta, cfg, rows, seed, env_dir)
    fsdbq = cfg["remote"].get("fsdbq", envcfg.FSDBQ_DEFAULT)
    out_rel = f"build/chk_window_{chk}.tsv"
    cmd = (f"mkdir -p build; {remote._quote(fsdbq)} sample {shlex.quote(rel)} --clk {shlex.quote(cfg['env']['clk'])} "
           f"{' '.join(shlex.quote(p) for p in paths)} -b {max(0, t - K_WINDOW * T)} -e {t + AFTER * T} > {out_rel}")
    rc, out = remote.run_script(cfg, cmd, 600, env_dir=env_dir)
    if rc:
        raise RunFailure(f"fsdbq failed (exit {rc}): {out.strip()[-1000:]}")
    if not remote.fetch(cfg, out_rel, local, env_dir=env_dir):
        raise RunFailure("could not fetch the window back")
    _anonymise_header(local, dict(zip(paths, _keys(row))))
    with store.locked(d):
        meta = store.load_meta(d)
        meta["rounds"][-1].setdefault("windows", {})[chk] = os.path.relpath(local, d)
        store.save_meta(d, meta)
    return local


def _anonymise_header(path, names):
    """fsdbq labels each column with the full signal path; the judge only gets the Concept names."""
    with open(path, encoding="utf-8", errors="replace") as f:
        lines = f.read().split("\n")
    if lines:
        lines[0] = "\t".join(names.get(c, c) for c in lines[0].split("\t"))
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


# ---- package ------------------------------------------------------------------

def _rule_md(row):
    return "\n".join([f"- Spec_Ref: {row['Spec_Ref']}", f"- Category: {row['Category']}",
                      f"- Spec_Quote: {row['Spec_Quote']}", f"- Property: {row['Property']}",
                      f"- Preconditions: {row['Preconditions']}", f"- Switches: {row['Switches']}",
                      f"- Threshold: {row['Threshold']}"])


def _failure_md(chk, fl):
    return "\n".join([f"- first_time: {fl['first_time']}", f"- seed: {fl['first_seed']}", f"- msg: {fl['msg']}"])


def _have_window(d, meta, chk):
    """A window counts only when it was produced in the current round."""
    rounds = meta.get("rounds", [])
    return bool(rounds) and chk in rounds[-1].get("windows", {}) and os.path.isfile(_window_path(d, chk))


def _read_window(d, chk, meta=None):
    meta = meta or store.load_meta(d)
    p = _window_path(d, chk)
    if not _have_window(d, meta, chk):
        return None
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def package(d, chk, tool):
    meta = store.load_meta(d)
    row = _row(d, chk)
    fl = _first_failure(d, meta, chk)
    smap = _smap(d)
    cfg = envcfg.load(d)
    period = cfg.get("env", {}).get("clk_period_ticks", "(not set in env.toml)")
    lines = [f"# Triage package {chk}", "", "## Rule", _rule_md(row), "", "## Failure", _failure_md(chk, fl),
             f"- clk_period_ticks: {period} (one clock; adjacent window rows are this many ticks apart)", "",
             "## Signal mapping", "| Concept | Signal | Width | Align |", "|---|---|---|---|"]
    for k in _keys(row):
        s = smap.get(k)
        if s:
            lines.append(f"| {s['Concept']} | {s['Signal']} | {s['Width']} | {s['Align']} |")
    win = _read_window(d, chk, meta)
    lines += ["", "## Signal value window", win if win is not None else "(no window for this round)"]
    sids = cfg.get("env", {}).get("contract_sections", [])
    lines += ["", "## Environment contract"]
    if not sids:
        lines.append("(none: no contract sections registered)")
    for sid in sids:
        txt = docs.show_text(meta, sid)
        lines.append(txt if txt is not None else f"(section {sid} not found in the registered docs)")
    lines += ["", "## Searchable docs"]
    lines += [f"- {x['path']}" for x in meta["docs"]]
    lines.append(f"- usage: chkgen.py sections --dir={d} --show=<sid>")
    out = os.path.join(_tdir(d, chk), "package.md")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return out


# ---- verdict ------------------------------------------------------------------

def _load_json(path, what):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise StoreError(f"{what} file {path}: cannot parse JSON: {e}")
    if not isinstance(data, dict):
        raise StoreError(f"{what} file {path}: top level must be a JSON object")
    return data


def _nonempty(v):
    return isinstance(v, str) and v.strip() != ""


def _check_verdict(meta, data, chk, have_window, no_wave):
    errs = []
    if data.get("chk_id") != chk:
        errs.append(f"chk_id must be {chk!r}, got {data.get('chk_id')!r}")
    v = data.get("verdict")
    if v not in VERDICTS:
        errs.append(f"verdict must be one of {', '.join(VERDICTS)}")
    ev = data.get("evidence")
    if not isinstance(ev, list) or not ev:
        errs.append("evidence must be a non-empty list")
    else:
        for i, e in enumerate(ev):
            ok = (isinstance(e, dict) and isinstance(e.get("time"), int) and not isinstance(e.get("time"), bool)
                  and _nonempty(e.get("signal")) and isinstance(e.get("value"), (str, int))
                  and not isinstance(e.get("value"), bool) and str(e.get("value")) != "" and _nonempty(e.get("note")))
            if not ok:
                errs.append(f"evidence[{i}] needs time(int), signal, value, note (non-empty)")
    if not _nonempty(data.get("reason")):
        errs.append("reason must be a non-empty string")
    if v == "DUT_VIOLATES" and data.get("override_checked") is not True:
        errs.append("override_checked must be true for DUT_VIOLATES")
    if v == "DUT_CONFORMS" and data.get("fix_class") not in ("mapping", "code"):
        errs.append("fix_class must be 'mapping' or 'code' for DUT_CONFORMS")
    dq = data.get("doc_quotes")
    if v in ("RULE_MISREAD", "ENV_VIOLATES_CONTRACT"):
        if not isinstance(dq, list) or not dq or not all(_nonempty(q) for q in dq):
            errs.append(f"doc_quotes must be a non-empty list of strings for {v}")
        else:
            for q in dq:
                miss = docs.quote_found(meta, q)
                if miss:
                    errs.append(f"doc_quotes entry not found in the registered docs: {q[:60]!r}")
    if not have_window and not no_wave:
        errs.append("window.tsv is missing; run `window` first or pass --no-wave")
    elif no_wave and have_window:
        errs.append("--no-wave is only for a round without a window; this round has one, so drop --no-wave "
                    "and ground the evidence in it")
    elif no_wave and v in VERDICTS and v not in NO_WAVE_OK:
        errs.append(f"with --no-wave only {sorted(NO_WAVE_OK)} are accepted, not {v}")
    return errs


# ---- grounding: evidence against the window, quotes against the doc sections ----------

def _norm_value(v):
    s = str(v).strip().lower()
    for pre in ("0x", "'h"):
        if s.startswith(pre):
            s = s[len(pre):]
    return s.lstrip("0") or ("0" if s else "")


def _window_cells(d, chk):
    """window.tsv -> (Concept columns, {time: {column: value}})."""
    with open(_window_path(d, chk), encoding="utf-8", errors="replace") as f:
        lines = [ln for ln in f.read().split("\n") if ln.strip()]
    if not lines:
        return [], {}
    head = lines[0].split("\t")
    cols, rows = head[2:], {}
    for ln in lines[1:]:
        cells = ln.split("\t")
        if len(cells) >= 2 and cells[1].strip().isdigit():
            rows[int(cells[1])] = dict(zip(cols, cells[2:]))
    return cols, rows


def _check_evidence(d, chk, data):
    cols, rows = _window_cells(d, chk)
    errs = []
    for i, e in enumerate(data["evidence"]):
        t, s, v = e["time"], e["signal"].strip(), e["value"]
        if t not in rows:
            span = f"{min(rows)}..{max(rows)}" if rows else "none"
            errs.append(f"evidence[{i}]: time {t} is not a row of the window (row times {span}); copy time_ps")
        elif s not in cols:
            errs.append(f"evidence[{i}]: signal {s!r} is not a window column; columns: {', '.join(cols)}")
        elif _norm_value(v) != _norm_value(rows[t].get(s, "")):
            errs.append(f"evidence[{i}]: value {v!r} does not match the window ({s} @ {t} = {rows[t].get(s, '')!r})")
    return errs


CLAUSE_SPLIT = re.compile(r"[，；。,;]")
MIN_CLAUSE = 8


def _clauses(text):
    """Normalised clauses of a Spec_Quote: pieces split on ' || ', then on ，；。 (and their ASCII forms)."""
    return [c for piece in text.split(" || ") for c in (docs.norm(x) for x in CLAUSE_SPLIT.split(docs.norm(piece))) if c]


def _check_omitted(data, row):
    om = data.get("omitted")
    n = CLAUSE_SPLIT.sub("", docs.norm(om)) if _nonempty(om) else ""
    if n not in _clauses(row["Spec_Quote"]) or len(n) < MIN_CLAUSE:
        return [f"omitted must be one whole clause of the row's Spec_Quote (a segment between ，；。 or ' || ', "
                f"{MIN_CLAUSE}+ characters), copied verbatim"]
    errs = []
    if not any(n in docs.norm(q) for q in data["doc_quotes"]):
        errs.append("omitted must appear in one of the doc_quotes entries")
    if any(n in docs.norm(row[c]) for c in ("Property", "Preconditions", "Switches", "Threshold")):
        errs.append("omitted already appears in the row's Property, Preconditions, Switches or Threshold; "
                    "it was not omitted")
    if n not in docs.norm(data["reason"]):
        errs.append("reason must name the omitted condition")
    return errs


def _check_at_failure(d, meta, data, chk, v):
    """At least one evidence time within [first_time - 2T, first_time]."""
    try:
        fl = _failures(d, meta).get(chk) or {}
        period = envcfg.load(d).get("env", {}).get("clk_period_ticks")
    except StoreError:
        return []
    t = fl.get("first_time")
    if not isinstance(t, int) or not isinstance(period, int) or isinstance(period, bool):
        return []
    lo = t - 2 * period
    if any(lo <= e["time"] <= t for e in data["evidence"]):
        return []
    what = "DUT_CONFORMS with fix_class=code" if v == "DUT_CONFORMS" else v
    return [f"{what} needs at least one evidence item at the failure: time in [{lo}, {t}] "
            f"(first_time {t}, clk_period_ticks {period})"]


def _in_spec_quote(quote, row):
    sq = docs.norm(row["Spec_Quote"])
    ps = [x for x in quote.split(" || ") if x.strip()]
    return bool(ps) and all(docs.norm(x) in sq for x in ps)


def _check_grounding(d, meta, data, row, have_window, no_wave):
    """Checks that need the row, the window and the doc sections (after the schema check passed)."""
    v = data["verdict"]
    errs = _check_evidence(d, row["Chk_ID"], data) if have_window and not no_wave else []
    if have_window and (v == "DUT_VIOLATES" or (v == "DUT_CONFORMS" and data.get("fix_class") == "code")):
        errs += _check_at_failure(d, meta, data, row["Chk_ID"], v)
    if v == "RULE_MISREAD":
        sid = docs.spec_sid(row["Spec_Ref"])
        if "omitted" in data:
            errs += _check_omitted(data, row)
        elif not any(docs.quote_outside(meta, q, sid) and not _in_spec_quote(q, row) for q in data["doc_quotes"]):
            errs.append(f"RULE_MISREAD needs a doc_quotes entry from outside the rule's own section {sid} that the "
                        "row's Spec_Quote does not already contain (the revision or ruling the row misses), or "
                        "`omitted` naming a condition of the row's own Spec_Quote that Property and Preconditions "
                        "leave out")
    if v == "ENV_VIOLATES_CONTRACT":
        try:
            sids = envcfg.load(d).get("env", {}).get("contract_sections", []) or []
        except StoreError:
            sids = []
        if not any(docs.quote_inside(meta, q, sids) for q in data["doc_quotes"]):
            errs.append("ENV_VIOLATES_CONTRACT needs a doc_quotes entry from an environment contract section "
                        f"({', '.join(sids) or 'none registered in env.toml contract_sections'})")
    return errs


def _env_issue_md(row, data, fl):
    ev = "\n".join(f"- @{e['time']} {e['signal']} = {e['value']}: {e['note']}" for e in data["evidence"])
    quotes = "\n".join(f"- {q}" for q in data["doc_quotes"])
    return (f"# Environment issue {row['Chk_ID']}\n\n## Rule\n{_rule_md(row)}\n\n## Failure\n"
            f"{_failure_md(row['Chk_ID'], fl) if fl else '(no first-failure record)'}\n\n"
            f"## Contract quotes\n{quotes}\n\n## Evidence\n{ev}\n\n## Reason\n{data['reason']}\n")


def verdict(d, chk, path, no_wave=False):
    data = _load_json(path, "verdict")
    with store.locked(d):
        meta = store.load_meta(d)
        store.assert_untampered(d, "checkers", meta)
        rows = store.read_table(d, "checkers")
        row = next((r for r in rows if r["Chk_ID"] == chk), None)
        if row is None:
            raise StoreError(f"no checkers row {chk}")
        if row["Status"] != "failing":
            raise StoreError(f"{chk} is in Status={row['Status']!r}; verdict needs 'failing'")
        have_window = _have_window(d, meta, chk)
        errs = _check_verdict(meta, data, chk, have_window, no_wave)
        if not errs:
            errs = _check_grounding(d, meta, data, row, have_window, no_wave)
        if errs:
            raise StoreError("verdict rejected: " + "; ".join(errs))
        v, reason = data["verdict"], " ".join(data["reason"].split())
        fix = int(row["Fix_Count"] or 0)
        new = {"DUT_VIOLATES": "mapping_review", "DUT_CONFORMS": "fix_map" if data.get("fix_class") == "mapping" else "fix_code",
               "RULE_MISREAD": "reextract", "ENV_VIOLATES_CONTRACT": "env_issue", "UNDECIDABLE": "pending"}[v]
        if v in ("DUT_CONFORMS", "RULE_MISREAD"):
            fix += 1
            if fix > MAX_FIX:
                new = "stuck"
        fl = {}
        try:
            fl = _failures(d, meta).get(chk) or {}
        except StoreError:
            pass
        if v == "ENV_VIOLATES_CONTRACT":
            p = os.path.join(d, "env_issues", f"{chk}.md")
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8") as f:
                f.write(_env_issue_md(row, data, fl))
        if v == "UNDECIDABLE":
            _append(os.path.join(d, "pending.md"), f"- [{chk}] {row['Spec_Ref']} — {reason}\n")
        rnd = meta["rounds"][-1]["n"] if meta.get("rounds") else 0
        now = _now()
        _append(os.path.join(d, "triage_log.md"),
                f"## {chk} {v} (round {rnd}, {now})\n- status: {row['Status']} -> {new}\n- verdict: {v}\n- reason: {reason}\n"
                + (f"- fix_class: {data['fix_class']}\n" if data.get("fix_class") else "")
                + "".join(f"- doc_quote: {q}\n" for q in (data.get("doc_quotes") or []))
                + "".join(f"- evidence @{e['time']} {e['signal']}={e['value']}: {e['note']}\n" for e in data["evidence"]) + "\n")
        meta.setdefault("verdicts", {}).setdefault(chk, []).append(
            {"round": rnd, "verdict": v, "reason": reason, "time": now})
        row["Status"], row["Fix_Count"] = new, str(fix)
        store.close_remap(meta, chk)
        store.write_table(d, "checkers", rows, meta)
    return new


# ---- review -------------------------------------------------------------------

def _check_review(data, chk, keys):
    errs = []
    if data.get("chk_id") != chk:
        errs.append(f"chk_id must be {chk!r}, got {data.get('chk_id')!r}")
    if data.get("result") not in ("pass", "fail"):
        errs.append("result must be 'pass' or 'fail'")
    rows = data.get("rows")
    if not isinstance(rows, list) or not rows:
        errs.append("rows must be a non-empty list")
        return errs
    seen = set()
    for i, r in enumerate(rows):
        if not (isinstance(r, dict) and _nonempty(r.get("concept")) and isinstance(r.get("ok"), bool)
                and isinstance(r.get("driver"), str) and isinstance(r.get("note"), str)):
            errs.append(f"rows[{i}] needs concept, ok(bool), driver, note")
            continue
        seen.add(r["concept"])
        if r["ok"] and not re.search(r"\S:\d+$", r["driver"].strip()):
            errs.append(f"rows[{i}] ok=true needs driver as file:line")
    miss = [k for k in keys if k not in seen]
    if miss:
        errs.append(f"rows must cover every Map_Key; missing {miss}")
    if data.get("result") == "pass" and not all(isinstance(r, dict) and r.get("ok") is True for r in rows):
        errs.append("result=pass requires every row ok=true")
    return errs


def review(d, chk, path):
    data = _load_json(path, "review")
    with store.locked(d):
        meta = store.load_meta(d)
        store.assert_untampered(d, "checkers", meta)
        rows = store.read_table(d, "checkers")
        row = next((r for r in rows if r["Chk_ID"] == chk), None)
        if row is None:
            raise StoreError(f"no checkers row {chk}")
        if row["Status"] != "mapping_review":
            raise StoreError(f"{chk} is in Status={row['Status']!r}; review needs 'mapping_review'")
        errs = _check_review(data, chk, _keys(row))
        if errs:
            raise StoreError("review rejected: " + "; ".join(errs))
        table = "\n".join(["| Concept | OK | Driver | Note |", "|---|---|---|---|"] +
                          [f"| {r['concept']} | {'yes' if r['ok'] else 'no'} | {r['driver']} | {r['note']} |"
                           for r in data["rows"]])
        fix = int(row["Fix_Count"] or 0)
        if data["result"] == "pass":
            new = "dut_bug"
            fl = {}
            try:
                fl = _failures(d, meta).get(chk) or {}
            except StoreError:
                pass
            win = _read_window(d, chk, meta)
            p = os.path.join(d, "bugs", f"{chk}.md")
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8") as f:
                f.write(f"# DUT bug {chk}\n\n## Rule\n{_rule_md(row)}\n\n## Failure\n"
                        f"{_failure_md(chk, fl) if fl else '(no first-failure record)'}\n\n"
                        f"## Window\n{win if win is not None else '(no window available)'}\n\n## Review\n{table}\n")
        else:
            fix += 1
            new = "stuck" if fix > MAX_FIX else "fix_map"
        _append(os.path.join(d, "triage_log.md"),
                f"## {chk} review {data['result']} ({_now()})\n- status: mapping_review -> {new}\n"
                + "".join(f"- row {r['concept']}: ok={r['ok']} driver={r['driver']} note={r['note']}\n"
                          for r in data["rows"]) + f"{table}\n\n")
        row["Status"], row["Fix_Count"] = new, str(fix)
        store.close_remap(meta, chk)
        store.write_table(d, "checkers", rows, meta)
    return new
