"""Section parsing, related-section lookup, quote check and rule ids for the registered docs."""
import os
import re
import unicodedata
from collections import namedtuple

Section = namedtuple("Section", "doc sid title level text line leaf")

NUMBERED = re.compile(r"^(#{1,4})\s+(?:§\s*)?(\d+(?:\.\d+)*)\s*[.、．]?\s*(.+)$")
PLAIN = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
_NUM = r"\d+(?:\.\d+)*"
CN_REF = re.compile(rf"第\s*({_NUM}(?:\s*[、,，和及与]\s*{_NUM})*)\s*节")
SIGN_REF = re.compile(rf"§\s*({_NUM})")


def _nfkc(s):
    return unicodedata.normalize("NFKC", s)


def norm(s):
    """Comparison form: NFKC, markup characters and all whitespace removed."""
    return re.sub(r"[*`|\s]", "", _nfkc(s))


def read_text(path):
    with open(path, encoding="utf-8-sig") as f:
        return f.read()


def load_sections(path):
    lines = read_text(path).splitlines()
    heads = []  # (index, level, sid, title)
    in_fence = False
    for i, raw in enumerate(lines):
        if FENCE.match(raw):
            in_fence = not in_fence
            continue
        if in_fence or not raw.startswith("#"):
            continue
        line = _nfkc(raw).strip()
        m = NUMBERED.match(line)
        if m:
            heads.append((i, len(m.group(1)), "§" + m.group(2), m.group(3).strip()))
            continue
        m = PLAIN.match(line)
        if m:
            heads.append((i, len(m.group(1)), "§H:" + m.group(2), m.group(2)))
    out = []
    for k, (i, level, sid, title) in enumerate(heads):
        end = heads[k + 1][0] if k + 1 < len(heads) else len(lines)
        text = "\n".join(lines[i + 1:end]).strip("\n")
        leaf = not (sid[1:2].isdigit() and any(h[2].startswith(sid + ".") for h in heads[k + 1:]))
        out.append(Section(path, sid, title, level, text, i + 1, leaf))
    return out


def _docs(meta, roles=None):
    return [d for d in meta["docs"] if roles is None or d["role"] in roles]


def _all(meta):
    """[(doc dict, [Section])] in registration order."""
    return [(d, load_sections(d["path"])) for d in meta["docs"]]


MIN_QUOTE = 6  # a shorter piece (e.g. "||", "**") proves nothing


def quote_found(meta, quote):
    """Pieces of the quote (split on ' || ') that appear in none of the registered docs."""
    texts = [norm(read_text(d["path"])) for d in meta["docs"]]
    missing = []
    if not any(x.strip() for x in quote.split(" || ")):
        return [quote]
    for piece in quote.split(" || "):
        piece = piece.strip()
        if piece and (len(norm(piece)) < MIN_QUOTE or not any(norm(piece) in t for t in texts)):
            missing.append(piece)
    return missing


SPEC_SID = re.compile(r"^\s*(§\d+(?:\.\d+)*)")


def spec_sid(spec_ref):
    """'§2 D1' -> '§2'; None when Spec_Ref does not start with a section number."""
    m = SPEC_SID.match(spec_ref or "")
    return m.group(1) if m else None


def _subtree(path, sid):
    """0-based [start, end) line range of section sid and its subsections in path, or None."""
    secs = load_sections(path)
    k = next((i for i, s in enumerate(secs) if s.sid == sid), None)
    if k is None:
        return None
    top = secs[k].level
    end = next((s.line - 1 for s in secs[k + 1:] if s.level <= top and not s.sid.startswith(sid + ".")), None)
    return secs[k].line - 1, end if end is not None else len(read_text(path).splitlines())


def _pieces(quote):
    return [p.strip() for p in quote.split(" || ") if p.strip()]


def quote_outside(meta, quote, sid):
    """Every piece of the quote occurs in the registered docs outside section sid (and its subsections) of the
    doc that holds sid. A sid that is in no registered doc excludes nothing."""
    hit = find_target(meta, sid) if sid else None
    hays = []
    for d in meta["docs"]:
        lines = read_text(d["path"]).splitlines()
        rng = _subtree(d["path"], sid) if hit and d["path"] == hit[0]["path"] else None
        if rng:
            lines = lines[:rng[0]] + lines[rng[1]:]
        hays.append(norm("\n".join(lines)))
    ps = _pieces(quote)
    return bool(ps) and all(any(norm(p) in h for h in hays) for p in ps)


