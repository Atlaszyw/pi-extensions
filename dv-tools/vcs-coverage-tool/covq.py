#!/usr/bin/env python3
"""covq: facts from a VCS coverage database (simv.vdb) as TSV, via pynpi cov.

Every command prints a header row, then one row per item. covq reports what
the database says; it does not judge reachability.

Exit codes: 1 usage error, 2 not found (vdb, test, scope, id),
3 dependency unavailable (Verdi, npisys.init, cov.open).

Standard library + pynpi only, Python 3.6+ (Verdi's bundled Python).
"""
import argparse
import collections
import hashlib
import os
import re
import sys
import tempfile

EXIT_USAGE = 1
EXIT_NOT_FOUND = 2
EXIT_NO_DEP = 3
METRICS = ["line", "cond", "branch", "fsm", "tgl", "assert", "group"]
GETTERS = [("line", "line_metric_handle"), ("cond", "condition_metric_handle"),
           ("branch", "branch_metric_handle"), ("fsm", "fsm_metric_handle"),
           ("tgl", "toggle_metric_handle"), ("assert", "assert_metric_handle")]
ASSERT_TYPES = ("npiCovAssert", "npiCovCoverProperty", "npiCovCoverSequence")
# Depth (below the metric handle) of each metric's group layer: the block,
# branch, condition, signal, state machine or assertion; for covergroups
# (under the test's testbench metric) the coverpoint or cross.
GROUP_DEPTH = {"line": 1, "branch": 1, "cond": 1, "tgl": 1, "fsm": 1, "assert": 1, "group": 2}
ITEM_HEADER = ["id", "metric", "instance", "file", "line", "group", "item", "status", "count", "goal"]

Leaf = collections.namedtuple("Leaf", "id metric instance file line group item status count goal handle key")

_npi = None  # (cov, npisys) once imported and initialized


NOTES = []  # '# note: ...' lines queued for the next emitted table or error


def note(text):
    """Queue a '# note: ' line for the next table/error (deduplicated)."""
    line = "# note: " + text
    if line not in NOTES:
        NOTES.append(line)


def die(code, msg):
    for line in NOTES:
        sys.stderr.write(line.replace("\t", " ") + "\n")
    sys.stderr.write("covq: %s\n" % msg)
    sys.stderr.flush()
    sys.exit(code)


class Parser(argparse.ArgumentParser):
    """argparse exits 2 on a usage error; covq keeps 2 for 'not found'."""

    def error(self, message):
        self.print_usage(sys.stderr)
        die(EXIT_USAGE, message)


def user_path(p):
    """A path as the caller typed it, relative to the caller's cwd."""
    return os.path.join(os.environ.get("COVQ_CWD") or os.getcwd(), os.path.expanduser(p))


def parse_list(s):
    """'a,b' -> ['a', 'b']; '@file' -> the file's non-blank lines, stripped."""
    if s.startswith("@"):
        with open(user_path(s[1:]), encoding="utf-8") as fh:
            return [ln.strip() for ln in fh if ln.strip()]
    return [x.strip() for x in s.split(",") if x.strip()]


def npi():
    """pynpi (cov imported before npisys.init) with the C layer's stdout and
    stderr sent to /dev/null; Python keeps writing to the saved descriptors."""
    global _npi
    if _npi is None:
        null = os.open(os.devnull, os.O_WRONLY)
        os.dup2(null, 1)
        os.dup2(null, 2)
        try:
            from pynpi import cov, npisys
        except ImportError as ex:
            die(EXIT_NO_DEP, "cannot import pynpi (%s); run through the covq wrapper" % ex)
        if npisys.init([sys.argv[0]]) != 1:
            die(EXIT_NO_DEP, "npisys.init failed (license or VERDI_HOME?)")
        _npi = (cov, npisys)
    return _npi


def make_key(metric, instance, chain, file, line):
    """The semantic key of a coverage item: metric|instance|n1/../nk|file:line."""
    return "%s|%s|%s|%s:%s" % (metric, instance, "/".join(chain),
                               os.path.basename(file or ""), line if line and line > 0 else "-")


def make_id(key):
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]


def status_of(excluded, illegal, ignored, unreachable, coverable, covered):
    """First that holds: excluded (by an exclusion file), illegal, ignored
    (excluded by the model itself: ignore_bins, default bins), unreachable,
    uncoverable (not coverable), covered, uncovered."""
    if excluded:
        return "excluded"
    if illegal:
        return "illegal"
    if ignored:
        return "ignored"
    if unreachable:
        return "unreachable"
    if not coverable:
        return "uncoverable"
    return "covered" if covered else "uncovered"


def bin_name(name):
    """pynpi brackets an uncovered automatic bin: '[auto[1]]' -> 'auto[1]',
    '[hi|one]' -> 'hi|one'; covered, it drops the brackets. One name for both."""
    return name[1:-1] if len(name) > 1 and name[0] == "[" and name[-1] == "]" else name


def fmt_pct(covered, coverable):
    return "%.1f" % (100.0 * covered / coverable) if coverable else "-"


def assert_verdict(kind, attempts, success, vacuous, failure):
    """never_attempted / failed / vacuous_only / no_success / uncovered / ok.
    vacuous is None when the database records no vacuous count (VCS default)."""
    if not attempts:
        return "never_attempted"
    if failure:
        return "failed"
    if kind == "assert" and not success:
        return "vacuous_only" if vacuous else "no_success"
    if kind != "assert" and not success:
        return "uncovered"
    return "ok"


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


