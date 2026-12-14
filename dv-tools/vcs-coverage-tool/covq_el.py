"""covq's exclusion (.el) files: parsing, matching keys, and the remap result and notes. Pure Python, no pynpi."""

import collections
import re

EL_METRIC = {"Block": "line", "Branch": "branch", "Condition": "cond", "Toggle": "tgl",
             "Fsm": "fsm", "State": "fsm", "Transition": "fsm", "Assert": "assert",
             "coveritem": "group", "bins": "group"}

ElEntry = collections.namedtuple(
    "ElEntry", "line checksum scope_kind scope context text kind metric annotation key")

_QUOTED_RE = re.compile(r'"([^"]*)"')


def el_quoted(s):
    """The contents of each "..." in one line."""
    return _QUOTED_RE.findall(s)


def el_printable(s):
    """The file text made safe for output: bytes that are not valid UTF-8 (read
    back via surrogateescape) become U+FFFD instead of crashing the writer."""
    return s.encode("utf-8", "surrogateescape").decode("utf-8", "replace")


def _el_kind(line):
    words = line.split()
    return words[0] if words else ""


def _next_non_annotation_kind(items, start, n):
    """Kind of the first line at/after start that is not an ANNOTATION: line;
    Verdi writes an ANNOTATION: directly before the item it annotates, so it can
    sit between an Fsm/coveritem header and its child."""
    for m in range(start, n):
        k = _el_kind(items[m][1])
        if k != "ANNOTATION:":
            return k
    return None


def _el_key(kind, text, scope, fsm_header, coveritem_header):
    """The matching key of an .el entry, or None for kinds whose key is
    decided later (Condition/Assert) or whose line is malformed."""
    if kind == "Block":
        q = el_quoted(text)
        return ("line", q[1]) if len(q) >= 2 else None
    if kind == "Branch":
        q = el_quoted(text)
        return ("branch", q[1], q[-1]) if len(q) >= 3 else None
    if kind == "Toggle":
        w = text.split()
        if len(w) < 3:
            return None
        bit = w[3] if len(w) > 3 and w[3].startswith("[") and w[3].endswith("]") else ""
        return ("tgl", w[1], w[2], bit)
    if kind in ("State", "Transition"):
        if fsm_header is None:
            return None
        w = text.split()
        if len(w) < 2 or len(fsm_header.split()) < 2:
            return None
        return ("fsm", fsm_header.split()[1], kind, w[1])
    if kind == "Fsm":
        w = text.split()
        return ("fsm", w[1], "", "") if len(w) > 1 else None
    if kind == "bins":
        if coveritem_header is None:
            return None
        q = el_quoted(coveritem_header)
        name = q[0] if q else ""
        rest = re.match(r"\s*bins\b(.*)$", text).group(1).strip()
        return ("group", scope, name, rest)
    if kind == "coveritem":
        q = el_quoted(text)
        return ("group", scope, q[0] if q else "", "")
    if kind == "Condition":
        q = el_quoted(text)
        if len(q) >= 2:
            expr = q[1].split()[:-2]
            return ("cond", " ".join(expr)) if expr else None
        return None
    if kind == "Assert":
        w = text.split()
        q = el_quoted(text)
        return ("assert", w[1], q[0]) if len(w) >= 2 and q else None
    return None


def parse_el(text):
    """Split a VCS/URG .el exclusion file into (header, [ElEntry]).

    header is the leading // comment lines, each ending with \\n. Each ElEntry
    is one excluded object; its context holds the raw lines (checksum, scope,
    Fsm/coveritem header, annotation) to write before it when the entry is
    loaded alone. Trailing whitespace and \\r are stripped from every stored
    line; leading indentation is kept."""
    lines = text.lstrip("\ufeff").split("\n")
    i = 0
    while i < len(lines) and lines[i].startswith("//"):
        i += 1
    header = "".join(ln.rstrip() + "\n" for ln in lines[:i])

    items = []
    for j in range(i, len(lines)):
        ln = lines[j].rstrip()
        if ln:
            items.append((j + 1, ln))

    entries = []
    scope_kind = None
    scope = ""
    checksum_line = None
    scope_checksum = None
    scope_line = None
    fsm_header = None
    coveritem_header = None
    annotation_line = None

    n = len(items)
    for k in range(n):
        lineno, line = items[k]
        kind = _el_kind(line)

        if kind == "CHECKSUM:":
            continue

        if kind in ("INSTANCE:", "MODULE:", "covergroup"):
            prev = items[k - 1][1] if k > 0 else None
            if prev is not None and prev.startswith("CHECKSUM:"):
                checksum_line = prev
                q = el_quoted(prev)
                scope_checksum = q[0] if q else None
            else:
                checksum_line = None
                scope_checksum = None
            rest = line.split(None, 1)
            scope = rest[1] if len(rest) > 1 else ""
            if kind == "INSTANCE:":
                scope_kind = "INSTANCE"
            elif kind == "MODULE:":
                scope_kind = "MODULE"
            else:
                scope_kind = "covergroup"
            scope_line = line
            fsm_header = None
            coveritem_header = None
            continue

        if kind == "ANNOTATION:":
            annotation_line = line
            continue

        if kind == "Fsm":
            if _next_non_annotation_kind(items, k + 1, n) in ("State", "Transition"):
                fsm_header = line
                coveritem_header = None
                continue
            fsm_header = None
            coveritem_header = None

        if kind == "coveritem":
            if _next_non_annotation_kind(items, k + 1, n) == "bins":
                coveritem_header = line
                fsm_header = None
                continue
            coveritem_header = None
            fsm_header = None

        key = _el_key(kind, line, scope, fsm_header, coveritem_header)
        header_for_kind = None
        if kind in ("State", "Transition"):
            header_for_kind = fsm_header
        elif kind == "bins":
            header_for_kind = coveritem_header
        context = tuple(x for x in (checksum_line, scope_line, header_for_kind, annotation_line) if x is not None)
        entries.append(ElEntry(
            line=lineno,
            checksum=scope_checksum,
            scope_kind=scope_kind,
            scope=scope,
            context=context,
            text=line,
            kind=kind,
            metric=EL_METRIC.get(kind),
            annotation=el_quoted(annotation_line)[0] if annotation_line else "",
            key=key,
        ))
        annotation_line = None

    return header, entries


