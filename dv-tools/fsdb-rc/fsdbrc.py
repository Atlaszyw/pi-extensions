#!/usr/bin/env python3
"""fsdbrc -- write a Verdi signal.rc from fsdbq's text output.

Reads fsdbq value / sample / changes output (--seen: tee'd, or saved by the
dv-tools MCP tools): its '# fsdb' line gives the FSDB path, time scale and
dump range, a '# at ... clk C' line the clock; its tables say which names
exist and how wide they are. It shows the groups you name (--group) under
CLK_RST, the markers (the first error, the divergence) and the notes. It
reads no log or timeline, never opens the FSDB or KDB, takes no license
and starts no process.

stdout: key/value lines (rc, fsdb, groups, signals, markers, notes,
unverified), '# note:' lines before them. Exit codes: 0 ok, 1 an input or
option problem (stderr says what to fix; a try: line is the corrected
command), 4 internal failure. Python 3.6, standard library only.
"""

import argparse
import collections
import difflib
import json
import os
import re
import sys

EXIT_OK, EXIT_USAGE, EXIT_ENV = 0, 1, 4
USAGE = (
    "fsdbrc --seen FILE [--seen FILE2]... [--clk C] [--rst SIG] "
    "[--group NAME=s1,s2]... [--story NAME]... [--marker T:LABEL]... [--note WHERE TEXT]... "
    "[--note-file FILE]... [--sort-notes] [--view T1..T2] [--no-at-view] [--cursor T] "
    "[--max-markers N] [--marker-color LABEL=COLOR]... [--marker-style LABEL=STYLE]... "
    "[--wave-px N] [--max-height N] "
    "[--color COLOR=s1,s2]... -o OUT"
)
UNITS_FS = {"fs": 1, "ps": 10**3, "ns": 10**6, "us": 10**9, "ms": 10**12, "s": 10**15}


class RcError(Exception):
    """An input or option fsdbrc cannot use as given (exit 1)."""

    def __init__(self, msg, near=(), usage=False, tries=(), fix=None):
        Exception.__init__(self, msg)
        self.msg = msg
        self.near = list(near)
        self.usage = usage
        self.tries = list(tries)
        self.fix = fix  # (argv word, replacement or [replacements]): try: lines of the caller's command
        self.bare = None  # a time given without a unit (parse_time): the callers build the try: lines


_NOTES = []


def note(text):
    line = "# note: " + text.replace("\t", " ")
    if line not in _NOTES:
        _NOTES.append(line)


def prog():
    return os.environ.get("FSDBRC_PROG") or "fsdbrc"


_SAFE = re.compile(r"^[A-Za-z0-9_./@:=,+%-]+$")


def shell_quote(s):
    """s as one bash word, quoted as lightly as possible (as fsdbq does)."""
    if s and _SAFE.match(s):
        return s
    if "'" not in s:
        return "'%s'" % s
    if not re.search(r"[\"$`\\!]", s):
        return '"%s"' % s
    return "'" + s.replace("'", "'\"'\"'") + "'"


def command(words):
    return " ".join([prog()] + [shell_quote(w) for w in words])


def format_error(err, argv=()):
    lines = ["fsdbrc: error: %s" % err.msg]
    if err.near:
        lines.append("did you mean: " + " ".join(err.near[:5]))
    if err.usage:
        lines.append("usage: " + USAGE)
    tries = list(err.tries)
    if err.fix and err.fix[0] in argv:
        news = err.fix[1] if isinstance(err.fix[1], list) else [err.fix[1]]
        for k, new in enumerate(news):
            words = list(argv)
            words[words.index(err.fix[0])] = new
            tries.insert(k, command(words))
    lines += ["try: " + t for t in tries[:2]]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- time


class Scale(object):
    """The FSDB tick from '# fsdb ... scale 1ps': fmt() prints like fsdbq (R1)."""

    def __init__(self, text):
        m = re.match(r"^(\d+)(fs|ps|ns|us|ms|s)$", text)
        if not m:
            raise RcError("bad scale %r in the '# fsdb' line" % text)
        self.text = text
        self.unit_fs = int(m.group(1)) * UNITS_FS[m.group(2)]
        self.unit = next(u for u in ("s", "ms", "us", "ns", "ps", "fs") if self.unit_fs % UNITS_FS[u] == 0)
        self.mult = self.unit_fs // UNITS_FS[self.unit]

    def fmt(self, t):
        return "%d%s" % (t * self.mult, self.unit)


_TERM = re.compile(r"([+-]?)(\d+(?:\.\d+)?)([A-Za-z]*)")


def _term_fs(num, unit):
    whole, _, frac = num.partition(".")
    u = UNITS_FS[unit]
    fs = int(whole) * u
    if frac:
        fs += int(frac) * u // (10 ** len(frac))
    return fs


def r1_ticks(text, scale):
    """An R1 cell ('55000ps') -> ticks, None for '-' or anything else."""
    m = re.match(r"^(\d+)(fs|ps|ns|us|ms|s)$", text.strip())
    if not m:
        return None
    return int(m.group(1)) * UNITS_FS[m.group(2)] // scale.unit_fs