def quote_inside(meta, quote, sids):
    """Every piece of the quote occurs inside one of the sections the refs sids name (every registered doc's
    section with that number, or <doc>:<sid>; subsections and heading lines included)."""
    ps = _pieces(quote)
    for ref in sids:
        for d, s in find_targets(meta, ref):
            rng = _subtree(d["path"], s.sid)
            hay = norm("\n".join(read_text(d["path"]).splitlines()[rng[0]:rng[1]]))
            if ps and all(norm(p) in hay for p in ps):
                return True
    return False


def _top(sid):
    m = re.match(r"§(\d+)", sid)
    return int(m.group(1)) if m else None


def _mentions(sec, n):
    text = _nfkc(sec.title + "\n" + sec.text)
    for m in CN_REF.finditer(text):
        if any(int(x.split(".")[0]) == n for x in re.findall(_NUM, m.group(1))):
            return True
    return any(int(m.group(1).split(".")[0]) == n for m in SIGN_REF.finditer(text))


def parse_ref(meta, ref):
    """'§2', '2', 'RULINGS.md:§1' or 'RULINGS.md:1' -> (doc paths to search, sid). A prefix before the first ':'
    counts as a document only when it names a registered doc (basename or path), so '§H:title' stays a sid."""
    ref = (ref or "").strip()
    paths = [d["path"] for d in meta["docs"]]
    head, colon, tail = ref.partition(":")
    if colon:
        named = [x for x in paths if head.strip() in (x, doc_name(x))]
        if named:
            paths, ref = named, tail.strip()
    if ref[:1].isdigit():
        ref = "§" + ref
    return paths, ref


def find_targets(meta, ref):
    """Every registered doc's section matching ref (see parse_ref), in registration order -> [(doc dict, Section)]."""
    paths, sid = parse_ref(meta, ref)
    return [(d, s) for d, secs in _all(meta) if d["path"] in paths for s in secs if s.sid == sid]


def find_target(meta, sid):
    """First registered doc (in registration order) holding sid -> (doc dict, Section) or None."""
    hits = find_targets(meta, sid)
    return hits[0] if hits else None


def related_to(meta, anchors):
    """Sections related to the anchor Sections: later in an anchor's doc, or in any other doc, and mentioning the
    anchors' top-level number; plus the global sections. Anchors themselves are left out; highest doc prio first."""
    n = _top(anchors[0].sid) if anchors else None
    first = {}
    for a in anchors:
        first.setdefault(a.doc, a)
    own = {(a.doc, a.sid, a.line) for a in anchors}
    globs = set(meta.get("global", []))
    found = []
    for d, secs in _all(meta):
        for s in secs:
            if (s.doc, s.sid, s.line) in own:
                continue
            mentioned = False
            if n is not None:
                h = first.get(s.doc)
                if h is not None:
                    mentioned = s.line > h.line and _top(s.sid) != n and _mentions(s, n)
                else:
                    mentioned = _mentions(s, n)
            if s.sid in globs or mentioned:
                found.append((d["prio"], s))
    found.sort(key=lambda t: -t[0])  # stable: registration then file order within a prio
    return [s for _, s in found]


def related(meta, ref):
    """related_to the sections ref names (all registered docs' sections with that sid, or one doc's)."""
    return related_to(meta, [s for _, s in find_targets(meta, ref)])


def rule_ids(meta):
    rx = meta.get("rule_id_regex") or ""
    if not rx:
        return {}
    pat = re.compile(rx)
    out = {}
    for d in _docs(meta, ("spec",)):
        for s in load_sections(d["path"]):
            for m in pat.finditer(_nfkc(s.text)):
                sids = out.setdefault(m.group(0), [])
                if s.sid not in sids:
                    sids.append(s.sid)
    return out


def batch_sections(meta, max_chars=6000):
    """Leaf sections of the spec docs, in order, packed into batches of at most max_chars -> [[Section]]."""
    out, cur, size = [], [], 0
    for d in _docs(meta, ("spec",)):
        for s in load_sections(d["path"]):
            if not s.leaf or not s.text.strip():
                continue
            n = len(s.text)
            if cur and size + n > max_chars:
                out.append(cur)
                cur, size = [], 0
            cur.append(s)
            size += n
    if cur:
        out.append(cur)
    return out


def batches(meta, max_chars=6000):
    """batch_sections as lists of section ids."""
    return [[s.sid for s in b] for b in batch_sections(meta, max_chars)]


def doc_name(path):
    return os.path.basename(path)


def show_text(meta, ref):
    """What `sections --show <ref>` prints: every matching section (each registered doc's section with that number,
    or only <doc>:<sid>), then the related sections. None when nothing matches."""
    hits = [s for _, s in find_targets(meta, ref)]
    if not hits:
        return None
    return "\n".join(f"=== {doc_name(s.doc)} {s.sid} {s.title} ===\n{s.text}\n" for s in hits + related_to(meta, hits))