def delta(old_rows, new_rows):
    """[(id, change)] between two items tables (lists of dicts): newly_covered,
    lost, new_item, gone_item. Cross bins have no stable name once covered
    (pynpi calls every covered automatic bin 'auto'): an uncovered group item
    that disappears while its group remains counts as newly covered, and
    'auto' bins themselves are never reported as new or gone."""
    old = collections.OrderedDict((r["id"], r) for r in old_rows)
    new = collections.OrderedDict((r["id"], r) for r in new_rows)
    groups = set((r["metric"], r["instance"], r["group"]) for r in new_rows)

    def auto(r):
        return r["metric"] == "group" and r["item"] == "auto"

    out = []
    for i, r in new.items():
        o = old.get(i)
        if o is None:
            if not auto(r):
                out.append((i, "new_item"))
        elif o["status"] == "uncovered" and r["status"] == "covered":
            out.append((i, "newly_covered"))
        elif o["status"] == "covered" and r["status"] == "uncovered":
            out.append((i, "lost"))
    for i, o in old.items():
        if i in new or auto(o):
            continue
        if o["metric"] == "group" and o["status"] == "uncovered" and (o["metric"], o["instance"], o["group"]) in groups:
            out.append((i, "newly_covered"))
        else:
            out.append((i, "gone_item"))
    return out


def read_items(path):
    """Rows (dicts) of an items TSV; a file with another header is a usage error."""
    with open(user_path(path), encoding="utf-8") as fh:
        lines = [ln.rstrip("\n") for ln in fh if not ln.startswith("#")]
    if not lines or lines[0].split("\t") != ITEM_HEADER:
        die(EXIT_USAGE, "%s is not a covq items table (header: %s)" % (path, "\t".join(ITEM_HEADER)))
    return [dict(zip(ITEM_HEADER, ln.split("\t"))) for ln in lines[1:] if ln]


def cmd_delta(a):
    old, new = read_items(a.old), read_items(a.new)
    for path, rows in ((a.old, old), (a.new, new)):
        if rows and all(r["status"] == "uncovered" for r in rows):
            sys.stderr.write("covq: warning: %s holds only uncovered items (an items --holes table?); "
                             "a covered hole then reads as gone_item: compare full items tables "
                             "taken with the same --scope/--metric/--el\n" % path)
    rows = dict((r["id"], r) for r in old)
    rows.update((r["id"], r) for r in new)
    emit(["id", "change", "metric", "instance", "file", "line", "item"],
         ([i, ch] + [rows[i][k] for k in ("metric", "instance", "file", "line", "item")] for i, ch in delta(old, new)))


def _c(h, name, *args):
    """A pynpi property, or None when the call fails for this handle type."""
    try:
        return getattr(h, name)(*args)
    except Exception:  # noqa: BLE001 - pynpi raises assorted errors for unsupported properties
        return None


def _kids(h):
    k = _c(h, "child_handles")
    return k if isinstance(k, list) else []


def _flag(h, t, name):
    return _c(h, "has_status_" + name, t) == 1


def _loc(h, inherited):
    f, ln = _c(h, "file_name"), _c(h, "line_no")
    if f and isinstance(ln, int) and ln > 0:
        return str(f), ln
    return inherited


def _leaf_state(h, t, is_assert):
    """(status, count, goal) of a leaf for test t (rules: docs/covq-spike-notes.md)."""
    cb = _c(h, "coverable", t)
    cb = cb if isinstance(cb, int) else -1
    if is_assert:
        succ = [_c(b, "count", t) for b in _kids(h) if _c(b, "type") == "npiCovSuccessBin"]
        count = succ[0] if succ and isinstance(succ[0], int) and succ[0] >= 0 else 0
        covered, coverable = count > 0, True
    else:
        cv = _c(h, "covered", t)
        covered, coverable = isinstance(cv, int) and cv > 0, cb > 0
        n = _c(h, "count", t)
        count = n if isinstance(n, int) and n >= 0 else (1 if _flag(h, t, "covered") else 0)
    excluded = _flag(h, t, "excluded_at_report_time")
    ignored = not excluded and _flag(h, t, "excluded") and cb > 0
    status = status_of(excluded, _flag(h, t, "illegal"), ignored, _flag(h, t, "unreachable"), coverable, covered)
    g = _c(h, "count_goal", t)
    return status, count, g if isinstance(g, int) and g >= 0 else "-"


def _metric_leaves(metric, inst, h, t, chain, loc, group, out):
    depth = len(chain)
    for k in _kids(h):
        name = str(_c(k, "name"))
        typ = str(_c(k, "type"))
        if metric == "group" and typ.endswith("Bin"):
            name = bin_name(name)
        kchain = chain + [name]
        kloc = _loc(k, loc)
        kgroup = name if depth + 1 == GROUP_DEPTH[metric] else group
        is_assert = metric == "assert" and typ in ASSERT_TYPES
        if is_assert or (metric != "assert" and typ.endswith("Bin")):
            gi = GROUP_DEPTH[metric]
            item = "/".join(kchain[gi:])
            st, cnt, goal = _leaf_state(k, t, is_assert)
            out.append((make_key(metric, inst, kchain, kloc[0], kloc[1]), metric, inst, kloc[0], kloc[1],
                        kgroup, item, st, cnt, goal, k))
        elif metric != "assert" or depth == 0:
            _metric_leaves(metric, inst, k, t, kchain, kloc, kgroup, out)


def _in_scope(name, scopes):
    return not scopes or any(name == s or name.startswith(s + ".") for s in scopes)


