"""Small helpers shared by the store, commands and later gates."""
import hashlib
import re

SEM_COLS = ("Spec_Quote", "Property", "Preconditions", "Switches", "Threshold")


def sem_hash(row):
    """16 hex digits over the semantic columns; any change of meaning changes the hash."""
    data = "\x1f".join(row.get(c, "") for c in SEM_COLS)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()[:16]


_PENDING = re.compile(r"^\s*-\s*\[([^\]\s]+)\]\s*(.*?)\s*$")


def parse_pending(text):
    """'- [CHK_X_001] §5 — problem' lines -> {chk_id: [problem, ...]}."""
    out = {}
    for line in text.splitlines():
        m = _PENDING.match(line)
        if m:
            out.setdefault(m.group(1), []).append(m.group(2))
    return out


def map_keys(cell):
    """Map_Keys cell -> concept names. The separator is ';' only; spaces inside a concept are kept."""
    return [k.strip() for k in cell.split(";") if k.strip()]
