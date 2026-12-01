"""Read-only access to the three inputs: vPlan (CSV or SQLite), RTL and agent sources."""
import csv
import hashlib
import io
import json
import os
import sqlite3

REQUIRED = ["Feature_ID", "Method"]
TEXT_COLS = ["Description", "Verification_Goal"]
OPTIONAL = ["Feature", "Sub_Feature", "Test_Type", "Coverage_Method", "Link_to_Coverage", "Gen", "TB_Component"]
SIM_METHODS = {"sim", "emulation"}
SRC_EXT = (".sv", ".svh", ".v", ".vh")


class InputError(Exception):
    """A user-facing input failure; stimplan.py prints it and exits 2."""


def load_vplan(path):
    """-> (columns, rows). A .db is opened read-only; the table holding Feature_ID is used."""
    path = str(path)
    if not os.path.exists(path):
        raise InputError(f"vPlan not found: {path}")
    if path.endswith(".db"):
        con = sqlite3.connect(f"file:{os.path.abspath(path)}?mode=ro", uri=True)
        try:
            for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                cols = [r[1].strip() for r in con.execute(f'PRAGMA table_info("{name}")')]
                if "Feature_ID" in cols:
                    rows = [_clean(dict(zip(cols, ["" if v is None else str(v) for v in r])))
                            for r in con.execute(f'SELECT * FROM "{name}"')]
                    return cols, [r for r in rows if any(v.strip() for v in r.values())]
        finally:
            con.close()
        raise InputError(f"no table with a Feature_ID column in {path}")
    with open(path, "rb") as f:
        raw = f.read()
    for enc in ("utf-8-sig", "gb18030"):  # gb18030: plain "CSV" saved by Excel on Chinese Windows
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise InputError(f"{path} is neither UTF-8 nor GB18030 text; re-save it as 'CSV UTF-8'")
    recs = list(csv.reader(io.StringIO(text, newline="")))
    if not recs:
        return [], []
    cols = [h.strip() for h in recs[0]]
    rows = [_clean(dict(zip(cols, rec + [""] * (len(cols) - len(rec)))))
            for rec in recs[1:] if any(c.strip() for c in rec)]
    return cols, rows


def _clean(row):
    if "Feature_ID" in row:
        row["Feature_ID"] = row["Feature_ID"].strip()
    return row


def check_columns(cols, rows):
    missing = [c for c in REQUIRED if c not in cols]
    if not any(c in cols for c in TEXT_COLS):
        missing.append("Description|Verification_Goal")
    if missing:
        raise InputError("vPlan missing required column(s): " + ", ".join(missing))
    seen = set()
    for i, r in enumerate(rows, start=2):
        fid = r.get("Feature_ID", "").strip()
        if not fid:
            raise InputError(f"empty Feature_ID at vPlan line {i}")
        if fid in seen:
            raise InputError(f"duplicate Feature_ID {fid} in vPlan")
        seen.add(fid)


def is_sim(row):
    return row.get("Method", "").strip().lower() in SIM_METHODS


def row_text(row):
    keys = ["Feature", "Sub_Feature", "Description", "Verification_Goal"] + [k for k in row if k.startswith("Stimulus")]
    return " ".join(row.get(k, "") for k in keys)


def row_digest(row):
    return hashlib.sha256(json.dumps(row, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


CLASS_COLS = ["Feature", "Sub_Feature", "Description", "Verification_Goal", "Method"]


def class_digest(row):
    """Digest of the columns that drive classification; other vPlan edits do not force a re-run of stage 1."""
    keys = [k for k in CLASS_COLS if k in row] + sorted(k for k in row if k.startswith("Stimulus"))
    return row_digest({k: row[k] for k in keys})


def source_files(path):
    path = str(path)
    if not os.path.exists(path):
        raise InputError(f"path not found: {path}")
    if os.path.isfile(path):
        return [path]
    out = [os.path.join(dp, fn) for dp, _d, fns in os.walk(path) for fn in fns if fn.endswith(SRC_EXT)]
    if not out:
        raise InputError(f"no SystemVerilog sources (*.sv/*.svh/*.v/*.vh) under {path}")
    return sorted(out)


def file_digests(path):
    path = str(path)
    base = path if os.path.isdir(path) else os.path.dirname(path)
    out = {}
    for p in source_files(path):
        with open(p, "rb") as f:
            out[os.path.relpath(p, base)] = hashlib.sha256(f.read()).hexdigest()
    return out