def _instances(db, scopes):
    """Instance handles (pre-order), only the subtrees named by scopes when given."""
    roots = []
    if scopes:
        for s in scopes:
            h = _c(db, "handle_by_name", s)
            if not h or _c(h, "full_name") != s:
                die(EXIT_NOT_FOUND, "no instance %s in the vdb" % s)
            roots.append(h)
    else:
        roots = _c(db, "instance_handles") or []
    seen = set()
    stack = list(reversed(roots))
    while stack:
        h = stack.pop()
        fn = str(_c(h, "full_name"))
        if fn in seen:
            continue
        seen.add(fn)
        yield fn, h
        stack.extend(reversed(_c(h, "instance_handles") or []))


def scope_instances(db, e):
    """Instance full names an .el entry's scope covers: [scope] for an existing
    INSTANCE, [] for a missing one, every def_name()==scope instance for MODULE,
    or None (walk everything) for covergroup / no scope."""
    if e.scope_kind == "INSTANCE":
        h = _c(db, "handle_by_name", e.scope)
        return [e.scope] if h and str(_c(h, "full_name")) == e.scope else []
    if e.scope_kind == "MODULE":
        return [fn for fn, h in _instances(db, []) if str(_c(h, "def_name")) == e.scope]
    return None


def ref_line(t, leaf):
    """The non-// lines pynpi saves for leaf alone, or None when the leaf cannot
    be excluded on its own (some container line leaves)."""
    _c(t, "unload_exclusion")
    if _c(leaf.handle, "set_status_excluded", t, 1) != 1:
        return None
    fd, tmp = tempfile.mkstemp(suffix=".el")
    os.close(fd)
    try:
        if _c(t, "save_exclude_file", tmp, "w") != 1:
            return None
        with open(tmp, encoding="utf-8") as fh:
            return [ln.rstrip() for ln in fh if not ln.startswith("//")]
    finally:
        _c(t, "unload_exclusion")
        if os.path.exists(tmp):
            os.unlink(tmp)


def _el_drop_reason(db, t, e, instances):
    if e.checksum is None:
        return "no_checksum", None
    if instances == []:
        return ("no_instance" if e.scope_kind == "INSTANCE" else "no_module"), None
    if e.metric is None:
        return "unknown", None
    for lf in walk(db, t, instances, [e.metric]):
        ref = ref_line(t, lf)
        if not ref or not ref[0].startswith("CHECKSUM:"):
            continue
        q = el_quoted(ref[0])
        new = q[0] if q else None
        return ("stale_checksum", (e.checksum, new)) if new != e.checksum else ("no_item", None)
    return "no_item", None


def check_el(db, t, path):
    """(entries, dropped) for an .el file: each entry is loaded alone and counted
    against the vdb; dropped holds (ElEntry, code, detail) for the entries that
    exclude nothing."""
    with open(path, encoding="utf-8", errors="surrogateescape") as fh:
        header, entries = parse_el(fh.read())
    dropped = []
    for e in entries:
        _c(t, "unload_exclusion")
        fd, tmp = tempfile.mkstemp(suffix=".el")
        with os.fdopen(fd, "w", encoding="utf-8", errors="surrogateescape") as fh:
            fh.write(entry_el_text(header, e))
        try:
            _c(t, "load_exclude_file", tmp)
            instances = scope_instances(db, e)
            count = 0
            if instances != []:
                metrics = [e.metric] if e.metric else list(METRICS)
                count = sum(1 for lf in walk(db, t, instances, metrics) if lf.status == "excluded")
            if count == 0:
                dropped.append((e,) + _el_drop_reason(db, t, e, instances))
        finally:
            _c(t, "unload_exclusion")
            if os.path.exists(tmp):
                os.unlink(tmp)
    _c(t, "unload_exclusion")
    return entries, dropped


def merge(tests):
    """One test handle for the selection: the test itself, or the merge of
    all. merge_test rewrites its first argument: the originals are not used
    afterwards."""
    cov, _ = npi()
    t = tests[0]
    for o in tests[1:]:
        t = cov.merge_test(t, o)
    return t


def prepare(db, tests, els=(), vdb=""):
    """The one test handle the statuses are read from: the selected tests merged,
    with the exclusion files checked entry by entry (a '# note:' per entry that
    excludes nothing) and then loaded."""
    if not tests:
        die(EXIT_NOT_FOUND, "the vdb has no tests")
    t = merge(tests)
    for shown, path in els:
        entries, dropped = check_el(db, t, path)
        for line in el_notes(shown, vdb, len(entries), dropped):
            note(line)
    _c(t, "unload_exclusion")
    for shown, path in els:
        if _c(t, "load_exclude_file", path) != 1:
            die(EXIT_USAGE, "could not load exclusion file %s" % shown)
    return t


def assert_success(db, t, scopes):
    """{(instance, assertion name): success count} of test t."""
    out = {}
    for inst, h in _instances(db, scopes):
        am = _c(h, "assert_metric_handle")
        for a in _kids(am) if am else []:
            if str(_c(a, "type")) in ASSERT_TYPES:
                succ = [_c(b, "count", t) for b in _kids(a) if _c(b, "type") == "npiCovSuccessBin"]
                out[(inst, str(_c(a, "name")))] = succ[0] if succ and isinstance(succ[0], int) else 0
    return out


