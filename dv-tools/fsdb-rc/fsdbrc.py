#!/usr/bin/env python3
"""fsdbrc -- write a Verdi signal.rc from fsdbq's text output.

Reads what the debug loop tee'd: `fsdbq timeline` TSVs (their '# fsdb' and
'# at ... period' lines give the FSDB path, time scale, dump range, clock and
period; the `loc` column names the root-cause statement), the `fsdbq errors`
output (the first error and the signals it names) and any `fsdbq value` /
`sample` / `changes` output (--seen: names checked to exist, and widths).
It never opens the FSDB or KDB, takes no license and starts no process.

stdout: key/value lines (rc, fsdb, groups, signals, markers, notes, dropped,
unverified), '# note:' lines before them. Exit codes: 0 ok, 1 an input or
option problem (stderr says what to fix; a try: line is the corrected
command), 4 internal failure. Python 3.6, standard library only.
"""

import argparse
import collections
import difflib
import os
import re
import sys

EXIT_OK, EXIT_USAGE, EXIT_ENV = 0, 1, 4
USAGE = (
    "fsdbrc --timeline TSV [--timeline TSV2]... [--errors ERR] [--seen FILE]... [--rst SIG] "
    "[--group NAME=s1,s2]... [--marker T:LABEL]... [--note WHERE TEXT]... [--color COLOR=s1,s2]... -o OUT"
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


def fsdbq_prog():
    """The fsdbq next to this fsdbrc (try: lines that run fsdbq)."""
    if os.environ.get("FSDBQ_PROG"):
        return os.environ["FSDBQ_PROG"]
    d = os.path.dirname(prog())
    return os.path.join(d, "fsdbq") if d else "fsdbq"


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

Meta = collections.namedtuple("Meta", "fsdb scale begin end clk period")
_FSDB_LINE = re.compile(r"^# fsdb (?P<fsdb>.+) scale (?P<scale>\S+) begin (?P<b>\S+) end (?P<e>\S+)$")
_AT_LINE = re.compile(r"^# at (?P<at>\S+) clk (?P<clk>\S+) period (?P<p>\S+)$")


def read_file(path):
    if not os.path.isfile(path):
        raise RcError("no such file: %s" % path)
    with open(path, errors="replace") as fh:
        return fh.read().split("\n")


# The first column of every fsdbq table: a tab line starting with one of
# these is a header (outputs appended to one file follow each other directly).
TABLE_HEADS = ("signal", "time", "edge", "stage", "kind", "row", "id", "vif_signal", "scope", "object",
               "field", "depth")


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
            hdr = None  # not a table fsdbrc knows (hs, info key/value lines)
    return comments, tables


def split_top(text, sep=","):
    """Split at sep outside braces: struct values hold commas."""
    out, depth, cur = [], 0, []
    for c in text:
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        if c == sep and depth == 0:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(c)
    out.append("".join(cur))
    return out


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


def read_meta(comments, path):
    fl = next((_FSDB_LINE.match(c) for c in comments if _FSDB_LINE.match(c)), None)
    al = next((_AT_LINE.match(c) for c in comments if _AT_LINE.match(c)), None)
    if fl is None or al is None:
        raise RcError(
            "%s: no '# fsdb' line (written by an older fsdbq): rerun fsdbq timeline FSDB SIG @T --clk C | tee %s"
            % (path, path)
        )
    scale = Scale(fl.group("scale"))
    return Meta(
        fl.group("fsdb"),
        scale,
        r1_ticks(fl.group("b"), scale),
        r1_ticks(fl.group("e"), scale),
        al.group("clk"),
        r1_ticks(al.group("p"), scale),
    )


def read_timeline(path):
    """-> (Meta, rows); a row: stage, signal, value, produced (ticks or None),
    inputs [(name, value)], loc."""
    comments, tables = read_tables(path)
    meta = read_meta(comments, path)
    rows = []
    for hdr, trows in tables:
        if not ("stage" in hdr and "signal" in hdr and "produced" in hdr):
            continue
        for r in trows:
            if not r["stage"].strip().isdigit():
                continue
            ins = []
            for item in split_top(r.get("inputs@produce", "-")):
                name, _, val = item.partition("=")
                if name.strip() and name.strip() != "-":
                    ins.append((name.strip(), val))
            rows.append(
                {
                    "stage": int(r["stage"]),
                    "signal": r["signal"],
                    "value": r.get("value", ""),
                    "produced": r1_ticks(r.get("produced", "-"), meta.scale),
                    "inputs": ins,
                    "loc": r.get("loc", "-"),
                }
            )
    return meta, rows


Errors = collections.namedtuple("Errors", "fsdb first signals")


def read_errors(path, scale):
    """-> Errors(fsdb path or None, (ticks, id) of row 1 or None, [names])."""
    comments, tables = read_tables(path)
    fl = next((_FSDB_LINE.match(c) for c in comments if _FSDB_LINE.match(c)), None)
    first, sigs = None, []
    for hdr, trows in tables:
        if "row" in hdr and "time" in hdr and "id" in hdr and trows:
            r = trows[0]
            if r["row"].strip().isdigit():
                m = re.match(r"^(\d+)(fs|ps|ns|us|ms|s)$", r["time"])
                if m:
                    first = (int(m.group(1)) * UNITS_FS[m.group(2)] // scale.unit_fs, r["id"])
        if "fsdb_path" in hdr and "dut_signal" in hdr:
            for r in trows:
                for n in (r["fsdb_path"], r["dut_signal"]):
                    if n and n != "-" and n not in sigs:
                        sigs.append(n)
    return Errors(fl.group("fsdb") if fl else None, first, sigs)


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
NOTE_WAVE_PX = 1000
NOTE_CHAR_PX = 15
NOTE_LINE_PX = 24
NOTE_MIN_CHARS = 12
NOTE_ROWS_WARN = 4
NOTE_VIEW_H_MAX = 1000
Note = collections.namedtuple("Note", "idx t0 t1 anchor text")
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


def _note_legend(kind, key):
    if kind == "story":
        return "story"
    if kind == "group":
        return "note"
    return "^ " + key.rsplit(".", 1)[-1]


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


def layout_notes(notes, anchors, z0, z1):
    """{(kind, key): [row, ...]}, row = [box, ...], box = dict(t, l, r, a, h,
    dy, txt). Sized for the first view (zoom z0..z1 over NOTE_WAVE_PX pixels);
    boxes that overlap in time go to the next row of the same anchor."""
    px = NOTE_WAVE_PX / float(max(1, z1 - z0))
    pad = 5 / px
    rows = collections.OrderedDict()
    for n, an in zip(notes, anchors):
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
        s = clean_note_text(text, i)
        if not s:
            raise RcError("%s: empty text" % what)
        anchor = m.group("anchor").strip() if m.group("anchor") else None
        notes.append(Note(i, t0, t1, anchor, s))
    return notes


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


def resolve_note_anchor(note_, groups, known):
    """Where a note goes: ("story", None), ("signal", rc signal name: its
    first occurrence), ("group", group name: its end; a prefix that ends at a
    space), ("added", a signal the rc lacks that an input names)."""
    a = note_.anchor
    if a is None or a == "BUG STORY":
        return ("story", None)
    for g in groups:
        for s in g[1]:
            m = _SEL.match(s)
            if s == a or (m and m.group(1) == a):
                return ("signal", s)
    for g in groups:
        if g[0] == a or g[0].startswith(a + " "):
            return ("group", g[0])
    if a in known:
        return ("added", a)
    raise RcError(
        "note %d: no signal or group '%s'; groups: %s" % (note_.idx, a, " | ".join(g[0] for g in groups)),
        near=difflib.get_close_matches(a, list(known), n=5, cutoff=0.5),
    )


def root_cause_title(signal, loc):
    """ROOT CAUSE group name from a timeline loc ('rtl/a.sv:41', or several
    'a.sv:27,33,...(+248)'); None when loc is '-'."""
    if not loc or loc == "-":
        return None
    n, out, cur_file = 0, [], None
    for tok in loc.split(","):
        m = re.match(r"^\.\.\.\(\+(\d+)\)$", tok)
        if m:
            n += int(m.group(1))
            out.append(tok)
            continue
        if ":" in tok:
            fn, ln = tok.rsplit(":", 1)
            cur_file = os.path.basename(fn)
            out.append("%s:%s" % (cur_file, ln))
        else:
            out.append(tok)
        n += 1
    if n == 1:
        return "ROOT CAUSE %s" % out[0]
    return "ROOT CAUSE %s (%d stmts: %s)" % (signal, n, ",".join(out))


def gen_rc(o, meta, tls, err, seen, markers):
    """The rc text and the summary for parsed options o. tls: [rows] per
    timeline; err: Errors or None; seen: name -> width; markers: [(t, label)]."""
    scale = meta.scale
    notes = parse_notes(o.note, meta)
    period = meta.period or 1
    prio = {"first_error": 0, "divergence": 1}
    markers = sorted(markers, key=lambda x: prio.get(x[1], 2))
    if len(markers) > 3:
        note(
            "%d markers given, kept 3; dropped: %s"
            % (len(markers), " ".join("%s@%s" % (lab, scale.fmt(t)) for t, lab in markers[3:]))
        )
        markers = markers[:3]
    mt = dict((lab, t) for t, lab in reversed(markers))

    widths = dict(seen)

    def known(name, w):  # an unknown width (None: a --seen table without values) never hides a known one
        if widths.get(name) is None:
            widths[name] = w

    for rows in tls:
        for r in rows:
            known(r["signal"], value_width(r["value"]))
            for n, v in r["inputs"]:
                known(n, value_width(v))

    groups = []  # [name, [signal names], red?, mandatory?, trimmable stage inputs]
    # A signal may appear in several groups (a group never loses a signal it
    # owns); only repeats inside one group are removed.

    def add_group(name, sigs, red=False, essential=True, opt=()):
        out = []
        for s in list(sigs) + list(opt):
            if s not in out:
                out.append(s)
        if not out:
            return
        n, k = name, 2
        while any(g[0] == n for g in groups):
            n, k = "%s #%d" % (name, k), k + 1
        groups.append([n, out, red, essential, set(opt) - set(sigs)])

    def inputs_of(r):
        return [n for n, _ in r["inputs"]]

    add_group("CLK_RST", [meta.clk] + ([o.rst] if o.rst else []))
    if err is not None and err.first is not None:
        add_group("ERROR %s @%s" % (err.first[1], scale.fmt(err.first[0])), err.signals, essential=False)

    allrows = [r for rows in tls for r in rows]
    div_stage, div_rows = None, []
    if "divergence" in mt:
        hit = [r for r in allrows if r["produced"] == mt["divergence"]]
        if hit:
            div_stage = max(r["stage"] for r in hit)
            div_rows = [r for r in allrows if r["stage"] == div_stage]
        else:
            note(
                "divergence marker @%s matches no timeline row's produced "
                "time; DIVERGENCE and ROOT CAUSE groups omitted" % scale.fmt(mt["divergence"])
            )
            seen_s, cand = set(), []
            for r in sorted((r for r in allrows if r["produced"] is not None), key=lambda r: -r["produced"]):
                if r["signal"] not in seen_s:
                    seen_s.add(r["signal"])
                    cand.append("%s@%s" % (r["signal"], scale.fmt(r["produced"])))
            if cand:
                note("rows produced: %s%s" % (" ".join(cand[:8]), " ..." if len(cand) > 8 else ""))
            note(
                "set the marker to the divergence signal's produced time above (a value held wrong "
                "keeps its earlier time); if its row is missing or produced too early, tee a timeline "
                "of it, rerun drivers/value on it, then fsdbrc"
            )

    for rows in tls:
        for st in sorted(set(r["stage"] for r in rows), reverse=True):
            sr = [r["signal"] for r in rows if r["stage"] == st]
            scopes = []
            for s in sr:
                sc = s.rsplit(".", 1)[0] if "." in s else s
                if sc not in scopes:
                    scopes.append(sc)
            ins = [i for r in rows if r["stage"] == st for i in inputs_of(r)]
            add_group("STAGE %d %s" % (st, ",".join(scopes)), sr, opt=ins)

    if div_rows:
        sigs = []
        for r in div_rows:
            sigs.append(r["signal"])
            sigs += inputs_of(r)
        add_group(">> DIVERGENCE stage %d" % div_stage, sigs, red=True)
        title = None
        for r in div_rows:
            if r["produced"] != mt["divergence"]:
                continue
            title = root_cause_title(r["signal"], r["loc"])
            if title:
                break
        if title:
            add_group(title, sigs)
        else:
            note("ROOT CAUSE skipped: the divergence row has no driver statement (loc -)")

    extra = []
    for g in o.group or []:
        if "=" not in g:
            raise RcError("bad --group %r (use NAME=sig1,sig2)" % g)
        nm, sl = g.split("=", 1)
        extra.append((nm, [s.strip() for s in sl.split(",") if s.strip()]))
    extra.sort(key=lambda x: 0 if x[0].startswith("ROOT CAUSE") else 1)
    for nm, sl in extra:
        add_group(nm, sl)

    # Cap at RC_MAX_SIGNALS unique signals. Mandatory: everything except the
    # ERROR group (tier 1, trimmed first) and stage inputs that no mandatory
    # group lists (tier 2, trimmed next); both are cut from the end.
    dropped = []
    mand = set()
    for g in groups:
        if g[3]:
            mand.update(s for s in g[1] if s not in g[4])
    tier2 = [s for g in groups if g[3] for s in g[1] if s in g[4] and s not in mand]
    tier1 = [s for g in groups if not g[3] for s in g[1] if s not in mand]
    trim = list(collections.OrderedDict.fromkeys(tier2 + tier1))
    total = len(mand) + len(trim)
    if total > RC_MAX_SIGNALS:
        dropped = trim[max(0, RC_MAX_SIGNALS - len(mand)) :]
        for g in groups:
            g[1] = [x for x in g[1] if x not in dropped]
        groups = [g for g in groups if g[1]]
        if dropped:
            note("%d signals > %d, dropped %d: %s" % (total, RC_MAX_SIGNALS, len(dropped), " ".join(dropped)))
        if len(mand) > RC_MAX_SIGNALS:
            note("%d mandatory signals exceed %d, kept all" % (len(mand), RC_MAX_SIGNALS))

    # names some input shows exist: timeline rows and inputs, errors, --seen, the clock
    inputs = set(widths) | set([meta.clk]) | (set(err.signals) if err is not None else set())
    known = inputs | set(s for g in groups for s in g[1])
    anchors = [resolve_note_anchor(n, groups, known) for n in notes]
    if notes:
        added = []
        for kind, key in anchors:
            if kind == "added" and key not in added:
                added.append(key)
        groups.insert(0, ["BUG STORY", added, False, True, set()])
    colors = parse_colors(o.color, groups)

    # zoom / cursor
    prod = [r["produced"] for r in allrows if r["produced"] is not None]
    prod += [t for n in notes for t in (n.t0, n.t1) if t is not None]
    lo = min(prod) if prod else meta.begin
    hi = max([t for t, _ in markers] + prod) if (markers or prod) else meta.end
    z0, z1 = max(meta.begin, lo - 5 * period), hi + 5 * period
    cur = mt.get("first_error", 0)

    fsdb = meta.fsdb
    nrows = layout_notes(notes, anchors, z0, z1) if notes else {}
    nrow_total = sum(len(v) for v in nrows.values())
    if nrow_total > NOTE_ROWS_WARN:
        note("%d note rows; the first view may not show the signals" % nrow_total)
    # docked height = BUG STORY (story rows, added signals and their rows) on top of the default
    story_rows = list(nrows.get(("story", None), []))
    for s in (groups[0][1] if notes else []):
        story_rows += nrows.get(("added", s), [])
    vh = 489 + 25 * (len(groups[0][1]) if notes else 0)
    vh += sum(max(b["h"] for b in row) + 20 for row in story_rows)
    vh = min(NOTE_VIEW_H_MAX, vh)
    out = [RC_HEAD % {"fsdb": fsdb, "z0": z0, "z1": z1, "cur": cur, "vh": vh}]
    cols = {"divergence": RC_RED}
    for t, lab in markers:
        out.append("userMarker %d %s %s long_dashed\n" % (t, lab, cols.get(lab, RC_YELLOW)))
    out.append(RC_MID)
    done = set()

    def emit_notes(key):
        if key in nrows and key not in done:
            done.add(key)
            out.append(note_rows_text(_note_legend(*key), nrows[key]))

    first = True
    for gi, (name, sigs, red, _, _) in enumerate(groups):
        out.append('addGroup "%s"\n' % name)
        if first:
            out.append('activeDirFile "" "%s"\n' % fsdb)
            first = False
        story = bool(notes) and gi == 0
        if story:
            emit_notes(("story", None))
        for s in sigs:
            cid = colors.get(s) or (RC_RED if red else None)
            opt = ("-c %s -ls solid -lw 1 " % cid) if cid else ""
            bus = (widths.get(s) or 0) > 1
            out.append("addSignal %s-h 25 %s%s\n" % (opt, "-UNSIGNED -HEX " if bus else "", "/" + s.replace(".", "/")))
            emit_notes(("added", s) if story else ("signal", s))
        if not story:
            emit_notes(("group", name))
    if dropped:
        out.append("; dropped (more than %d signals): %s\n" % (RC_MAX_SIGNALS, " ".join(dropped)))
    out.append(RC_TAIL)

    rc_sigs = list(collections.OrderedDict.fromkeys(s for g in groups for s in g[1]))
    asked = [s for _, sl in extra for s in sl] + ([o.rst] if o.rst else [])
    unverified = [s for s in collections.OrderedDict.fromkeys(asked) if s not in inputs]
    summary = collections.OrderedDict(
        [
            ("groups", "%d\t%s" % (len(groups), " | ".join(g[0] for g in groups))),
            ("signals", str(len(rc_sigs))),
            ("markers", " ".join("%s@%s" % (lab, scale.fmt(t)) for t, lab in markers) or "(none)"),
            ("notes", str(len(notes))),
            ("dropped", " ".join(dropped) or "(none)"),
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
    p.add_argument("--timeline", action="append", metavar="TSV", help="fsdbq timeline output (repeatable)")
    p.add_argument("--errors", metavar="ERR", help="fsdbq errors output: the ERROR group")
    p.add_argument("--seen", action="append", metavar="FILE", help="fsdbq value/sample/changes output (repeatable)")
    p.add_argument("--rst", help="reset signal for the CLK_RST group")
    p.add_argument("--group", action="append", metavar="NAME=s1,s2", help="extra group, names written verbatim")
    p.add_argument("--marker", action="append", metavar="T:LABEL",
                   help="userMarker; labels first_error / divergence are special (max 3)")
    p.add_argument("--note", nargs=2, action="append", metavar=("WHERE", "TEXT"),
                   help="WHERE = T or T1..T2, optionally @SIGNAL or @GROUP; one short ASCII sentence")
    p.add_argument("--color", action="append", metavar="COLOR=s1,s2",
                   help="color these rc rows (%s or ID_...)" % "|".join(PLAIN_COLORS))
    p.add_argument("-o", dest="out", metavar="OUT", help="the rc file to write")
    # options of the old `fsdbq rc`, answered with what to do instead (spec 9.2)
    p.add_argument("fsdb", nargs="?", help=argparse.SUPPRESS)
    p.add_argument("--clk", help=argparse.SUPPRESS)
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
            raise RcError("%s is not needed: fsdbq timeline and errors already read it" % opt)
    if o.log:
        d = os.path.dirname(o.out or "") or "."
        words = list(argv)
        i = words.index("--log") if "--log" in words else None
        if i is not None:
            del words[i : i + 2]
        else:  # --log=X
            words = [w for w in words if not w.startswith("--log=")]
        err_tsv = os.path.join(d, "err.tsv")
        raise RcError(
            "--log moved to fsdbq errors",
            tries=[
                "%s errors %s > %s" % (fsdbq_prog(), shell_quote(o.log), shell_quote(err_tsv)),
                command(words + ["--errors", err_tsv]),
            ],
        )


def run(argv):
    o = build_parser().parse_args(argv)
    legacy(o, argv)
    if os.environ.get("FSDBRC_FAULT") == "internal":  # test hook: the internal-error path
        raise RuntimeError("fault injected")
    if not o.timeline:
        raise RcError("give at least one --timeline TSV (fsdbq timeline ... | tee TSV)", usage=True)
    if not o.out:
        raise RcError("give -o OUT, the rc file to write", usage=True)
    tls, meta = [], None
    for path in o.timeline:
        m, rows = read_timeline(path)
        if meta is None:
            meta, first = m, path
        elif (m.fsdb, m.scale.text, m.begin, m.end) != (meta.fsdb, meta.scale.text, meta.begin, meta.end):
            raise RcError("%s: '# fsdb' differs from %s" % (path, first))
        elif (m.clk, m.period) != (meta.clk, meta.period):
            raise RcError("%s: '# at' clock differs from %s" % (path, first))
        tls.append(rows)
    if o.clk:
        if o.clk != meta.clk:
            raise RcError("--clk %s differs from the timeline clock %s" % (o.clk, meta.clk))
        note("clock comes from the timeline")
    if o.fsdb:
        if os.path.abspath(o.fsdb) != meta.fsdb:
            raise RcError("FSDB %s differs from the timeline's %s" % (o.fsdb, meta.fsdb))
        note("the FSDB comes from the timeline")
    err = read_errors(o.errors, meta.scale) if o.errors else None
    if err is not None and err.fsdb is not None and err.fsdb != meta.fsdb:
        raise RcError("%s: '# fsdb' differs from %s" % (o.errors, first))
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
    text, summary = gen_rc(o, meta, tls, err, seen, markers)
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
