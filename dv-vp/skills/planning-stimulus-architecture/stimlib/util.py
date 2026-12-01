"""Small parsing helpers shared by schema, lint and the renderers."""
import re


def split_top(s, sep=","):
    """Split s on sep at bracket depth 0 ({} [] ()); drop empty parts."""
    out, depth, cur = [], 0, []
    for ch in s:
        if ch in "{[(":
            depth += 1
        elif ch in "}])":
            depth -= 1
        if ch == sep and depth == 0:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    out.append("".join(cur))
    return [x.strip() for x in out if x.strip()]


def tokens(s):
    """Split a list cell ('a|b', 'a, b', 'a;b') into a set of tokens."""
    return {t for t in re.split(r"[|,;\s]+", s or "") if t}


def base_name(tok):
    """'agent[i]' -> 'agent'."""
    return re.sub(r"\[.*\]$", "", tok)


_SV_LIT = re.compile(r"^(?:\d+)?'[sS]?([hHdDbBoO])([0-9a-fA-F]+)$")


def parse_int(tok):
    """Decimal, 0x.., or SV sized/unsized literals ('hFF, 8'd3). None if symbolic."""
    t = tok.strip().replace("_", "")
    if re.fullmatch(r"-?\d+", t):
        return int(t)
    if re.fullmatch(r"0[xX][0-9a-fA-F]+", t):
        return int(t, 16)
    m = _SV_LIT.match(t)
    if m:
        base = {"h": 16, "d": 10, "b": 2, "o": 8}[m.group(1).lower()]
        try:
            return int(m.group(2), base)
        except ValueError:
            return None
    return None


def range_parts(s):
    """'[lo:hi]', '{v,[lo:hi],...}' or a single value -> [(kind, a, b, raw)]."""
    s = (s or "").strip()
    if not s:
        return []
    if s.startswith("{") and s.endswith("}"):
        items = split_top(s[1:-1])
    elif "|" in s:
        items = split_top(s, "|")
    else:
        items = [s]
    parts = []
    for it in items:
        m = re.fullmatch(r"\[\s*([^:\]]+?)\s*:\s*([^\]]+?)\s*\]", it)
        if m:
            a, b = parse_int(m.group(1)), parse_int(m.group(2))
            if a is not None and b is not None:
                a, b = min(a, b), max(a, b)
            parts.append(("span", a, b, it))
        else:
            parts.append(("val", parse_int(it), None, it))
    return parts


def includes_zero(s):
    """True/False when decidable; None when the range is empty or symbolic."""
    parts = range_parts(s)
    if not parts:
        return None
    symbolic = False
    for kind, a, b, _raw in parts:
        if a is None or (kind == "span" and b is None):
            symbolic = True
        elif (kind == "span" and a <= 0 <= b) or (kind == "val" and a == 0):
            return True
    return None if symbolic else False


def has_token(s, tok):
    return any(raw == tok for _k, _a, _b, raw in range_parts(s))


def in_range(v, s):
    """True/False when decidable; None when the range is empty or symbolic."""
    parts = range_parts(s)
    if not parts:
        return None
    for kind, a, b, _raw in parts:
        if a is None or (kind == "span" and b is None):
            return None
        if (kind == "span" and a <= v <= b) or (kind == "val" and a == v):
            return True
    return False