def walk(db, t, scopes, metrics):
    """Leaf items of test handle t (see prepare) in the scopes and metrics."""
    rows = []
    for inst, h in _instances(db, scopes):
        for m, getter in GETTERS:
            if m in metrics:
                mh = _c(h, getter)
                if mh:
                    _metric_leaves(m, inst, mh, t, [], (None, 0), None, rows)
    if "group" in metrics:
        # A module's covergroup is named <instance path>::<name> and follows its
        # instance; one in a package or class belongs to no instance and is
        # reported under every scope.
        insts = set(fn for fn, _ in _instances(db, [])) if scopes else set()
        tb = _c(t, "testbench_metric_handle")
        for cg in _kids(tb) if tb else []:
            name = str(_c(cg, "name"))
            inst = name.split("::")[0]
            if _in_scope(inst, scopes) or inst not in insts:
                tmp = []
                sub = _Single(cg)
                _metric_leaves("group", inst, sub, t, [], _loc(cg, (None, 0)), None, tmp)
                rows.extend(tmp)
    seen = {}
    for r in rows:
        key = r[0]
        n = seen.get(key, 0) + 1
        seen[key] = n
        if n > 1:
            key = "%s#%d" % (key, n)
        yield Leaf(make_id(key), r[1], r[2], r[3] or "", r[4] or "", r[5] or "", r[6], r[7], r[8], r[9], r[10], key)


class _Single(object):
    """A parent whose only child is h, so a covergroup enters the chain."""

    def __init__(self, h):
        self.h = h

    def child_handles(self):
        return [self.h]


def test_name(t):
    """'<vdb>/t_a' -> 't_a'."""
    return str(t.name()).split("/")[-1]


def open_db(vdb):
    path = user_path(vdb)
    if not os.path.isdir(path):
        die(EXIT_NOT_FOUND, "no such vdb directory: %s" % vdb)
    cov, _ = npi()
    db = cov.open(path)
    if not db:
        die(EXIT_NO_DEP, "cov.open could not open %s" % vdb)
    return db


def select_tests(db, names):
    """Test handles for names (all tests when names is empty), in the order given."""
    tests = db.test_handles() or []
    if not names:
        return tests
    by = dict((test_name(t), t) for t in tests)
    missing = [n for n in names if n not in by]
    if missing:
        die(EXIT_NOT_FOUND, "no test %s in the vdb; tests: %s"
            % (", ".join(missing), ", ".join(sorted(by)) or "(none)"))
    return [by[n] for n in names]


def emit(header, rows):
    w = sys.stdout.write
    for line in NOTES:
        w(line.replace("\t", " ") + "\n")
    w("\t".join(header) + "\n")
    for r in rows:
        w("\t".join(str(c) for c in r) + "\n")
    del NOTES[:]


# ---------------------------------------------------------------- commands


def cmd_tests(db, a):
    emit(["test"], ([test_name(t)] for t in db.test_handles() or []))


def _leaves(db, a):
    return walk(db, prepare(db, select_tests(db, a.test_names), a.els, a.vdb), a.scope, a.metrics)


def read_ids(path):
    """Ids from the first column of a TSV file (a header 'id' is skipped)."""
    with open(user_path(path), encoding="utf-8") as fh:
        ids = [ln.split("\t")[0].strip() for ln in fh if ln.strip() and not ln.startswith("#")]
    return [i for i in ids if i and i != "id"]


def hits(db, a):
    """[(leaf, [test names])] for every covered leaf. Assertion hits are read
    per test before the merge (covered_test_handles gives none for them);
    the other metrics ask the merged test. Covergroups are never walked per
    test before merge_test: that crashes pynpi."""
    tests = select_tests(db, a.test_names)
    names = [test_name(x) for x in tests]
    per_assert = {}
    if len(tests) > 1 and "assert" in a.metrics:
        for x, n in zip(tests, names):
            for k, cnt in assert_success(db, x, a.scope).items():
                if cnt > 0:
                    per_assert.setdefault(k, []).append(n)
    t = prepare(db, tests, a.els, a.vdb)
    out = []
    for lf in walk(db, t, a.scope, a.metrics):
        if lf.status != "covered":
            out.append((lf, []))
        elif len(tests) == 1:
            out.append((lf, names))
        elif lf.metric == "assert":
            out.append((lf, per_assert.get((lf.instance, lf.group), [])))
        else:
            cth = _c(lf.handle, "covered_test_handles", t) or []
            got = set(test_name(x.test_handle()) for x in cth)
            if got - set(names):
                die(EXIT_NO_DEP, "pynpi names covering tests outside the selection (%s) for %s"
                    % (", ".join(sorted(got - set(names))), lf.id))
            out.append((lf, [n for n in names if n in got]))
    return names, out


def cmd_hits(db, a):
    _, rows = hits(db, a)
    if a.ids:
        want = read_ids(a.ids)
        have = set(lf.id for lf, _ in rows)
        missing = [i for i in want if i not in have]
        if missing:
            die(EXIT_NOT_FOUND, "no item with id %s" % ", ".join(missing))
        keep = set(want)
        rows = [(lf, ts) for lf, ts in rows if lf.id in keep]
    emit(["id", "test"], ([lf.id, n] for lf, ts in rows for n in ts))


def read_reasons(path):
    """[(id, reason)] from a TSV whose header is exactly id<TAB>reason and whose
    rows have exactly those two fields; anything else (an items table, a
    missing header, an empty reason) is a usage error."""
    with open(user_path(path), encoding="utf-8") as fh:
        lines = [ln.rstrip("\n") for ln in fh]
    if not lines or lines[0] != "id\treason":
        die(EXIT_USAGE, "%s: the first line must be id<TAB>reason" % path)
    out = []
    for ln in lines[1:]:
        if not ln.strip():
            continue
        f = ln.split("\t")
        if len(f) != 2:
            die(EXIT_USAGE, "%s: a row needs exactly id<TAB>reason: %r" % (path, ln))
        if not f[1].strip():
            die(EXIT_USAGE, "no reason given for %s" % f[0])
        out.append((f[0].strip(), f[1].strip()))
    unconf = [i for i, r in out if unconfirmed(r)]
    if unconf:
        die(EXIT_USAGE, "reasons still marked UNCONFIRMED for %s: check each against the current RTL, then rewrite its reason" % ", ".join(unconf))
    return out


