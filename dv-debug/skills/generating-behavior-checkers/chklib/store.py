"""CSV tables plus a metadata file holding input and table digests.

chkgen.py is the only writer: every table write records its sha256, so an
edit made by any other means shows up as a digest mismatch (external-write)."""
import contextlib
import csv
import fcntl
import hashlib
import io
import json
import os

from . import schema

META = ".chk_meta.json"
LOCK = ".chk.lock"


class StoreError(Exception):
    """A user-facing failure; chkgen.py prints it and exits 2."""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def table_path(d, name):
    return os.path.join(d, name + ".csv")


def meta_path(d):
    return os.path.join(d, META)


def load_meta(d):
    p = meta_path(d)
    if not os.path.exists(p):
        raise StoreError(f"{d} is not a chk directory (no {META}); run init first")
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def save_meta(d, meta):
    tmp = meta_path(d) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    os.replace(tmp, meta_path(d))


def close_remap(meta, chk):
    """A stage-3 remap request stops being the reason for a fix_map row once stage 2 or triage acts on it."""
    rm = (meta.get("remaps") or {}).get(chk)
    if rm:
        rm["open"] = False


@contextlib.contextmanager
def locked(d):
    """Serialise read-modify-write cycles between concurrent chkgen processes."""
    if not os.path.isdir(d):
        raise StoreError(f"{d} is not a chk directory (no {META}); run init first")
    with open(os.path.join(d, LOCK), "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def serialize(name, rows):
    t = schema.TABLES[name]
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=t.cols, lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({c: r.get(c, "") for c in t.cols})
    return buf.getvalue().encode("utf-8")


def read_bytes(d, name):
    p = table_path(d, name)
    if not os.path.exists(p):
        return None
    with open(p, "rb") as f:
        return f.read()


def parse(name, data):
    """bytes -> (header, rows projected onto the schema columns). Tolerates a BOM, CRLF and blank rows."""
    recs = list(csv.reader(io.StringIO(data.decode("utf-8-sig"), newline="")))
    if not recs:
        return [], []
    header = [h.strip() for h in recs[0]]
    rows = []
    for rec in recs[1:]:
        if not any(c.strip() for c in rec):
            continue
        r = dict(zip(header, rec))
        rows.append({c: r.get(c, "") for c in schema.TABLES[name].cols})
    return header, rows


def read_table(d, name):
    data = read_bytes(d, name)
    return [] if data is None else parse(name, data)[1]


def write_table(d, name, rows, meta, stage_write=False):
    """stage_write=True (add/set/delete/rehash only) records the latest round number in meta.table_round[name];
    tool-internal writes (smoke, compile, verdict, review) must not, or the stale-round gate would trip on them."""
    data = serialize(name, rows)
    tmp = table_path(d, name) + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, table_path(d, name))
    meta["tables"][name] = sha(data)
    if stage_write:
        rounds = meta.get("rounds") or []
        meta.setdefault("table_round", {})[name] = rounds[-1]["n"] if rounds else 0
    save_meta(d, meta)


def file_sha(path):
    if not os.path.exists(path):
        return None
    with open(path, "rb") as f:
        return sha(f.read())


def tampered(d, meta):
    return [n for n in schema.TABLES if file_sha(table_path(d, n)) != meta["tables"].get(n)]


def assert_untampered(d, name, meta):
    if name in tampered(d, meta):
        raise StoreError(f"external-write: {name}.csv was changed outside chkgen.py; inspect it, then run "
                         f"`chkgen.py rehash {name} --dir={d} --reason=...` before writing again")