def entry_el_text(header, e):
    """The text that loads entry e alone: the file header plus the context
    lines (checksum, scope, Fsm/coveritem header, annotation) and the entry."""
    return header + "\n".join(e.context + (e.text,)) + "\n"


DROP_REASONS = {
    "no_checksum": "no CHECKSUM line: pynpi ignores such entries, URG still applies them",
    "no_instance": "no instance {scope} in the vdb",
    "no_module": "no instance of module {scope} in the vdb",
    "stale_checksum": "CHECKSUM stale (file {old}, design {new}): RTL changed since the waiver was written",
    "no_item": "CHECKSUM matches but the item no longer exists",
    "unknown": "covq does not recognize this entry; pynpi applied nothing for it",
}


def _drop_reason(code, e, detail):
    if code == "stale_checksum":
        return DROP_REASONS[code].format(old=detail[0], new=detail[1])
    if code in ("no_instance", "no_module"):
        return DROP_REASONS[code].format(scope=el_printable(e.scope))
    return DROP_REASONS[code]


def el_notes(shown, vdb, n_entries, dropped):
    """Note bodies (no '# note: ' prefix) for the .el entries that excluded
    nothing; dropped holds (ElEntry, code, detail), detail is (old, new) for
    stale_checksum and None otherwise."""
    if not dropped:
        return []
    out = []
    for e, code, detail in dropped[:20]:
        scope_part = "(%s %s)" % (e.scope_kind, el_printable(e.scope)) if e.scope_kind is not None else "(no scope)"
        out.append("%s:%s excluded nothing: %s %s: %s"
                   % (shown, e.line, el_printable(e.text.strip()), scope_part, _drop_reason(code, e, detail)))
    if len(dropped) > 20:
        counts = collections.OrderedDict()
        for _, code, _ in dropped[20:]:
            counts[code] = counts.get(code, 0) + 1
        parts = ", ".join("%s x%d" % (code, cnt) for code, cnt in sorted(counts.items(), key=lambda kv: -kv[1]))
        out.append("%s: ... and %d more: %s" % (shown, len(dropped) - 20, parts))
    k = len(dropped)
    if k == n_entries:
        codes = [code for _, code, _ in dropped]
        most = collections.Counter(codes).most_common(1)[0][0]
        first = next((e, d) for e, c, d in dropped if c == most)
        out.append("%s: none of its %d entries excluded anything (mostly: %s)"
                   % (shown, n_entries, _drop_reason(most, first[0], first[1])))
    else:
        out.append("%s: %d of %d entries excluded nothing; `covq remap %s %s` shows what they map to now"
                   % (shown, k, n_entries, vdb, shown))
    return out


def remap_result(statuses):
    """The remap verdict for a (deduplicated) list of candidate statuses:
    gone, matched, now_covered, already_excluded, not_a_hole, ambiguous,
    no_hole."""
    if not statuses:
        return "gone"
    if len(statuses) == 1:
        s = statuses[0]
        return {"uncovered": "matched", "covered": "now_covered",
                "excluded": "already_excluded"}.get(s, "not_a_hole")
    return "ambiguous" if "uncovered" in statuses else "no_hole"


def draft_reason(e, shown):
    """The UNCONFIRMED reason draft for a remapped entry: its annotation, or a
    migrated-from fallback; tabs become spaces and non-UTF-8 bytes are made
    printable."""
    text = e.annotation or "migrated from %s:%d (%s)" % (shown, e.line, e.text.strip())
    return "UNCONFIRMED: " + el_printable(text.replace("\t", " "))


def unconfirmed(reason):
    """True when a reason still carries the UNCONFIRMED: draft marker."""
    return reason.strip().lower().startswith("unconfirmed:")


def drop_lines(dropped):
    """Line numbers of the dropped entries whose code needs remapping (not
    no_checksum/unknown), ascending."""
    return sorted(e.line for e, code, _ in dropped
                  if code in ("stale_checksum", "no_item", "no_instance", "no_module"))