def cmd_exclude(db, a):
    """Exclude items in the flow's own exclusion file (never a project's):
    OUT.el is written only when it is new or covq wrote it (OUT.el.reasons.tsv
    exists), and --el may only name OUT.el itself, to append."""
    want = read_reasons(a.ids)
    out = os.path.realpath(user_path(a.out))
    side = out + ".reasons.tsv"
    if os.path.exists(out) and not os.path.exists(side):
        die(EXIT_USAGE, "%s exists and was not written by covq (no %s); give a new file" % (a.out, os.path.basename(side)))
    if any(os.path.realpath(p) != out for p in a.el_paths):
        die(EXIT_USAGE, "--el may only name the --out file itself")
    # the existing (covq-written) OUT is checked and then loaded first, so its
    # exclusions are kept; a stale OUT is refused rather than silently rewritten
    t = prepare(db, select_tests(db, a.test_names), [], a.vdb)
    if os.path.exists(out):
        entries, dropped = check_el(db, t, out)
        if dropped:
            for line in el_notes(a.out, a.vdb, len(entries), dropped):
                note(line)
            die(EXIT_USAGE, "%s has entries that exclude nothing in this vdb (above); rewriting it would drop them: run `covq remap VDB OUT`, then exclude into a new --out" % a.out)
        if _c(t, "load_exclude_file", out) != 1:
            die(EXIT_USAGE, "could not load exclusion file %s" % a.out)
    leaves = dict((lf.id, lf) for lf in walk(db, t, a.scope, a.metrics))
    missing = [i for i, _ in want if i not in leaves]
    if missing:
        die(EXIT_NOT_FOUND, "no item with id %s" % ", ".join(missing))
    covered = [i for i, _ in want if leaves[i].status == "covered"]
    if covered:
        die(EXIT_USAGE, "%s covered in the selected tests; only holes can be excluded" % ", ".join(covered))
    new = [i for i, _ in want if leaves[i].status != "excluded"]
    for i in new:
        if _c(leaves[i].handle, "set_status_excluded", t, 1) != 1:
            die(EXIT_NO_DEP, "pynpi could not exclude %s" % i)
    if _c(t, "save_exclude_file", out, "w") != 1:
        die(EXIT_NO_DEP, "pynpi could not write %s" % a.out)
    reasons = collections.OrderedDict()
    if os.path.exists(side):
        with open(side, encoding="utf-8") as fh:
            for ln in list(fh)[1:]:
                f = ln.rstrip("\n").split("\t")
                if len(f) >= 3:
                    reasons[f[0]] = (f[1], f[2])
    for i, r in want:
        reasons[i] = (leaves[i].key, r)
    tmp = side + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write("id\tkey\treason\n")
        for i, (k, r) in reasons.items():
            fh.write("%s\t%s\t%s\n" % (i, k, r))
    os.rename(tmp, side)
    emit(["excluded", str(len(new))], [])


REMAP_HEADER = ["el_line", "result", "id", "status", "metric", "instance", "file", "line", "entry", "reason"]


def remap_cells(e):
    """(entry, reason) table cells for a remap row: leading/trailing whitespace
    stripped from the entry, tabs become spaces in both, non-UTF-8 bytes made
    printable (a tab would shift the TSV columns)."""
    return (el_printable(e.text.strip().replace("\t", " ")),
            el_printable(e.annotation.replace("\t", " ")))


def _remap_ref_items(db, t, inst, metric):
    """[(leaf, key, last ref line)] for one (instance, metric); ref lines are
    generated here (they unload exclusions), so call after statuses are taken."""
    scopes = None if inst is None else [inst]
    out = []
    for lf in walk(db, t, scopes, [metric]):
        ref = ref_line(t, lf)
        if ref is None:
            continue
        _, ents = parse_el("\n".join(ref) + "\n")
        out.append((lf, ents[0].key if ents else None, ref[-1]))
    return out


def _remap_candidates(db, t, e, statuses, ref_cache):
    """[(instance, representative leaf, status)] candidate groups for one dropped
    entry: items whose ref-line key equals e.key, grouped by (instance, last ref
    line) so a MODULE entry's instances stay separate."""
    scopes = scope_instances(db, e)
    insts = scopes if (e.scope_kind == "MODULE" and scopes) else ([None] if scopes is None else scopes)
    groups = collections.OrderedDict()
    for inst in insts:
        key = (inst, e.metric)
        if key not in ref_cache:
            ref_cache[key] = _remap_ref_items(db, t, inst, e.metric)
        for lf, rkey, last in ref_cache[key]:
            if rkey == e.key:
                groups.setdefault((inst, last), []).append(lf)
    out = []
    for (inst, _last), leafs in groups.items():
        rep = next((lf for lf in leafs if statuses.get(lf.id) == "uncovered"), leafs[0])
        out.append((inst, rep, statuses.get(rep.id)))
    return out