def parse_time(text, scale, begin, end, what):
    """A --marker / --note time -> (ticks, subtracted): <num><unit> terms that
    add up (fsdbq's syntax without cyc; fsdbrc has no clock edges), floored
    to a tick, inside the dump."""
    body = text.strip()
    if re.match(r"^0+(\.0+)?$", body):
        return 0, False
    if re.match(r"^\d+(\.\d+)?$", body):
        ex = RcError("%s: bad time '%s': give a unit" % (what, text))
        ex.bare = [c for c in (body + "ns", body + "ps")
                   if begin <= _term_fs(body, c[-2:]) // scale.unit_fs <= end] or [body + "ns", body + "ps"]
        raise ex
    fs, pos, sub = 0, 0, False
    while pos < len(body):
        m = _TERM.match(body, pos)
        if not m or m.end() == pos or (pos and not m.group(1)):
            raise RcError("%s: bad time '%s' (write e.g. 2095000ps or 2095000ps-1ps)" % (what, text))
        sign, num, unit = m.groups()
        if unit == "cyc":
            raise RcError("%s: cyc is not allowed in fsdbrc times (no clock edges here)" % what)
        if unit not in UNITS_FS:
            raise RcError("%s: bad time '%s': every term needs a unit (fs ps ns us ms s)" % (what, text))
        v = _term_fs(num, unit)
        fs += -v if sign == "-" else v
        sub = sub or sign == "-"
        pos = m.end()
    if fs < 0:
        raise RcError("%s: %s is negative" % (what, text))
    t = fs // scale.unit_fs
    if not (begin <= t <= end):
        raise RcError("%s: time %s outside the FSDB (%s..%s)" % (what, scale.fmt(t), scale.fmt(begin), scale.fmt(end)))
    return t, sub


# ---------------------------------------------------------------- inputs

Meta = collections.namedtuple("Meta", "fsdb scale begin end clk")
_FSDB_LINE = re.compile(r"^# fsdb (?P<fsdb>.+) scale (?P<scale>\S+) begin (?P<b>\S+) end (?P<e>\S+)$")
_AT_LINE = re.compile(r"^# at (?P<at>\S+)(?: clk (?P<clk>\S+))?")


def read_file(path):
    if not os.path.isfile(path):
        raise RcError("no such file: %s" % path)
    with open(path, errors="replace") as fh:
        return fh.read().split("\n")


# The first column of every fsdbq table: a tab line starting with one of
# these is a header (outputs appended to one file follow each other directly).
TABLE_HEADS = ("signal", "time", "edge", "stage", "kind", "scope", "object", "field", "depth")


def read_tables(path):
    """fsdbq output (one command's, or many appended) -> (comment lines,
    [(header, [row dicts])]). A tab line whose first field is a TABLE_HEADS
    name starts a table; a row needs its header's field count; a '#' line,
    an empty line or a line without a tab ends the table."""
    comments, tables, hdr = [], [], None
    for ln in read_file(path):
        if ln.startswith("#"):
            comments.append(ln)
            hdr = None
            continue
        if "\t" not in ln:
            hdr = None
            continue
        f = ln.split("\t")
        if f[0] in TABLE_HEADS:
            hdr = f
            tables.append((hdr, []))
        elif hdr is not None and len(f) == len(hdr):
            tables[-1][1].append(dict(zip(hdr, f)))
        else:
            hdr = None  # not a table fsdbrc knows (info key/value lines)
    return comments, tables


def value_width(text):
    """Bits of an R2 value: 16'h97d1 -> 16, 1/0/x/z -> 1, a struct/array -> 0,
    anything else (string, real, '-') -> None."""
    t = (text or "").strip()
    m = re.match(r"^(\d+)'[hbdHBD]", t)
    if m:
        return int(m.group(1))
    if t in ("0", "1", "x", "z", "X", "Z"):
        return 1
    if t.startswith("{"):
        return 0
    return None


def read_meta(paths):
    """--seen files -> (Meta, [anchor ticks]): every '# fsdb' line must
    agree; the clock is the first '# at ... clk C' line's; the anchors are
    the times of the '# at' lines (for the first view)."""
    fsdb, first, clk, ats = None, None, None, []
    for p in paths:
        for c in read_tables(p)[0]:
            fl = _FSDB_LINE.match(c)
            if fl:
                key = (fl.group("fsdb"), fl.group("scale"), fl.group("b"), fl.group("e"))
                if fsdb is None:
                    fsdb, first = key, p
                elif key != fsdb:
                    raise RcError("%s: '# fsdb' differs from %s" % (p, first))
            al = _AT_LINE.match(c)
            if al:
                ats.append(al.group("at"))
                clk = clk or al.group("clk")
    if fsdb is None:
        raise RcError("no '# fsdb' line in the --seen files (fsdbq value, sample and changes print one; "
                      "an older fsdbq did not): rerun one of them and tee it")
    scale = Scale(fsdb[1])
    meta = Meta(fsdb[0], scale, r1_ticks(fsdb[2], scale), r1_ticks(fsdb[3], scale), clk)
    return meta, [t for t in (r1_ticks(a, scale) for a in ats) if t is not None]


def parse_range(spec, meta, what):
    if ".." not in spec:
        raise RcError("%s: bad range %r (use T1..T2)" % (what, spec))
    a, b = spec.split("..", 1)
    t0, _ = parse_time(a, meta.scale, meta.begin, meta.end, what)
    t1, _ = parse_time(b, meta.scale, meta.begin, meta.end, what)
    if t1 <= t0:
        raise RcError("%s: range end must be after its start" % what)
    return t0, t1


def read_note_file(path):
    lines = read_file(path)
    joined = "\n".join(lines).lstrip()
    pairs = []
    if joined.startswith("["):
        try:
            data = json.loads(joined)
        except ValueError as ex:
            raise RcError("%s: bad JSON: %s" % (path, ex))
        if not isinstance(data, list):
            raise RcError("%s: JSON must be a list of {where, text}" % path)
        for i, item in enumerate(data, 1):
            if (not isinstance(item, dict) or not isinstance(item.get("where"), str)
                    or not isinstance(item.get("text"), str)):
                raise RcError("%s: item %d: need {where, text} strings" % (path, i))
            pairs.append((item["where"], item["text"]))
        return pairs
    for i, ln in enumerate(lines, 1):
        if not ln.strip() or ln.lstrip().startswith("#"):
            continue
        if "\t" not in ln:
            raise RcError("%s line %d: expected WHERE<TAB>TEXT" % (path, i))
        where, text = ln.split("\t", 1)
        pairs.append((where.strip(), text))
    return pairs


def read_seen(paths):
    """--seen files -> OrderedDict name -> width (int; 0 a struct; None
    unknown): the signal column of every table, and sample's signal columns."""
    seen = collections.OrderedDict()

    def add(name, val):
        if not name or " " in name or name == "-":
            return
        w = value_width(val)
        if name not in seen or (seen[name] is None and w is not None):
            seen[name] = w

    for p in paths or []:
        for hdr, rows in read_tables(p)[1]:
            if "signal" in hdr:
                for r in rows:
                    add(r["signal"], r.get("value", ""))
            elif hdr[:2] == ["edge", "time"]:
                for col in hdr[2:]:
                    if col == "rel":
                        continue
                    add(col, rows[0].get(col, "") if rows else "")
    return seen


# ---------------------------------------------------------------- rc
# Ported from fsdbq rc (pre-v2): the rc text, groups, caps and note layout.

RC_MAX_SIGNALS = 40
RC_RED = "ID_RED5"
RC_YELLOW = "ID_YELLOW5"
PLAIN_COLORS = dict(
    (c, "ID_%s5" % c.upper())
    for c in ("red", "orange", "yellow", "green", "cyan", "blue", "purple", "gray")
)
# a literal id must name a color Verdi has: an unknown one (ID_PINK5) hides the row's name
_COLOR_ID = re.compile(
    r"^ID_(%s)[0-9]*$" % "|".join(c.upper() for c in tuple(PLAIN_COLORS) + ("white",))
)
# --note layout (docs/rc-comment-spike.md): Verdi draws comment text ~15px per
# char, 24px per line; layout assumes a 1000px waveform area (docked nWave).
NOTE_COLOR = "ID_ORANGE5"
MARKER_STYLES = ("solid", "long_dashed", "short_dashed", "dash_dot_l", "dot_dashed")
MARKER_STYLE_DEFAULT = "long_dashed"
_MARKER_STYLE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
NOTE_WAVE_PX = 1000
NOTE_CHAR_PX = 15
NOTE_LINE_PX = 24
NOTE_MIN_CHARS = 12
NOTE_ROWS_WARN = 4
NOTE_VIEW_H_MAX = 1000
Note = collections.namedtuple("Note", "idx t0 t1 anchors text")
RC_HEAD = """Magic 271485
Revision Verdi_S-2021.09-SP2-9

; Window Layout <x> <y> <width> <height> <signalwidth> <valuewidth>
viewPort 0 29 1920 %(vh)d 496 34

; File list:
; openDirFile [-d delimiter] [-s time_offset] [-rf auto_bus_rule_file] path_name file_name
openDirFile -d / "" "%(fsdb)s"

; file time scale:
; fileTimeScale ### s|ms|us|ns|ps

; signal spacing:
signalSpacing 5

; windowTimeUnit is used for zoom, cursor & marker
; waveform viewport range
zoom %(z0).6f %(z1).6f
cursor %(cur).6f
marker 0.000000

; user define markers
; userMarker time_pos marker_name color linestyle
"""
RC_MID = """
; visible top row signal index
top 0
; marker line index
markerPos 1

; event list
; addEvent event_name event_expression
; curEvent event_name



COMPLEX_EVENT_BEGIN


COMPLEX_EVENT_END



; toolbar current search type
; curSTATUS search_type
curSTATUS ByChange


"""
RC_TAIL = """
; getSignalForm Scope Hierarchy Status
; active file of getSignalForm
"""



def clean_note_text(text, idx):
    """--note text -> what Verdi can show: ASCII only, no double quotes, one line."""
    s = text.replace('"', "'")
    s = re.sub(r"[\t\r\n\v\f]", " ", s).strip()
    if any(ord(c) > 126 for c in s):
        note("note %d has non-ASCII text, Verdi cannot show it; replaced with ?" % idx)
        s = "".join(c if ord(c) <= 126 else "?" for c in s)
    s = "".join(c for c in s if ord(c) >= 32)
    return s


def _note_legend(key):
    if key[0] == "story":
        return "story" if key[1] == "BUG STORY" else key[1]
    if key[0] == "group":
        return "note"
    return "^ " + key[1].rsplit(".", 1)[-1]


def _wrap_lines(text, chars):
    """Lines Verdi needs for text wrapped at word boundaries, chars per line."""
    chars = max(1, chars)
    lines, cur = 1, 0
    for w in text.split(" "):
        while len(w) > chars:  # a word longer than a line breaks anywhere
            if cur:
                lines, cur = lines + 1, 0
            w = w[chars:]
            lines += 1
        need = len(w) + (1 if cur else 0)
        if cur + need > chars:
            lines, cur = lines + 1, len(w)
        else:
            cur += need
    return lines


def _note_box(kind, l, r, a, txt, chars):
    h = NOTE_LINE_PX * _wrap_lines(txt, chars) + 12
    return dict(t=kind, l=int(l), r=int(r), a=None if a is None else int(a), h=h, dy=h + 5, txt=txt)


def _point_box(a, txt, px, z1):
    """ATTACHED box pointing at tick a: right of it, or left when it would
    run past the right edge of the first view."""
    chars = min(len(txt), 30)
    w = (chars * NOTE_CHAR_PX + 10) / px
    g = 20 / px
    l, r = a + g, a + g + w
    if r > z1:
        r, l = a - g, a - g - w
    return _note_box("ATTACHED", l, r, a, txt, chars)


def layout_notes(entries, z0, z1, wave_px=NOTE_WAVE_PX):
    """{(kind, key): [row, ...]}, row = [box, ...], box = dict(t, l, r, a, h,
    dy, txt). Sized for the first view (zoom z0..z1 over NOTE_WAVE_PX pixels);
    boxes that overlap in time go to the next row of the same anchor."""
    px = wave_px / float(max(1, z1 - z0))
    pad = 5 / px
    rows = collections.OrderedDict()
    for n, an in entries:
        if n.t1 is None:
            boxes = [_point_box(n.t0, n.text, px, z1)]
        else:
            chars = int(((n.t1 - n.t0) * px - 10) // NOTE_CHAR_PX)
            if chars >= NOTE_MIN_CHARS:
                boxes = [_note_box("SQUARE", n.t0, n.t1, None, n.text, chars)]
            else:  # too narrow for text: mark the range, put the text beside it
                tag = "[%d]" % n.idx
                boxes = [
                    _note_box("PERIOD", n.t0, n.t1, None, tag, len(tag)),
                    _point_box((n.t0 + n.t1) // 2, "%s %s" % (tag, n.text), px, z1),
                ]
        lst = rows.setdefault(an, [])
        for b in boxes:
            x0 = min(b["l"], b["a"] if b["a"] is not None else b["l"]) - pad
            x1 = max(b["r"], b["a"] if b["a"] is not None else b["r"]) + pad
            for row in lst:
                if all(x1 <= o["_x0"] or o["_x1"] <= x0 for o in row):
                    break
            else:
                row = []
                lst.append(row)
            b["_x0"], b["_x1"] = x0, x1
            row.append(b)
    return rows


def note_rows_text(legend, rows):
    """CMT_NODE blocks for one anchor (format as Verdi re-saves it)."""
    out = []
    for row in rows:
        rh = max(b["h"] for b in row) + 20
        out.append('CMT_NODE_BEGIN\n-legendcmt  "%s"  -color %s -h %d\n' % (legend, NOTE_COLOR, rh))
        for b in row:
            att = (" -a %d -ady %d" % (b["a"], rh // 2)) if b["t"] == "ATTACHED" else ""
            out.append(
                'CMT_BOX  -txt  "%s"  -t %s  -l %d -r %d -dy %d -h %d%s -lock on\n'
                % (b["txt"], b["t"], b["l"], b["r"], b["dy"], b["h"], att)
            )
        out.append("CMT_NODE_END\n")
    return "".join(out)


def _swap(where, i, j, new):
    """where with its stripped-WHERE span [i, j) replaced by new."""
    lead = len(where) - len(where.lstrip())
    return where[: lead + i] + new + where[lead + j :]


def parse_notes(pairs, meta):
    """[[WHERE, TEXT], ...] -> [Note]. WHERE = T or T1..T2, then an optional
    @ANCHOR (signal or group-name prefix)."""
    notes = []
    for i, (where, text) in enumerate(pairs or [], 1):
        what = "note %d" % i
        m = re.match(r"^(?P<t0>[^@]+?)(?:\.\.(?P<t1>[^@]+))?(?:@(?P<anchor>.+))?$", where.strip())
        if not m:
            raise RcError("%s: bad WHERE %r (use T, T1..T2, optionally @SIGNAL or @GROUP)" % (what, where))
        try:
            t0, s0 = parse_time(m.group("t0"), meta.scale, meta.begin, meta.end, what)
        except RcError as ex:
            if ex.bare:
                ex.fix = (where, [_swap(where, m.start("t0"), m.end("t0"), c) for c in ex.bare])
            two = re.match(r"^([^-+]+)-([^-+]+)$", m.group("t0").strip())
            if ex.msg.endswith("is negative") and two and not m.group("t1"):
                ex.fix = (where, where.replace(m.group("t0"), "%s..%s" % two.groups(), 1))  # the old T1-T2 range
            raise
        two = re.match(r"^(\d+(?:\.\d+)?)(fs|ps|ns|us|ms|s)-(\d+(?:\.\d+)?)(fs|ps|ns|us|ms|s)$", m.group("t0").strip())
        if two and not m.group("t1"):
            a, b = _term_fs(two.group(1), two.group(2)), _term_fs(two.group(3), two.group(4))
            if 2 * b >= a:  # A-B with B as large as half of A is no offset: the old T1-T2 range
                lo, hi = sorted([two.group(1) + two.group(2), two.group(3) + two.group(4)],
                                key=lambda x: _term_fs(*re.match(r"^([\d.]+)(\D+)$", x).groups()))
                raise RcError(
                    "%s: %s looks like an old T1-T2 range: write %s..%s for a range, or one time"
                    % (what, m.group("t0").strip(), lo, hi),
                    fix=(where, where.replace(m.group("t0"), "%s..%s" % (lo, hi), 1)),
                )
        t1 = None
        if m.group("t1"):
            try:
                t1, s1 = parse_time(m.group("t1"), meta.scale, meta.begin, meta.end, what)
            except RcError as ex:
                if ex.bare:
                    ex.fix = (where, [_swap(where, m.start("t1"), m.end("t1"), c) for c in ex.bare])
                raise
            if t1 <= t0:
                raise RcError("%s: range end must be after its start" % what)
        raw = m.group("anchor")
        anchors = [a.strip() for a in raw.split("@")] if raw else [None]
        if any(not a for a in anchors if a is not None):
            raise RcError("%s: empty anchor after @" % what)
        anchors = list(collections.OrderedDict.fromkeys(anchors))
        s = clean_note_text(text, i)
        if not s:
            raise RcError("%s: empty text" % what)
        notes.append(Note(i, t0, t1, anchors, s))
    return notes


def parse_marker_colors(specs):
    colors = {}
    for spec in specs or []:
        if "=" not in spec:
            raise RcError("bad --marker-color %r (use LABEL=COLOR)" % spec)
        label, c = spec.split("=", 1)
        label, c = label.strip(), c.strip()
        cid = PLAIN_COLORS.get(c.lower()) or (c if _COLOR_ID.match(c) else None)
        if cid is None:
            raise RcError("bad --marker-color COLOR %r (use %s or ID_...)" % (c, "|".join(PLAIN_COLORS)))
        if not label:
            raise RcError("bad --marker-color %r (empty label)" % spec)
        colors[label] = cid
    return colors


def unique_marker_names(markers, scale):
    counts = collections.Counter(lab for _, lab in markers)
    used = set()
    out = []
    for t, lab in markers:
        name = lab
        if counts[lab] > 1:
            name = "%s@%s" % (lab, scale.fmt(t))
            k = 2
            while name in used:
                name = "%s@%s#%d" % (lab, scale.fmt(t), k)
                k += 1
        used.add(name)
        out.append((t, lab, name))
    return out


def parse_marker_styles(specs):
    styles = {}
    for spec in specs or []:
        if "=" not in spec:
            raise RcError("bad --marker-style %r (use LABEL=STYLE)" % spec)
        label, s = spec.split("=", 1)
        label, s = label.strip(), s.strip()
        if not _MARKER_STYLE.match(s):
            raise RcError("bad --marker-style STYLE %r (a Verdi line style such as %s)"
                           % (s, ", ".join(MARKER_STYLES)))
        if not label:
            raise RcError("bad --marker-style %r (empty label)" % spec)
        styles[label] = s
    return styles


def parse_colors(specs, groups):
    """--color COLOR=s1,s2 list -> {rc signal name: Verdi color id}; the last
    one wins. A signal the rc does not show is an error."""
    have = [s for g in groups for s in g[1]]
    colors = {}
    for spec in specs or []:
        if "=" not in spec:
            raise RcError("bad --color %r (use COLOR=sig1,sig2)" % spec)
        c, sl = spec.split("=", 1)
        c = c.strip()
        cid = PLAIN_COLORS.get(c.lower()) or (c if _COLOR_ID.match(c) else None)
        if cid is None:
            raise RcError("bad --color COLOR %r (use %s or ID_...)" % (c, "|".join(PLAIN_COLORS)))
        for s in (x.strip() for x in sl.split(",")):
            if not s:
                continue
            if s not in have:
                leaf = re.sub(r"\[[^\]]*\]$", "", s).rsplit(".", 1)[-1]
                near = [h for h in collections.OrderedDict.fromkeys(have)
                        if re.sub(r"\[[^\]]*\]$", "", h).rsplit(".", 1)[-1] == leaf][:5]
                raise RcError(
                    "--color: %s is not in the rc; add it to a --group (e.g. EVIDENCE) to color it" % s, near=near
                )
            colors[s] = cid
    return colors


_SEL = re.compile(r"^(.*)\[(\d+)(?::(\d+))?\]$")
_OCC = re.compile(r"^(?P<name>.+?)#(?P<occ>\d+)$")


def resolve_note_anchor(anchor, idx, groups, known, story_names):
    """Where a note goes: ("story", None), ("signal", rc signal name: its
    first occurrence), ("group", group name: its end; a prefix that ends at a
    space), ("added", a signal the rc lacks that an input names)."""
    if anchor is None or anchor == "BUG STORY":
        return ("story", "BUG STORY")
    if anchor in story_names:
        return ("story", anchor)
    m = _OCC.match(anchor)
    base, want = (m.group("name"), int(m.group("occ"))) if m else (anchor, None)
    sigs = [s for g in groups for s in g[1]]
    hits = []
    for i, s in enumerate(sigs):
        sm = _SEL.match(s)
        if s == base or (sm and sm.group(1) == base):
            hits.append(i)
    if hits:
        n = 1 if want is None else want
        if n < 1 or n > len(hits):
            raise RcError(
                "note %d: %s: %s appears %d time(s) in the rc; groups: %s"
                % (idx, anchor, base, len(hits), " | ".join(g[0] for g in groups)),
                near=[sigs[i] for i in hits][:5],
            )
        name = sigs[hits[n - 1]]
        occ = sum(1 for x in sigs[: hits[n - 1]] if x == name)
        return ("signal", name, occ)
    if want is not None:
        if want == 1 and base in known:
            return ("added", base)
        raise RcError(
            "note %d: no signal or group '%s'; groups: %s"
            % (idx, anchor, " | ".join(g[0] for g in groups)),
            near=difflib.get_close_matches(base, list(known), n=5, cutoff=0.5),
        )
    for g in groups:
        if g[0] == anchor:
            return ("group", g[0])
    for g in groups:
        if g[0].startswith(anchor + " "):
            return ("group", g[0])
    if anchor in known:
        return ("added", anchor)
    raise RcError(
        "note %d: no signal or group '%s'; groups: %s" % (idx, anchor, " | ".join(g[0] for g in groups)),
        near=difflib.get_close_matches(anchor, list(known), n=5, cutoff=0.5),
    )


def gen_rc(o, meta, ats, seen, markers):
    """The rc text and the summary for parsed options o. ats: the '# at'
    times of the inputs; seen: name -> width; markers: [(t, label)]."""
    scale = meta.scale
    pairs = list(o.note or [])
    for path in o.note_file or []:
        pairs.extend(read_note_file(path))
    notes = parse_notes(pairs, meta)
    if o.sort_notes:
        notes.sort(key=lambda n: (n.t0, n.t1 if n.t1 is not None else n.t0, n.idx))
    max_markers = o.max_markers if o.max_markers is not None else 3
    if max_markers < 1:
        raise RcError("--max-markers must be 1 or more")
    prio = {"first_error": 0, "divergence": 1}
    markers = sorted(markers, key=lambda x: prio.get(x[1], 2))
    if len(markers) > max_markers:
        note(
            "%d markers given, kept %d; dropped: %s"
            % (len(markers), max_markers,
               " ".join("%s@%s" % (lab, scale.fmt(t)) for t, lab in markers[max_markers:]))
        )
        markers = markers[:max_markers]
    have_t = set(t for t, _ in markers)
    forced = collections.OrderedDict()
    for n in notes:
        for t in ((n.t0,) if n.t1 is None else (n.t0, n.t1)):
            if t not in have_t:
                forced.setdefault(t, None)
    markers += [(t, "note") for t in sorted(forced)]
    marker_colors = parse_marker_colors(o.marker_color)
    marker_styles = parse_marker_styles(o.marker_style)
    marker_names = unique_marker_names(markers, scale)
    mt = dict((lab, t) for t, lab in reversed(markers))
    widths = dict(seen)

    groups = []

    def add_group(name, sigs):
        out = []
        for s in sigs:
            if s not in out:
                out.append(s)
        if not out:
            return
        n, k = name, 2
        while any(g[0] == n for g in groups):
            n, k = "%s #%d" % (name, k), k + 1
        groups.append([n, out])

    extra = []
    for g in o.group or []:
        if "=" not in g:
            raise RcError("bad --group %r (use NAME=sig1,sig2)" % g)
        nm, sl = g.split("=", 1)
        extra.append((nm, [s.strip() for s in sl.split(",") if s.strip()]))
    declared = []
    for raw in o.story or []:
        nm = raw.strip()
        if not nm:
            raise RcError("bad --story %r (give a section name)" % raw)
        if nm in declared:
            raise RcError("--story %s given twice" % nm)
        if nm == "CLK_RST":
            raise RcError("--story CLK_RST: CLK_RST is reserved")
        if any(nm == x for x, _ in extra):
            raise RcError("--story %s conflicts with --group %s" % (nm, nm))
        declared.append(nm)
    story_names = list(declared)
    for nm in declared:
        groups.append([nm, []])

    clk = o.clk or meta.clk
    add_group("CLK_RST", ([clk] if clk else []) + ([o.rst] if o.rst else []))
    for nm, sl in extra:
        add_group(nm, sl)
    total = len(set(s for g in groups for s in g[1]))
    if total > RC_MAX_SIGNALS:
        note("%d signals > %d: all kept; the view reads better with fewer" % (total, RC_MAX_SIGNALS))

    inputs = set(widths) | (set([meta.clk]) if meta.clk else set())
    known = inputs | set(s for g in groups for s in g[1])
    anchors_by_note = []
    added = []
    for n in notes:
        keys = []
        for a in n.anchors:
            k = resolve_note_anchor(a, n.idx, groups, known, story_names)
            if k not in keys:
                keys.append(k)
            if k[0] == "added" and k[1] not in added:
                added.append(k[1])
        anchors_by_note.append(keys)
    need_bug = ((not declared and bool(notes))
                or any(k[0] == "story" and k[1] == "BUG STORY" for keys in anchors_by_note for k in keys)
                or bool(added))
    if need_bug:
        if "BUG STORY" in story_names:
            for g in groups:
                if g[0] == "BUG STORY":
                    for s in added:
                        if s not in g[1]:
                            g[1].append(s)
                    break
        else:
            groups.insert(len(declared), ["BUG STORY", added])
            story_names.append("BUG STORY")
    for s in added:
        note("note: %s is not in any group; added under BUG STORY" % s)
    for nm in declared:
        if not any(k[0] == "story" and k[1] == nm for keys in anchors_by_note for k in keys):
            note("story section '%s' has no notes" % nm)
    story_set = set(story_names)
    entries = []
    for n, keys in zip(notes, anchors_by_note):
        for k in keys:
            entries.append((n, k))
    colors = parse_colors(o.color, groups)

    if o.view:
        z0, z1 = parse_range(o.view, meta, "--view")
    else:
        times = [t for t, _ in markers] + [t for n in notes for t in (n.t0, n.t1) if t is not None]
        if not o.no_at_view:
            times += list(ats)
        if times:
            lo, hi = min(times), max(times)
            margin = max((hi - lo) // 4, (meta.end - meta.begin) // 100, 1)
            z0, z1 = max(meta.begin, lo - margin), min(meta.end, hi + margin)
        else:
            z0, z1 = meta.begin, meta.end
    if o.cursor:
        cur, _ = parse_time(o.cursor, meta.scale, meta.begin, meta.end, "--cursor")
    else:
        cur = mt.get("first_error", 0)

    fsdb = meta.fsdb
    wave_px = o.wave_px if o.wave_px is not None else NOTE_WAVE_PX
    if wave_px <= 0:
        raise RcError("--wave-px must be positive")
    max_height = NOTE_VIEW_H_MAX if o.max_height is None else o.max_height
    if max_height < 0:
        raise RcError("--max-height must be 0 (no cap) or positive")
    nrows = layout_notes(entries, z0, z1, wave_px) if entries else {}
    nrow_total = sum(len(v) for v in nrows.values())
    if nrow_total > NOTE_ROWS_WARN:
        note("%d note rows; the first view may not show the signals (try --view or --wave-px)" % nrow_total)
    added_sigs = [s for g in groups if g[0] in story_set for s in g[1]]
    story_rows = []
    for nm in story_names:
        story_rows += nrows.get(("story", nm), [])
    for s in added_sigs:
        story_rows += nrows.get(("added", s), [])
    vh = 489 + 25 * len(added_sigs)
    vh += sum(max(b["h"] for b in row) + 20 for row in story_rows)
    if max_height and vh > max_height:
        if max_height != NOTE_VIEW_H_MAX or o.max_height is not None:
            note("view height %d > %d: capped (use --max-height 0 for no cap)" % (vh, max_height))
        vh = max_height
    out = [RC_HEAD % {"fsdb": fsdb, "z0": z0, "z1": z1, "cur": cur, "vh": vh}]
    cols = {"divergence": RC_RED, "note": NOTE_COLOR}
    for t, lab, name in marker_names:
        out.append("userMarker %d %s %s %s\n"
                   % (t, name, marker_colors.get(lab) or cols.get(lab, RC_YELLOW),
                      marker_styles.get(lab) or MARKER_STYLE_DEFAULT))
    out.append(RC_MID)

    def emit_notes(key):
        if key in nrows:
            out.append(note_rows_text(_note_legend(key), nrows[key]))

    first = True
    occ_seen = {}
    for gi, (name, sigs) in enumerate(groups):
        out.append('addGroup "%s"\n' % name)
        if first:
            out.append('activeDirFile "" "%s"\n' % fsdb)
            first = False
        story = name in story_set
        if story:
            emit_notes(("story", name))
        for s in sigs:
            cid = colors.get(s)
            opt = ("-c %s -ls solid -lw 1 " % cid) if cid else ""
            bus = (widths.get(s) or 0) > 1
            out.append("addSignal %s-h 25 %s%s\n" % (opt, "-UNSIGNED -HEX " if bus else "", "/" + s.replace(".", "/")))
            if story:
                emit_notes(("added", s))
            else:
                occ = occ_seen.get(s, 0)
                occ_seen[s] = occ + 1
                emit_notes(("signal", s, occ))
        if not story:
            emit_notes(("group", name))
    out.append(RC_TAIL)

    rc_sigs = list(collections.OrderedDict.fromkeys(s for g in groups for s in g[1]))
    asked = [s for _, sl in extra for s in sl] + ([o.rst] if o.rst else []) + ([o.clk] if o.clk else [])
    unverified = [s for s in collections.OrderedDict.fromkeys(asked) if s not in inputs]
    summary = collections.OrderedDict(
        [
            ("groups", "%d\t%s" % (len(groups), " | ".join(g[0] for g in groups))),
            ("signals", str(len(rc_sigs))),
            ("markers", " ".join("%s@%s" % (lab, scale.fmt(t)) for t, lab in markers) or "(none)"),
            ("notes", str(len(notes))),
            ("unverified", " ".join(unverified) or "(none)"),
        ]
    )
    return "".join(out), summary


# ---------------------------------------------------------------- command line


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise RcError(message, usage=True)


def build_parser():
    p = _Parser(prog="fsdbrc", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                allow_abbrev=False)
    p.add_argument("--seen", action="append", metavar="FILE",
                   help="fsdbq value/sample/changes output (repeatable): the FSDB, its time scale, the names and widths")
    p.add_argument("--clk", help="clock of the CLK_RST group (default: the clk of a '# at ... clk' line)")
    p.add_argument("--rst", help="reset signal for the CLK_RST group")
    p.add_argument("--group", action="append", metavar="NAME=s1,s2", help="extra group, names written verbatim")
    p.add_argument("--marker", action="append", metavar="T:LABEL",
                   help="userMarker; labels first_error / divergence are special (max --max-markers); note markers are added on top")
    p.add_argument("--note", nargs=2, action="append", metavar=("WHERE", "TEXT"),
                   help="WHERE = T or T1..T2, optionally @SIGNAL[#N], @GROUP or @STORY (several: @A@B); one short ASCII sentence; also writes a note marker at T (both ends for a range)")
    p.add_argument("--note-file", action="append", metavar="FILE",
                   help="TSV WHERE<TAB>TEXT or JSON [{where, text}] notes (repeatable, read after --note)")
    p.add_argument("--story", action="append", metavar="NAME",
                   help="narrative section group before CLK_RST (repeatable); anchor notes with @NAME")
    p.add_argument("--sort-notes", action="store_true",
                   help="sort notes by time before layout")
    p.add_argument("--view", metavar="T1..T2",
                   help="first view range (default: span of markers, notes and '# at' times, with a margin)")
    p.add_argument("--no-at-view", action="store_true",
                   help="do not use '# at' times for the first view")
    p.add_argument("--cursor", metavar="T",
                   help="cursor time (default: the first_error marker, else 0)")
    p.add_argument("--max-markers", type=int, metavar="N",
                   help="markers kept (default 3)")
    p.add_argument("--marker-color", action="append", metavar="LABEL=COLOR",
                   help="color a marker label (divergence is red, others yellow)")
    p.add_argument("--marker-style", action="append", metavar="LABEL=STYLE",
                   help="line style of a marker label (default long_dashed; e.g. %s)" % ", ".join(MARKER_STYLES))
    p.add_argument("--wave-px", type=int, metavar="N",
                   help="waveform pixels for note sizing (default %d)" % NOTE_WAVE_PX)
    p.add_argument("--max-height", type=int, metavar="N",
                   help="view height cap (default %d; 0 = no cap)" % NOTE_VIEW_H_MAX)
    p.add_argument("--color", action="append", metavar="COLOR=s1,s2",
                   help="color these rc rows (%s or ID_...)" % "|".join(PLAIN_COLORS))
    p.add_argument("-o", dest="out", metavar="OUT", help="the rc file to write")
    # options of the old `fsdbq rc`, answered with what to do instead (spec 9.2)
    p.add_argument("fsdb", nargs="?", help=argparse.SUPPRESS)
    p.add_argument("--log", help=argparse.SUPPRESS)
    p.add_argument("--check", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--verify", help=argparse.SUPPRESS)
    for opt in ("--kdb", "--tb", "--vif", "--dut"):
        p.add_argument(opt, help=argparse.SUPPRESS)
    return p


def legacy(o, argv):
    """Old `fsdbq rc` options: errors that say what replaces them."""
    if o.check or o.verify:
        raise RcError("fsdbrc only writes the rc; it never starts Verdi")
    for opt in ("--kdb", "--tb", "--vif", "--dut"):
        if getattr(o, opt[2:]):
            raise RcError("%s is not needed: fsdbrc reads fsdbq output only" % opt)
    if o.log:
        words = list(argv)
        i = words.index("--log") if "--log" in words else None
        if i is not None:
            del words[i : i + 2]
        else:  # --log=X
            words = [w for w in words if not w.startswith("--log=")]
        raise RcError("fsdbrc reads no log: give the first error as --marker <T>:first_error",
                      tries=[command(words)])


def run(argv):
    o = build_parser().parse_args(argv)
    legacy(o, argv)
    if os.environ.get("FSDBRC_FAULT") == "internal":  # test hook: the internal-error path
        raise RuntimeError("fault injected")
    if not o.seen:
        raise RcError("give at least one --seen FILE (fsdbq value/sample/changes output)", usage=True)
    if not o.out:
        raise RcError("give -o OUT, the rc file to write", usage=True)
    meta, ats = read_meta(o.seen)
    if o.fsdb:
        if os.path.abspath(o.fsdb) != meta.fsdb:
            raise RcError("FSDB %s differs from the --seen files' %s" % (o.fsdb, meta.fsdb))
        note("the FSDB comes from the --seen files")
    seen = read_seen(o.seen)
    markers = []
    for spec in o.marker or []:
        if ":" not in spec:
            raise RcError("bad --marker %r (use <time>:<label>)" % spec)
        t, label = spec.split(":", 1)
        try:
            tick, _ = parse_time(t, meta.scale, meta.begin, meta.end, "--marker %s" % spec)
        except RcError as ex:
            if ex.bare:
                ex.fix = (spec, [c + ":" + label for c in ex.bare])
            raise
        markers.append((tick, label.strip().replace(" ", "_")))
    text, summary = gen_rc(o, meta, ats, seen, markers)
    out = os.path.abspath(o.out)
    try:
        with open(out, "w") as fh:
            fh.write(text)
    except (IOError, OSError) as ex:
        raise RcError("cannot write %s: %s" % (out, ex.strerror or ex))
    lines = ["rc\t%s" % out, "fsdb\t%s" % meta.fsdb] + ["%s\t%s" % kv for kv in summary.items()]
    return lines


def main(argv):
    del _NOTES[:]
    try:
        lines = run(argv)
    except RcError as ex:
        sys.stderr.write(format_error(ex, argv) + "".join(n + "\n" for n in _NOTES))
        return EXIT_USAGE
    except SystemExit as ex:  # -h
        return ex.code or 0
    except Exception as ex:  # noqa: BLE001 -- one line, not a traceback
        if os.environ.get("FSDBRC_DEBUG") == "1":
            import traceback

            traceback.print_exc()
        msg = str(ex).strip().splitlines()
        sys.stderr.write("fsdbrc: internal error: %s: %s\n" % (type(ex).__name__, msg[0] if msg else ""))
        return EXIT_ENV
    sys.stdout.write("".join(n + "\n" for n in _NOTES) + "".join(ln + "\n" for ln in lines))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