def cmd_remap(db, a):
    """Match each waiver entry that excludes nothing to what it is now; --draft
    writes the matched ones as an id<TAB>reason file (UNCONFIRMED) for exclude."""
    shown = a.waiver
    waiver = user_path(a.waiver)
    if a.draft and os.path.exists(user_path(a.draft)):
        die(EXIT_USAGE, "%s exists; give a new file" % a.draft)
    if not os.path.isfile(waiver):
        die(EXIT_NOT_FOUND, "no such exclusion file: %s" % a.waiver)
    tests = select_tests(db, a.test_names)
    if not tests:
        die(EXIT_NOT_FOUND, "the vdb has no tests")
    t = merge(tests)
    entries, dropped = check_el(db, t, waiver)
    if _c(t, "load_exclude_file", waiver) != 1:
        die(EXIT_USAGE, "could not load exclusion file %s" % a.waiver)

    statuses = {}
    seen = set()
    for e, code, _ in dropped:
        if code in ("no_instance", "no_module") or e.key is None:
            continue
        scopes = scope_instances(db, e)
        skey = (tuple(scopes) if scopes is not None else None, e.metric)
        if skey in seen:
            continue
        seen.add(skey)
        for lf in walk(db, t, scopes, [e.metric]):
            statuses[lf.id] = lf.status

    ref_cache = {}
    rows = []
    draft = []
    module_paired = False
    for e, code, _ in dropped:
        entry, reason = remap_cells(e)
        if code in ("no_instance", "no_module"):
            rows.append([str(e.line), "no_scope", "-", "-", "-", "-", "-", "-", entry, reason])
            continue
        if e.key is None:
            rows.append([str(e.line), "unsupported", "-", "-", "-", "-", "-", "-", entry, reason])
            continue
        candidates = _remap_candidates(db, t, e, statuses, ref_cache)
        if e.scope_kind == "MODULE":
            by_inst = collections.OrderedDict()
            for inst, rep, status in candidates:
                by_inst.setdefault(inst, []).append((rep, status))
            for inst in scope_instances(db, e):
                cands = by_inst.get(inst, [])
                result = remap_result([status for _, status in cands])
                if cands:
                    module_paired = True
                    for rep, status in cands:
                        rows.append([str(e.line), result, rep.id, status, e.metric, rep.instance,
                                     rep.file, str(rep.line), entry, reason])
                        if result == "matched":
                            draft.append((rep.id, e))
                else:
                    rows.append([str(e.line), result, "-", "-", e.metric or "-", inst, "-", "-", entry, reason])
        else:
            result = remap_result([status for _, _, status in candidates])
            if candidates:
                for inst, rep, status in candidates:
                    rows.append([str(e.line), result, rep.id, status, e.metric, rep.instance,
                                 rep.file, str(rep.line), entry, reason])
                    if result == "matched":
                        draft.append((rep.id, e))
            else:
                rows.append([str(e.line), result, "-", "-", e.metric or "-", el_printable(e.scope), "-", "-", entry, reason])

    note("%s: %d of %d entries still apply" % (shown, len(entries) - len(dropped), len(entries)))
    if module_paired:
        note("MODULE entries are matched per instance: the draft excludes them per instance")
    dl = drop_lines(dropped)
    if dl:
        note("stale lines in %s, to drop once each is migrated or checked by hand: %s"
             % (shown, " ".join(str(n) for n in dl)))

    emit(REMAP_HEADER, rows)
    if a.draft:
        with open(user_path(a.draft), "w", encoding="utf-8") as fh:
            fh.write("id\treason\n")
            for i, e in draft:
                fh.write("%s\t%s\n" % (i, draft_reason(e, shown)))


ASSERT_KIND = {"npiCovAssert": "assert", "npiCovCoverProperty": "cover_property",
               "npiCovCoverSequence": "cover_sequence"}


def cmd_asserts(db, a):
    t = prepare(db, select_tests(db, a.test_names), a.els, a.vdb)

    def rows():
        for lf in walk(db, t, a.scope, ["assert"]):
            n = {}
            for b in _kids(lf.handle):
                c = _c(b, "count", t)
                n[str(_c(b, "type"))] = c if isinstance(c, int) and c >= 0 else 0
            kind = ASSERT_KIND.get(str(_c(lf.handle, "type")), "assert")
            vac = n.get("npiCovVacuousBin")
            att, suc, fail = n.get("npiCovAttemptBin", 0), n.get("npiCovSuccessBin", 0), n.get("npiCovFailureBin", 0)
            yield [lf.id, lf.instance, lf.group, kind, lf.file, lf.line, att, suc,
                   "-" if vac is None else vac, fail, assert_verdict(kind, att, suc, vac, fail)]

    emit(["id", "instance", "name", "kind", "file", "line", "attempts", "success", "vacuous", "failure", "verdict"], rows())


def cmd_grade(db, a):
    names, rows = hits(db, a)
    cov_n = dict((n, 0) for n in names)
    uniq = dict((n, 0) for n in names)
    for _, ts in rows:
        for n in ts:
            cov_n[n] += 1
        if len(ts) == 1:
            uniq[ts[0]] += 1
    order = sorted(names, key=lambda n: (-uniq[n], n))
    emit(["test", "covered", "unique"], ([n, cov_n[n], uniq[n]] for n in order))


def cmd_items(db, a):
    emit(ITEM_HEADER, (list(lf[:10]) for lf in _leaves(db, a) if not a.holes or lf.status == "uncovered"))


def _slang_db():
    """slang_db: beside covq in a flat tool directory, else in ../fsdb-tool."""
    here = os.path.dirname(os.path.abspath(__file__))
    for d in (here, os.path.join(here, "..", "fsdb-tool")):
        if os.path.isfile(os.path.join(d, "slang_db.py")):
            if d not in sys.path:
                sys.path.insert(0, d)
            import slang_db
            return slang_db
    die(EXIT_NO_DEP, "why needs slang_db.py (beside covq, or in ../fsdb-tool)")


def cmd_why(db, a):
    """Each hole: static (the design can never cover it here, with the
    reason), needs (what must happen to cover it), or '-'. --exclude-ids
    prints only the static ones as `exclude --ids` takes them."""
    S = _slang_db()
    holes = [lf for lf in _leaves(db, a) if lf.status == "uncovered"]
    daidir = user_path(a.daidir) if a.daidir else os.path.join(
        os.path.dirname(os.path.abspath(user_path(a.vdb))), "simv.daidir")
    tops = sorted(set(lf.instance.split(".")[0] for lf in holes if lf.instance))
    try:
        ix = S.load(daidir, tops)
    except S.SlangUnavailable as ex:
        die(EXIT_NO_DEP, "why needs slang's index of the design: %s" % ex)
    rows = []
    for lf in holes:
        verdict, reason = _why(ix, lf)
        rows.append([lf.id, lf.metric, verdict, reason.replace("\t", " ").replace("\n", " ") or "-"])
    if a.exclude_ids:
        emit(["id", "reason"], ([r[0], r[3]] for r in rows if r[2] == "static"))
    else:
        emit(["id", "metric", "verdict", "reason"], rows)


def _why(ix, lf):
    loc = "%s:%s" % (os.path.realpath(lf.file), lf.line) if lf.file else ""
    inst, m = lf.instance, lf.metric
    if m == "line":
        r = ix.unreachable(inst, loc)
        if r:
            return "static", r
        at = ix.condition_at(loc)
        conds = ix.conditions(loc) or (at[0] + [at[1]] if at else [])
        return ("needs", " && ".join(conds)) if conds else ("-", "")
    if m in ("branch", "cond"):
        # which arm the item is cannot be told, so the branch's own condition proves nothing;
        # only an unreachable statement around it does
        r = ix.unreachable(inst, loc, enclosing_only=True)
        if r:
            return "static", r
        at = ix.condition_at(loc)
        if at:
            own = ix.cond_value(inst, at[1])
            note = "" if own is None else " (%s is always %s here: only one arm runs)" % (at[1], "true" if own else "false")
            return "needs", "on %s%s%s" % (at[1], " when " + " && ".join(at[0]) if at[0] else "", note)
        conds = ix.conditions(loc)
        return ("needs", " && ".join(conds)) if conds else ("-", "")
    if m == "tgl":
        sig = "%s.%s" % (inst, lf.group)
        t = ix.tied(sig)
        if t:
            return "static", "%s is tied to %s" % (sig, t)
        data = [r for r in ix.own_drivers(sig) if r[0] == "data"]
        live = [r for r in data if (ix.proc(r[1]) or ("",))[0] not in ("initial", "init")]
        if live and all(ix.unreachable(inst, r[1]) for r in live):
            return "static", "%s only changes under conditions false here (%s)" % (sig, ix.unreachable(inst, live[0][1]))
        if not data and not ix.own_drivers(sig):
            return "needs", "the testbench must drive it (no driver in the design)"
        if live:
            shown = ["%s (%s)" % (r[2], os.path.basename(r[1])) for r in live[:3]]
            return "needs", "written by %s%s" % ("; ".join(shown), "; ..." if len(live) > 3 else "")
        return "-", ""
    if m == "fsm":
        return _why_fsm(ix, "%s.%s" % (inst, lf.group), lf.item)
    if m == "assert":
        asr = ix.assertion("%s.%s" % (inst, lf.group))
        if not asr:
            return "-", ""
        clk = asr["clock"]
        return "needs", "%s%s %s" % ("@(%s %s)" % (clk[0], clk[1].rsplit(".", 1)[-1]) if clk else "",
                                     " disable iff (%s)" % asr["disable"] if asr["disable"] else "",
                                     asr["property"])
    if m == "group":
        cp = ix.coverpoint(loc, lf.group)
        if not cp:
            return "-", "not indexed: a cross, or a covergroup in a class or package"
        vals = cp["bins"].get(lf.item)
        if vals is None:  # automatic bins: auto[1], auto_S_ERR
            mm = re.match(r"^auto(?:\[(.+)\]|_(.+))$", lf.item)
            vals = (mm.group(1) or mm.group(2)) if mm else lf.item
        return "needs", "coverpoint %s%s = %s @(%s)" % (cp["expr"], " iff (%s)" % cp["iff"] if cp["iff"] else "",
                                                       vals, cp["event"])
    return "-", ""


def _why_fsm(ix, reg, item):
    f = ix.fsm(reg)
    if not f:
        return "-", ""
    kind, _, what = item.partition("/")
    trans = f["trans"]
    reach, todo = set([f["reset"]]), [f["reset"]]
    while todo:
        x = todo.pop()
        for t in trans:
            if t[0] in (x, "default") and t[1] not in reach:
                reach.add(t[1])
                todo.append(t[1])
    closed = ix.fsm_closed(reg)
    if kind == "states":
        if closed and what not in reach:
            return "static", "state %s is not reachable from the reset state %s" % (what, f["reset"])
        into = ["%s -> %s%s" % (t[0], t[1], " when " + t[2] if t[2] else "") for t in trans if t[1] == what]
        return ("needs", "; ".join(into)) if into else ("-", "")
    if kind == "transitions":
        frm, _, to = what.partition("->")
        if closed and frm not in reach:
            return "static", "state %s is not reachable from the reset state %s" % (frm, f["reset"])
        hit = [t for t in trans if t[0] == frm and t[1] == to]
        if hit:
            return "needs", "in %s: %s" % (frm, hit[0][2] or "always taken")
        if to == f["reset"]:
            return "needs", "a reset while in %s" % frm
    return "-", ""


def cmd_summary(db, a):
    n = dict((m, [0, 0]) for m in a.metrics)
    for lf in _leaves(db, a):
        if lf.status in ("covered", "uncovered"):
            n[lf.metric][1] += 1
            if lf.status == "covered":
                n[lf.metric][0] += 1
    emit(["metric", "covered", "coverable", "pct"],
         ([m, n[m][0], n[m][1], fmt_pct(n[m][0], n[m][1])] for m in METRICS if m in n))


def filters():
    """The filter options shared by the database commands."""
    p = argparse.ArgumentParser(add_help=False)
    p.add_argument("--tests", default=None, help="comma list or @file; default all tests")
    p.add_argument("--el", action="append", default=[], help="exclusion file to load first (repeatable)")
    p.add_argument("--scope", action="append", default=[], help="instance subtree (repeatable)")
    p.add_argument("--metric", default="", help="comma list of " + ",".join(METRICS))
    return p


def build_parser():
    p = Parser(prog="covq", description=__doc__.split("\n\n")[0],
               formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", parser_class=Parser)
    sp = sub.add_parser("tests", help="the tests in a vdb")
    sp.add_argument("vdb")
    flt = filters()
    sp = sub.add_parser("items", parents=[flt], help="coverage items (leaf bins) with stable ids")
    sp.add_argument("vdb")
    sp.add_argument("--holes", action="store_true", help="only uncovered items")
    sp = sub.add_parser("summary", parents=[flt], help="covered/coverable per metric")
    sp.add_argument("vdb")
    sp = sub.add_parser("hits", parents=[flt], help="which tests covered each covered item")
    sp.add_argument("vdb")
    sp.add_argument("--ids", help="only these ids (first column of a TSV file)")
    sp = sub.add_parser("grade", parents=[flt], help="per test: items covered, items only it covers")
    sp.add_argument("vdb")
    sp = sub.add_parser("asserts", parents=[flt], help="per assertion: attempts, successes, verdict")
    sp.add_argument("vdb")
    sp = sub.add_parser("exclude", parents=[flt], help="exclude holes into an exclusion file covq writes and keeps")
    sp.add_argument("vdb")
    sp.add_argument("--ids", required=True, help="TSV: id<TAB>reason")
    sp.add_argument("--out", required=True, help="the exclusion file covq writes (new, or one it wrote before)")
    sp = sub.add_parser("why", parents=[flt], help="each hole: unreachable by design (static, why) or what it needs")
    sp.add_argument("vdb")
    sp.add_argument("--daidir", help="simv.daidir of the compile (default: beside the vdb)")
    sp.add_argument("--exclude-ids", dest="exclude_ids", action="store_true",
                    help="only the static holes, as id<TAB>reason for exclude --ids")
    sp = sub.add_parser("remap", help="match a waiver's stale entries to what they are now")
    sp.add_argument("vdb")
    sp.add_argument("waiver")
    sp.add_argument("--tests", default=None, help="comma list or @file; default all tests")
    sp.add_argument("--draft", help="write matched rows as id<TAB>reason for exclude")
    sp = sub.add_parser("delta", help="status changes between two items tables (no Verdi needed)")
    sp.add_argument("old")
    sp.add_argument("new")
    return p


def check_filters(a):
    """Parsed lists for the filter options; unknown metric names are a usage error."""
    if hasattr(a, "metric"):
        a.metrics = parse_list(a.metric) if a.metric else list(METRICS)
        bad = [m for m in a.metrics if m not in METRICS]
        if bad:
            die(EXIT_USAGE, "unknown metric %s (use %s)" % (", ".join(bad), ",".join(METRICS)))
    if hasattr(a, "tests"):
        a.test_names = []
        if a.tests is not None:
            for n in parse_list(a.tests):
                if n not in a.test_names:
                    a.test_names.append(n)
            if not a.test_names:
                die(EXIT_USAGE, "--tests %s names no test" % a.tests)
    if hasattr(a, "el"):
        a.el_paths = []
        a.els = []
        for el in a.el:
            path = user_path(el)
            if not os.path.isfile(path):
                die(EXIT_NOT_FOUND, "no such exclusion file: %s" % el)
            a.el_paths.append(path)
            a.els.append((el, path))


DB_COMMANDS = {"tests": cmd_tests, "items": cmd_items, "summary": cmd_summary,
               "hits": cmd_hits, "grade": cmd_grade, "asserts": cmd_asserts, "exclude": cmd_exclude,
               "why": cmd_why,
               "remap": cmd_remap}


class _NoGuard(object):
    def __enter__(self):
        return self

    def __exit__(self, typ, val, tb):
        return False


def run(argv, guard=_NoGuard):
    """One command on the current sys.stdout/sys.stderr; 0, or SystemExit
    (die, argparse). The NPI session stays up: main() ends it, fsdbq's
    background server keeps it for the next command. guard() wraps opening and
    closing the vdb (the server's block that defers a cancel)."""
    del NOTES[:]
    a = build_parser().parse_args(argv)
    if not a.cmd:
        build_parser().print_usage(sys.stderr)
        die(EXIT_USAGE, "give a command")
    if a.cmd == "delta":
        cmd_delta(a)
        return 0
    check_filters(a)
    with guard():
        db = open_db(a.vdb)
    try:
        DB_COMMANDS[a.cmd](db, a)
    finally:
        sys.stdout.flush()
        with guard():
            db.close()
    return 0


def main(argv):
    sys.stdout = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    sys.stderr = os.fdopen(os.dup(2), "w", buffering=1, encoding="utf-8")
    try:
        return run(argv)
    finally:
        if _npi is not None:
            _npi[1].end()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
