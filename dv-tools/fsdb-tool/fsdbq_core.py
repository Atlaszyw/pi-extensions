"""fsdbq_core -- the parts of fsdbq that need no pynpi: exit codes, the
error format, the command runner, the command-line definition and its
checks, and the comment lines printed before a table. fsdb_tool.py and
objq.py import it; test_fsdbq_core.py and test_skill_docs.py run it without
Verdi. Python 3.6 compatible.
"""

import argparse
import difflib
import errno
import io
import os
import re
import shlex
import sys
import traceback

# ---------------------------------------------------------------- exit codes
# By what the caller does next (spec 7.1).
EXIT_OK = 0  # success, also when nothing matched
EXIT_USAGE = 1  # the command is written wrong: fix it as stderr says
EXIT_NOT_FOUND = 2  # a name is not in the FSDB
EXIT_NO_DEP = 3  # no design database: slang and the KDB (objq: the fsdbobj helper)
EXIT_ENV = 4  # license, FSDB file, server or internal failure
EXIT_UNRESOLVED = 5  # rc_verify only: names Verdi could not resolve

EXIT_DOC = [
    (0, "ok, also when nothing matched", "use the output"),
    (
        1,
        "the command is written wrong",
        "fix it as stderr says; a `try:` line is the corrected command, run it as printed",
    ),
    (
        2,
        "a name is not in the FSDB",
        "use a `did you mean:` name; none close: the signal was not dumped "
        "(debugging-with-waveforms `preparing-dumps.md`)",
    ),
    (3, "no design database (slang and the KDB both unavailable)", "`preparing-dumps.md`"),
    (
        4,
        "license, FSDB file or tool failure",
        "retry once; still failing: report it, do not change the command",
    ),
]


def render_exit_table():
    """EXIT_DOC as the Markdown table fsdb-tool's SKILL.md carries verbatim."""
    out = ["| Exit | Meaning | Do next |", "|---|---|---|"]
    out += ["| %d | %s | %s |" % row for row in EXIT_DOC]
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- errors


class QError(Exception):
    """A command that cannot be answered as written (or a name / dependency
    problem): code is the exit code, msg one line. near: close names for
    'did you mean:'; usage: print this subcommand's usage line; fix:
    (argv token, [replacements]) for 'try:' lines; tries: whole commands."""

    def __init__(self, code, msg, near=(), usage=False, fix=None, tries=()):
        Exception.__init__(self, msg)
        self.code = code
        self.msg = msg
        self.near = list(near)
        self.usage = usage
        self.fix = fix
        self.tries = list(tries)


_SAFE = re.compile(r"^[A-Za-z0-9_./@:=,+%-]+$")


def shell_quote(s):
    """s as one bash word, quoted as lightly as possible."""
    if s and _SAFE.match(s):
        return s
    if "'" not in s:
        return "'%s'" % s
    if not re.search(r"[\"$`\\!]", s):
        return '"%s"' % s
    return shlex.quote(s)


def try_lines(err, argv, prog):
    """The corrected commands for err: argv with err.fix applied (each
    replacement of the first argv element equal to the fixed token), then
    err.tries; at most two."""
    out = []
    if err.fix:
        old, news = err.fix
        # the token itself, or the value of an --opt=VALUE word
        i = argv.index(old) if old in argv else next(
            (k for k, w in enumerate(argv) if w.startswith("-") and w.endswith("=" + old)), None)
        if i is not None:
            for n in news:
                word = n if argv[i] == old else argv[i][: len(argv[i]) - len(old)] + n
                words = argv[:i] + [word] + argv[i + 1 :]
                out.append(" ".join([prog] + [shell_quote(w) for w in words]))
    out += err.tries
    return out[:2]


def _cmd(argv, usage=None):
    return argv[0] if argv and argv[0] in (USAGE if usage is None else usage) else None


def format_error(err, argv, prog, tool="fsdbq", usage=None):
    """The stderr block for err (spec 7.2), newline-terminated. tool names
    the program in the prefix; usage is {cmd: usage line} (default: USAGE)."""
    usage = USAGE if usage is None else usage
    cmd = _cmd(argv, usage)
    pre = "%s %s" % (tool, cmd) if cmd else tool
    lines = ["%s: error: %s" % (pre, err.msg)]
    if err.near:
        lines.append("did you mean: " + " ".join(err.near[:5]))
    if err.usage and cmd:
        lines.append("usage: " + usage[cmd])
    lines += ["try: " + t for t in try_lines(err, argv, prog)]
    return "\n".join(lines) + "\n"


def format_internal(argv, ex, tool="fsdbq", usage=None):
    """One line for an exception no code path expected."""
    cmd = _cmd(argv, usage)
    msg = str(ex).strip().splitlines()
    return "%s: internal error: %s: %s\n" % (
        "%s %s" % (tool, cmd) if cmd else tool,
        type(ex).__name__,
        msg[0] if msg else "",
    )


# ---------------------------------------------------------------- running a command


def run_main(argv, run, tool, usage, prog, debug_env):
    """Run one command, run(argv) -> exit code (fsdbq's and objq's main);
    return its exit code. stdout is buffered and written only when the
    command succeeds ('# note:'/'#' lines first); a QError writes the error
    block (format_error: tool, usage; try: lines start with prog) and the
    notes to stderr, nothing to stdout; any other exception is one 'internal
    error' line, exit 4 ($debug_env=1: the traceback too). SystemExit
    (argparse -h) keeps what was printed."""
    reset_head()
    real = sys.stdout
    buf = sys.stdout = io.StringIO()

    def internal(ex):  # called inside the except block: print_exc shows ex
        if os.environ.get(debug_env) == "1":
            traceback.print_exc()
        sys.stderr.write(format_internal(argv, ex, tool=tool, usage=usage))
        sys.stderr.flush()
        return EXIT_ENV

    def flush():
        """Write the buffered result: 0, or EXIT_ENV after the internal-error
        line. A reader that went away (| head, | true) is not an error of
        the command; any other write failure is."""
        try:
            try:
                real.write(head_text() + buf.getvalue())
                real.flush()
            except (BrokenPipeError, IOError, OSError) as ex:
                if getattr(ex, "errno", None) != errno.EPIPE:
                    raise
                _drop_stdout(real)
        except Exception as ex:  # noqa: BLE001 -- e.g. UnicodeEncodeError on a log message
            return internal(ex)
        return 0

    try:
        try:
            rc = run(argv)
        finally:
            sys.stdout = real
    except QError as ex:
        sys.stderr.write(format_error(ex, argv, prog, tool=tool, usage=usage) + notes_text())
        sys.stderr.flush()
        return ex.code
    except SystemExit as ex:
        return flush() or exit_code(ex)
    except Exception as ex:  # noqa: BLE001 -- one line instead of a traceback
        return internal(ex)
    return flush() or rc


def _drop_stdout(stream):
    """The reader of stream is gone: point its descriptor at /dev/null so the
    final flushes at exit do not fail again."""
    try:
        os.dup2(os.open(os.devnull, os.O_WRONLY), stream.fileno())
    except (OSError, ValueError, AttributeError):
        pass


def exit_code(ex):
    """SystemExit -> process exit code; a message goes to stderr as code 1."""
    if isinstance(ex.code, str):
        sys.stderr.write(ex.code + "\n")
        return 1
    return ex.code or 0


# ---------------------------------------------------------------- time / value cells

_UNIT_FS = {"fs": 1, "ps": 10**3, "ns": 10**6, "us": 10**9, "ms": 10**12, "s": 10**15}


class Clock(object):
    """FSDB time unit. One tick = mult x unit, where unit is the largest of
    s..fs that holds a whole number of ticks (1ps -> ps x1, 10ps -> ps x10,
    1ns -> ns x1). Times print as '<integer><unit>' (R1)."""

    def __init__(self, scale_unit):
        m = re.match(r"^\s*([\d.]+)\s*([a-z]+)\s*$", scale_unit)
        if not m or m.group(2) not in _UNIT_FS:
            raise QError(EXIT_ENV, "unsupported FSDB scale unit: %r" % scale_unit)
        self.text = scale_unit.strip()
        self.unit_fs = float(m.group(1)) * _UNIT_FS[m.group(2)]
        fs = int(round(self.unit_fs))
        if fs < 1 or abs(fs - self.unit_fs) > 1e-6:
            raise QError(EXIT_ENV, "unsupported FSDB scale unit: %r" % scale_unit)
        self.unit = next(u for u in ("s", "ms", "us", "ns", "ps", "fs") if fs % _UNIT_FS[u] == 0)
        self.mult = fs // _UNIT_FS[self.unit]

    def show(self, t):
        """ticks -> integer in self.unit."""
        return t * self.mult

    def fmt(self, t):
        """ticks -> '2094999ps' (R1)."""
        return "%d%s" % (self.show(t), self.unit)

    text_at = fmt


# ---------------------------------------------------------------- time arguments (spec 6.1)
# <term>([+-]<term>)*, a term = <number><unit>, unit fs ps ns us ms s cyc. A
# leading sign makes it relative (-b/-e from @T). Evaluated left to right in
# integer femtoseconds; +Ncyc / -Ncyc moves to the Nth rising edge of --clk
# strictly after / before the value so far.

import collections  # noqa: E402

TSpec = collections.namedtuple("TSpec", "text rel terms")  # terms: [(sign, value, unit)]
_TERM = re.compile(r"([+-]?)(\d+(?:\.\d+)?)([A-Za-z]*)")
_TIME_UNITS = ("fs", "ps", "ns", "us", "ms", "s", "cyc")


class EdgeShort(Exception):
    """Fewer than |n| rising edges after/before tick base: have were found."""

    def __init__(self, have, base, n):
        Exception.__init__(self, "only %d rising edges" % have)
        self.have = have
        self.base = base
        self.n = n


def _exact_fs(num, unit, text):
    """'2094.999', 'ns' -> 2094999000 (exact integer fs)."""
    whole, _, frac = num.partition(".")
    u = _UNIT_FS[unit]
    fs = int(whole) * u
    if frac:
        f = int(frac) * u
        if f % (10 ** len(frac)):
            raise QError(EXIT_USAGE, "bad time '%s': finer than 1fs" % text)
        fs += f // (10 ** len(frac))
    return fs


def parse_tspec(text):
    """A time argument -> TSpec. A leading '@' is dropped. QError (exit 1)
    for bad syntax, a number without a unit (only '0' may be bare), a cyc
    term first in an absolute time, or digits finer than 1fs."""
    body = text[1:] if text.startswith("@") else text
    if re.match(r"^\d+(?:\.\d+)?$", body):
        if float(body) != 0:
            raise QError(EXIT_USAGE, "bad time '%s': give a unit" % text)
        return TSpec(text, False, [(1, 0, "fs")])
    terms, pos = [], 0
    while pos < len(body):
        m = _TERM.match(body, pos)
        if not m or m.end() == pos or (pos and not m.group(1)):
            raise QError(EXIT_USAGE, "bad time '%s' (write e.g. 2095000ps, @T-1ps, @T+1cyc)" % text)
        sign, num, unit = m.groups()
        if not unit:
            raise QError(EXIT_USAGE, "bad time '%s': every term needs a unit" % text)
        if unit not in _TIME_UNITS:
            raise QError(EXIT_USAGE, "bad time '%s': unknown unit '%s' (fs ps ns us ms s cyc)" % (text, unit))
        if unit == "cyc":
            if "." in num:
                raise QError(EXIT_USAGE, "bad time '%s': cyc counts whole edges" % text)
            value = int(num)
            if value == 0:
                raise QError(EXIT_USAGE, "bad time '%s': 0cyc moves no edge (write +1cyc, or drop it)" % text)
        else:
            value = _exact_fs(num, unit, text)
        terms.append((-1 if sign == "-" else 1, value, unit))
        pos = m.end()
    if not terms:
        raise QError(EXIT_USAGE, "bad time '%s' (write e.g. 2095000ps)" % text)
    rel = body[0] in "+-"
    if not rel and terms[0][2] == "cyc":
        raise QError(EXIT_USAGE, "bad time '%s': start from a time, e.g. @2095000ps+1cyc" % text)
    return TSpec(text, rel, terms)


def eval_tspec(spec, clock, anchor=None, edge=None, up=False):
    """TSpec -> ticks. anchor (ticks) starts a relative spec; edge(x, n) gives
    the nth rising edge strictly after tick x (n > 0) or the |n|th strictly
    before it (n < 0), raising EdgeShort. The result is the tick at or
    before the value (at or after it with up, for -b)."""
    ufs = int(round(clock.unit_fs))
    if spec.rel:
        if anchor is None:
            raise QError(EXIT_USAGE, "%s is relative: give @T" % spec.text)
        value = anchor * ufs
    else:
        value = 0
    for sign, v, unit in spec.terms:
        if unit != "cyc":
            value += sign * v
            continue
        if edge is None:
            raise QError(EXIT_USAGE, "cyc needs --clk")
        base = value // ufs if sign > 0 else -((-value) // ufs)  # floor / ceil in ticks
        value = edge(base, sign * v) * ufs
    if value < 0:
        raise QError(EXIT_USAGE, "%s is negative" % spec.text)
    return -((-value) // ufs) if up else value // ufs


def bare_fix(token, clock, begin, end):
    """Replacements for a time token given without a unit: token+'ns' and
    token+'ps', only those inside the dump when one of them is."""
    num = token.lstrip("@")
    cands = [token + u for u in ("ns", "ps")]
    inside = [c for c, u in zip(cands, ("ns", "ps")) if begin <= _exact_fs(num, u, token) // int(round(clock.unit_fs)) <= end]
    return inside or cands


def check_at(t, begin, end, text, clock):
    """@T must lie in the dump: QError (exit 1) naming T, its value and the bound."""
    if t > end:
        raise QError(EXIT_USAGE, "%s = %s is past end %s" % (text, clock.fmt(t), clock.fmt(end)))
    if t < begin:
        raise QError(EXIT_USAGE, "%s = %s is before begin %s" % (text, clock.fmt(t), clock.fmt(begin)))


def clip_window(b, e, begin, end, clock):
    """-> (b, e, clipped) with the window cut to the dump; QError (exit 1) when
    it begins after it ends or misses the dump."""
    if b > e:
        raise QError(EXIT_USAGE, "window begin %s is after end %s" % (clock.fmt(b), clock.fmt(e)))
    if b > end or e < begin:
        raise QError(
            EXIT_USAGE,
            "window %s..%s is outside the dump %s..%s"
            % (clock.fmt(b), clock.fmt(e), clock.fmt(begin), clock.fmt(end)),
        )
    nb, ne = max(b, begin), min(e, end)
    return nb, ne, (nb, ne) != (b, e)


# ---------------------------------------------------------------- value arguments (spec 6.2)

_VLIT = re.compile(r"^(\d*)'([hdbHDB])([0-9a-fA-F_xzXZ]+)$")


def parse_number(text, ctx):
    """A number in find --eq (ctx 'eq') or sample --when (ctx 'when') -> int,
    or None when it is not written as a number (an enum literal name, a
    value as printed). Verilog literals (16'h97d1, 'h97d1, 8'd23, 4'b1101),
    0x97d1 and one digit are numbers; bare hex with a letter (97d1) is hex
    in --eq and refused in --when; digits only, 10 or more, are ambiguous
    and refused; x/z digits are refused (find --x)."""
    t = text.strip()
    if "(" in t or "{" in t:  # a value as printed: 2'h2(RUN), {a=4'h5,...}
        return None
    m = _VLIT.match(t)
    if m:
        digits = m.group(3).replace("_", "").lower()
        if re.search(r"[xz]", digits):
            raise QError(EXIT_USAGE, "value '%s' has x/z: use find --x" % text)
        try:
            return int(digits, {"h": 16, "d": 10, "b": 2}[m.group(2).lower()])
        except ValueError:
            raise QError(EXIT_USAGE, "bad literal '%s'" % text)
    if re.match(r"^0[xX][0-9a-fA-F]+$", t):
        return int(t, 16)
    if re.match(r"^\d$", t):
        return int(t)
    if re.match(r"^\d+$", t):
        raise QError(
            EXIT_USAGE,
            "ambiguous value '%s': write 'h%s (hex) or 'd%s (decimal)" % (t, t, t),
            fix=(text, ["'h" + t, "'d" + t]),
        )
    if re.match(r"^[0-9a-fA-F]+$", t):  # bare hex with a letter (digits only is handled above)
        if ctx == "eq":
            return int(t, 16)
        raise QError(EXIT_USAGE, "bare hex '%s' in --when: write 'h%s" % (t, t), fix=(text, ["'h" + t]))
    if re.match(r"^\d", t):
        if re.search(r"[xzXZ]", t):
            raise QError(EXIT_USAGE, "value '%s' has x/z: use find --x" % text)
        raise QError(EXIT_USAGE, "bad number '%s'" % text)
    return None


_TOK = re.compile(
    r"\s*(\|\||&&|==|!=|!|\(|\)|0[xX][0-9a-fA-F]+|\d*'[hdbHDB][0-9a-fA-F_xzXZ]+"
    r"|\d+[A-Za-z_]\w*|\d+|[A-Za-z_$][\w$.\[\]:@]*)"
)


class When(object):
    """Tiny boolean filter for sample --when: names, numbers (parse_number
    'when' rules), == != && || ! ( ). Unknown (x/z) operands make the result
    unknown, and unknown counts as false. A refused number gets a fix for
    the whole expression (it is one argv word)."""

    def __init__(self, text):
        self.text = text
        self.toks, self.nums = [], {}
        pos = 0
        body = text.strip()
        while pos < len(body):
            m = _TOK.match(body, pos)
            if not m or m.end() == pos:
                raise QError(EXIT_USAGE, "bad --when near: %r" % body[pos:])
            tok = m.group(1)
            if tok[0].isdigit() or tok[0] == "'":
                try:
                    self.nums[len(self.toks)] = parse_number(tok, "when")
                except QError as ex:
                    if ex.fix:
                        a, b = m.start(1), m.end(1)
                        ex.fix = (text, [body[:a] + n + body[b:] for n in ex.fix[1]])
                    raise
            self.toks.append(tok)
            pos = m.end()
        self.names = [t for i, t in enumerate(self.toks) if i not in self.nums and re.match(r"^[A-Za-z_$]", t)]
        for t in self.names:
            if t in ("and", "or", "not"):
                raise QError(EXIT_USAGE, "--when uses && || ! (not and/or/not): %r" % text)
            if "." not in t:
                raise QError(
                    EXIT_USAGE,
                    "--when name '%s' is not a full signal path (compare an enum by its number, e.g. == 2'h2)" % t,
                )
        self.eval(None)  # dry parse: a syntax error is exit 1 before any name is looked up

    def eval(self, env):
        self.i = 0
        self.env = env
        v = self._or()
        if self.i != len(self.toks):
            raise QError(EXIT_USAGE, "bad --when: trailing %r" % self.toks[self.i])
        return v is not None and v != 0

    def _peek(self):
        return self.toks[self.i] if self.i < len(self.toks) else None

    def _or(self):
        v = self._and()
        while self._peek() == "||":
            self.i += 1
            r = self._and()
            if v or r:
                v = 1
            elif v is None or r is None:
                v = None
            else:
                v = 0
        return v

    def _and(self):
        v = self._not()
        while self._peek() == "&&":
            self.i += 1
            r = self._not()
            if v == 0 or r == 0:
                v = 0
            elif v is None or r is None:
                v = None
            else:
                v = 1
        return v

    def _not(self):
        if self._peek() == "!":
            self.i += 1
            v = self._not()
            return None if v is None else int(not v)
        return self._cmp()

    def _cmp(self):
        v = self._atom()
        op = self._peek()
        if op in ("==", "!="):
            self.i += 1
            r = self._atom()
            if v is None or r is None:
                return None
            return int((v == r) if op == "==" else (v != r))
        return v

    def _atom(self):
        t = self._peek()
        if t is None:
            raise QError(EXIT_USAGE, "bad --when: unexpected end")
        i = self.i
        self.i += 1
        if t == "(":
            v = self._or()
            if self._peek() != ")":
                raise QError(EXIT_USAGE, "bad --when: missing )")
            self.i += 1
            return v
        if t in ("||", "&&", "==", "!=", ")"):
            raise QError(EXIT_USAGE, "bad --when: %r where a name or number belongs" % t)
        if i in self.nums:
            return self.nums[i]
        if self.env is None:  # the dry parse in __init__
            return 0
        return to_int(self.env[t])


# ---------------------------------------------------------------- offsets (spec 5.2)


def cyc_offset(edges, a, t):
    """Signed rising-edge count from anchor a to t over the sorted tick list
    edges: t > a counts (a, t], t < a counts (t, a] negated, t == a is 0.
    An event between two edges counts to the earlier one."""
    import bisect

    if t > a:
        return bisect.bisect_right(edges, t) - bisect.bisect_right(edges, a)
    if t < a:
        return -(bisect.bisect_right(edges, a) - bisect.bisect_right(edges, t))
    return 0


def fmt_rel(mode, v, clock):
    """A rel cell: cyc -> -9cyc / 0cyc / +3cyc; time (v = tick difference) ->
    -90000ps / +0ps, which pastes after the anchor as a time argument."""
    if mode == "cyc":
        return "0cyc" if v == 0 else "%+dcyc" % v
    return "%+d%s" % (clock.show(v), clock.unit)


def rel_mode(given, has_anchor, has_clk):
    """--rel value -> 'cyc', 'time' or None (no rel column). Default: cyc
    with @T and --clk, time with @T alone, none without @T."""
    if given == "cyc" and not has_clk:
        raise QError(EXIT_USAGE, "--rel cyc needs --clk")
    if not has_anchor:
        if given in ("cyc", "time"):
            note("--rel needs @T; no rel column")
        return None
    if given == "none":
        return None
    return given or ("cyc" if has_clk else "time")


def fmt_fs(fs):
    """Femtoseconds -> R1 text without an FSDB: ps when whole, else fs."""
    return "%dps" % (fs // 1000) if fs % 1000 == 0 else "%dfs" % fs


def none_in(b, e, clock):
    """The no-rows line of a window command (R4)."""
    return "(none in %s..%s)" % (clock.fmt(b), clock.fmt(e))


class EVal(str):
    """A value read from an enum, struct or array signal. The string is the
    raw BinStrVal bits, so every comparison works as before; .enum is the
    EnumStrVal text read at the same time (an enum: the literal name, or None
    when the value is not a declared literal; a struct/array: the same braces
    as the bits, e.g. '{,DONE,}'); .names is the field-name tree of a
    struct/array (member_names), None for an enum."""

    def __new__(cls, bits, enum=None, names=None):
        v = str.__new__(cls, bits)
        v.enum = enum
        v.names = names
        return v


_BITS = re.compile(r"^[01xzXZ]+$")


def has_x(bits):
    return bool(bits) and any(c in "xzXZ" for c in bits)


def to_int(bits):
    if bits is None or has_x(bits) or not re.match(r"^[01]+$", bits):
        return None
    return int(bits, 2)


def fmt_bits(bits, radix="hex"):
    """One bit vector (BinStrVal, MSB first) -> R2: one bit 0/1/x/z; wider
    <w>'h<hex> (nibbles padded at the top; a nibble holding x/z prints x/z)
    or, radix bin, <w>'b<bits>. Anything that is not a bit vector (string,
    real) comes back unchanged."""
    if bits is None:
        return ""
    if not _BITS.match(bits):
        return str(bits)
    bits = str(bits).lower()
    w = len(bits)
    if w == 1:
        return bits
    if radix == "bin":
        return "%d'b%s" % (w, bits)
    padded = "0" * ((-w) % 4) + bits
    out = []
    for i in range(0, len(padded), 4):
        nib = padded[i : i + 4]
        if "x" in nib:
            out.append("x")
        elif "z" in nib:
            out.append("z")
        else:
            out.append("%x" % int(nib, 2))
    return "%d'h%s" % (w, "".join(out))


def split_braces(s):
    """'{0101,{1,0},1}' -> ['0101', ['1', '0'], '1']. A string without a
    leading '{' comes back unchanged; empty items stay ''. IndexError on
    unbalanced braces."""
    if not s or s[0] != "{":
        return s
    stack, tok, closed = [[]], [], False
    for c in s:
        if c == "{":
            stack.append([])
            tok = []
        elif c in ",}":
            if not closed:
                stack[-1].append("".join(tok))
            tok, closed = [], False
            if c == "}":
                done = stack.pop()
                stack[-1].append(done)
                closed = True
        else:
            tok.append(c)
    return stack[0][0]


def fmt_comp(bits, enums, names, radix):
    """label=value for each field of a struct/array value; bits and enums
    are split_braces trees, names a member_names tree. ValueError when the
    shapes disagree."""
    if not isinstance(bits, list) or len(bits) != len(names):
        raise ValueError("shape")
    if enums is not None and len(enums) != len(bits):
        enums = None
    parts = []
    for i, (label, sub) in enumerate(names):
        b = bits[i]
        e = enums[i] if enums is not None else None
        if sub is not None:
            v = fmt_comp(b, e if isinstance(e, list) else None, sub, radix)
        else:
            if isinstance(b, list):
                raise ValueError("shape")
            v = fmt_bits(b, radix)
            if e and not isinstance(e, list) and not has_x(b):
                v = "%s(%s)" % (v, e)
        parts.append("%s=%s" % (label, v))
    return "{" + ",".join(parts) + "}"


def fmt_val(bits, radix="hex"):
    """A value as printed (R2). An enum value (EVal) gets its literal name
    appended: 2'h2(RUN); a struct/array value is listed by field:
    {a=4'h5,s=2'h3(DONE),b=1}, {[0]=8'h11,[1]=8'h22}."""
    names = getattr(bits, "names", None)
    if names is not None:
        et = split_braces(bits.enum) if bits.enum else None
        try:
            return fmt_comp(split_braces(str(bits)), et if isinstance(et, list) else None, names, radix)
        except (ValueError, IndexError):
            return str(bits)  # shapes disagree: the raw value, as before
    num = fmt_bits(bits, radix)
    name = getattr(bits, "enum", None)
    if name and not has_x(bits):
        return "%s(%s)" % (num, name)
    return num


def rel_path(path, base):
    """R5 for one file path: relative when it lies under base (the caller's
    cwd), else unchanged."""
    if not path or not base:
        return path
    base = base.rstrip("/") or "/"
    pre = base if base.endswith("/") else base + "/"
    return path[len(pre) :] if path.startswith(pre) else path


def rel_loc(loc, base):
    """file:line text (R5): each file under base written relative to it;
    line numbers and '...(+N)' untouched."""
    if not loc or not base:
        return loc
    return ",".join(rel_path(tok, base) if ":" in tok else tok for tok in loc.split(","))


def emit(header, rows, max_rows, empty="(none)"):
    """TSV: header, rows (an empty or None cell prints '-', R3), the 'empty'
    line when there is no row (R4), '... N more' past max_rows."""
    w = sys.stdout.write
    w("\t".join(header) + "\n")
    n = 0
    extra = 0
    for r in rows:
        if max_rows and n >= max_rows:
            extra += 1
            continue
        w("\t".join("-" if c is None or c == "" else str(c) for c in r) + "\n")
        n += 1
    if not n and not extra:
        w(empty + "\n")
    if extra:
        w("... %d more (narrow with -b/-e or raise --max)\n" % extra)


# Every column (or key) each command can print, whether or not it shows in
# a given call (rel needs an anchor, signal several SIGs). test_skill_docs
# checks the docs' column names against it.
COLS = {
    "info": ["file", "unit", "begin", "end", "top"],
    "scopes": ["scope", "module"],
    "sigs": ["signal", "width"],
    "value": ["signal", "value"],
    "changes": ["time", "rel", "signal", "value"],
    "sample": ["edge", "time", "rel"],
    "find": ["time", "rel", "value"],
    "xscan": ["signal", "x_since", "rel", "value"],
    "last-activity": ["signal", "last_change", "rel", "value"],
    "sva": ["edge", "time", "rel"],
    "state": ["signal", "kind", "last_change", "rel", "value"],
    "hs": [
        "transfers",
        "first_transfer",
        "last_transfer",
        "longest_stall_cycles",
        "longest_stall_begin",
        "longest_stall_end",
        "pending_at_end",
    ],
    "drivers": ["signal", "kind", "file:line", "statement", "reads"],
    "loads": ["signal", "kind", "file:line", "statement", "drives"],
    "fanin": ["time", "rel", "signal", "value", "role", "file:line"],
    "xtrace": ["depth", "signal", "changed", "rel", "file:line", "cause"],
    "path": ["stage", "kind", "signal", "file:line", "statement", "ctrl"],
    "timeline": [
        "stage",
        "kind",
        "signal",
        "value",
        "produced",
        "produced_rel",
        "inputs@produce",
        "expected_cyc",
        "actual_cyc",
        "loc",
        "note",
    ],
    "errors": [
        "row", "time", "sev", "id", "component", "checker", "fields", "message",
        "count", "first", "last",
        "vif_signal", "fsdb_path", "dut_signal", "via", "dut_via",
    ],
}


# ---------------------------------------------------------------- comments
# Lines printed before the header: '# note: ...' (hints that change how to
# read the result, never on stderr) first, then '# ...' metadata.

_HEAD = {"notes": [], "comments": []}


def reset_head():
    _HEAD["notes"] = []
    _HEAD["comments"] = []


def note(text):
    line = "# note: " + text
    if line not in _HEAD["notes"]:
        _HEAD["notes"].append(line)


def comment(text):
    _HEAD["comments"].append("# " + text)


def notes_text():
    """The '# note:' lines alone: a failed command appends them to its stderr
    block, since a hint (e.g. not an RTL name) may explain the error."""
    return "".join(ln.replace("\t", " ") + "\n" for ln in _HEAD["notes"])


def head_text():
    lines = _HEAD["notes"] + _HEAD["comments"]
    return "".join(ln.replace("\t", " ") + "\n" for ln in lines)


# ---------------------------------------------------------------- command line

USAGE = {
    "info": "fsdbq info FSDB",
    "scopes": "fsdbq scopes FSDB [SCOPE] [--depth N] [--max N]",
    "sigs": "fsdbq sigs FSDB SCOPE [--grep TEXT | --re REGEX] [--depth N] [--max N]",
    "value": "fsdbq value FSDB SIG... @T [--clk C] [--bin] [--max N]",
    "changes": "fsdbq changes FSDB SIG... [@T] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "sample": "fsdbq sample FSDB [--clk C] SIG... [@T] [--post] [--when EXPR] [-b T] [-e T] [--rel cyc|time|none] [--bin] [--max N]",
    "find": "fsdbq find FSDB SIG (--eq V | --x) [@T] [--all] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "xscan": "fsdbq xscan FSDB SCOPE @T [--clk C] [--rel cyc|time|none] [--depth N] [--bin] [--max N]",
    "last-activity": "fsdbq last-activity FSDB SCOPE [@T] [--depth N | --recursive] [--clk C] [--rel cyc|time|none] [--bin] [--max N]",
    "hs": "fsdbq hs FSDB [--clk C] --valid V --ready R [@T] [-b T] [-e T] [--rel cyc|time|none]",
    "objs": "fsdbq objs ...  (removed: objq reads class objects, see the fsdb-class-objects skill)",
    "drivers": "fsdbq drivers FSDB SIG... [--kdb DIR] [--max N]",
    "loads": "fsdbq loads FSDB SIG... [--kdb DIR] [--max N]",
    "fanin": "fsdbq fanin FSDB SIG [@T] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--kdb DIR] [--bin] [--max N]",
    "xtrace": "fsdbq xtrace FSDB SIG @T [--clk C] [--rel cyc|time|none] [--depth N] [--kdb DIR] [--max N]",
    "path": "fsdbq path FSDB SIG [--to SIG] [--max-stages N] [--kdb DIR] [--max N]",
    "timeline": "fsdbq timeline FSDB SIG @T [--clk C] [--follow SIG]... [--stop SIG]... "
    "[--max-stages N] [--rel cyc|time|none] [--kdb DIR] [--bin] [--max N]",
    "rc": "fsdbq rc ...  (removed: fsdbrc writes the signal.rc, see the fsdb-rc skill)",
    "errors": "fsdbq errors LOG [--fsdb FSDB] [--kdb DIR] [--tb TB] [--vif VIF] [--dut DUT] [--first N]",
    "sva": "fsdbq sva FSDB ASSERTION [@T] [-b T] [-e T] [--clk C] [--rel cyc|time|none] [--kdb DIR] [--bin] [--max N]",
    "state": "fsdbq state FSDB SCOPE [@T] [--clk C] [--rel cyc|time|none] [--kdb DIR] [--bin] [--max N]",
}

COMMON = ["--max", "--bin", "--clk", "--at", "-b", "-e", "--rel", "--kdb"]
_W = ["--max", "--bin", "--clk", "--at", "-b", "-e", "--rel"]
USES = {  # the common options each FSDB command uses
    "info": [],
    "scopes": ["--max"],
    "sigs": ["--max"],
    "value": ["--max", "--bin", "--clk", "--at"],
    "changes": _W,
    "find": _W,
    "sample": _W,
    "fanin": _W + ["--kdb"],
    "xscan": ["--max", "--bin", "--clk", "--at", "--rel"],
    "last-activity": ["--max", "--bin", "--clk", "--at", "--rel"],
    "hs": ["--clk", "--at", "-b", "-e", "--rel"],
    "drivers": ["--max", "--kdb"],
    "loads": ["--max", "--kdb"],
    "path": ["--max", "--kdb"],
    "xtrace": ["--max", "--clk", "--at", "--rel", "--kdb"],
    "timeline": ["--max", "--bin", "--clk", "--at", "--rel", "--kdb"],
    "sva": COMMON,
    "state": ["--max", "--bin", "--clk", "--at", "--rel", "--kdb"],
}

EXAMPLES = {  # what -h ends with; test_fsdbq_core parses each
    "info": ["fsdbq info F"],
    "scopes": ["fsdbq scopes F tb_top --depth 1"],
    "sigs": ["fsdbq sigs F tb_top.dut --grep pc", "fsdbq sigs F tb_top.dut --re 'cnt$'"],
    "value": ["fsdbq value F tb_top.dut.a tb_top.dut.b @1234000ps-1ps"],
    "changes": [
        "fsdbq changes F tb_top.dut.a -b 1us -e 3us",
        "fsdbq changes F tb_top.dut.a tb_top.dut.b @2095000ps -b -20cyc -e +2cyc --clk tb_top.clk",
    ],
    "sample": [
        "fsdbq sample F --clk tb_top.clk tb_top.dut.v tb_top.dut.d -b 1us -e 2us",
        "fsdbq sample F --clk tb_top.clk --when 'tb_top.dut.v && tb_top.dut.r' tb_top.dut.d",
    ],
    "find": ["fsdbq find F tb_top.dut.d --eq \"16'h97d1\"", "fsdbq find F tb_top.dut.d --x"],
    "xscan": ["fsdbq xscan F tb_top.dut @2095000ps-1ps"],
    "last-activity": ["fsdbq last-activity F tb_top.dut --depth 1"],
    "hs": ["fsdbq hs F --clk tb_top.clk --valid tb_top.dut.v --ready tb_top.dut.r"],
    "drivers": ["fsdbq drivers F tb_top.dut.a"],
    "loads": ["fsdbq loads F tb_top.dut.a"],
    "fanin": ["fsdbq fanin F tb_top.dut.a -b 1us -e 2us"],
    "xtrace": ["fsdbq xtrace F tb_top.dut.a @2095000ps-1ps"],
    "path": ["fsdbq path F tb_top.dut.a --to tb_top.dut.b"],
    "timeline": ["fsdbq timeline F tb_top.dut.out_data @2095000ps-1ps --clk tb_top.clk"],
    "errors": ["fsdbq errors run.log"],
    "sva": ["fsdbq sva F tb_top.a_out_hold @255000ps", "fsdbq sva F a_out_hold -b 1us -e 2us"],
    "state": ["fsdbq state F tb_top.dut @2095000ps"],
}


def ignored(a):
    """The common options given that a.cmd does not use, in argv order."""
    uses = USES.get(getattr(a, "cmd", None))
    if uses is None:
        return []
    return [o for o in getattr(a, "given", []) if o not in uses]


RC_COLORS = ("red", "orange", "yellow", "green", "cyan", "blue", "purple", "gray")


class _Parser(argparse.ArgumentParser):
    """Every argparse error is a QError (exit 1, this subcommand's usage),
    never argparse's own exit 2 with the top-level usage."""

    def error(self, message):
        raise QError(EXIT_USAGE, message, usage=True)


def build_parser(description=None):
    def P(**kw):
        kw.setdefault("allow_abbrev", False)
        return _Parser(add_help=False, **kw)

    common = P()
    common.add_argument("fsdb", help="FSDB file")
    common.add_argument(
        "--max",
        type=int,
        default=200,
        help="max data rows (0 = unlimited, default 200)",
    )
    common.add_argument(
        "--bin",
        dest="radix",
        action="store_const",
        const="bin",
        default="hex",
        help="binary values",
    )
    win = P()
    win.add_argument("-b", help="window begin (e.g. 100ns; with @T, +/- is relative to it)")
    win.add_argument("-e", help="window end")
    tat = P()  # @T anywhere among the arguments, or --at T
    tat.add_argument("--at", metavar="T", help="the time (same as @T)")
    tclk = P()  # --clk where it is optional: cyc terms and rel cycles
    tclk.add_argument("--clk", help="clock for cyc terms and the rel column")
    trel = P()
    trel.add_argument(
        "--rel",
        choices=("cyc", "time", "none"),
        help="offset column after each time, from @T (default: cyc with --clk, else time)",
    )

    # every FSDB command takes all of these (spec 6.3); one it does not use
    # prints '# note: <cmd> ignores <option>' (USES)
    fcommon = P()
    fcommon.add_argument("fsdb", help="FSDB file")
    fcommon.add_argument("--max", type=int, default=200, help="max data rows (0 = unlimited, default 200)")
    fcommon.add_argument("--bin", dest="radix", action="store_const", const="bin", default="hex", help="binary values")
    fcommon.add_argument("--clk", help="clock: sample/hs/timeline edges, cyc terms, the rel column "
                         "(sample/hs/timeline: default the clock of the signal's register, from the design)")
    fcommon.add_argument("--at", metavar="T", help="the time (same as @T)")
    fcommon.add_argument("-b", help="window begin (e.g. 100ns; with @T, +/- is relative to it)")
    fcommon.add_argument("-e", help="window end")
    fcommon.add_argument(
        "--rel",
        choices=("cyc", "time", "none"),
        help="offset column after each time, from @T (default: cyc with --clk, else time)",
    )
    fcommon.add_argument("--kdb", help="simv.daidir (default: next to the FSDB)")

    p = _Parser(
        prog="fsdbq",
        description=description,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        allow_abbrev=False,
    )
    sub = p.add_subparsers(dest="cmd", parser_class=_Parser)

    def add(name, parents, **kw):
        ex = EXAMPLES.get(name)
        if ex:
            kw.setdefault("epilog", "examples:\n" + "\n".join("  " + e for e in ex))
            kw.setdefault("formatter_class", argparse.RawDescriptionHelpFormatter)
        sp = sub.add_parser(name, parents=parents, allow_abbrev=False, **kw)
        sp.set_defaults(cmd=name)
        return sp

    add("info", [fcommon], help="time range, unit, tops")
    sp = add("scopes", [fcommon], help="scope hierarchy")
    sp.add_argument("scope", nargs="?")
    sp.add_argument("--depth", type=int)
    sp = add("sigs", [fcommon], help="signals under a scope (recursive)")
    sp.add_argument("scope")
    sp.add_argument("--grep", help="substring of the full name (case-sensitive)")
    sp.add_argument("--re", help="regex searched in the full name")
    sp.add_argument("--depth", type=int)
    sp = add("value", [fcommon], help="values at one time: SIG... @T")
    sp.add_argument("items", nargs="+", metavar="SIG")
    sp = add("changes", [fcommon], help="transitions of one or more signals")
    sp.add_argument("sigs", nargs="+", metavar="SIG")
    sp = add(
        "sample",
        [fcommon],
        help="per-rising-edge table (value just BEFORE the edge)",
    )
    sp.add_argument("--post", action="store_true", help="value just after the edge")
    sp.add_argument("--when", help="keep edges where expr holds, e.g. 'a.valid && a.ready'")
    sp.add_argument("sigs", nargs="+")
    sp = add("find", [fcommon], help="first (or --all) time SIG == V or has X")
    sp.add_argument("sig")
    sp.add_argument("--eq", help="hex value (5a), enum literal (RUN), or a value as printed")
    sp.add_argument("--x", action="store_true", help="value contains x/z")
    sp.add_argument("--all", action="store_true")
    sp = add("xscan", [fcommon], help="signals holding x/z at @T, earliest first")
    sp.add_argument("scope")
    sp.add_argument("--depth", type=int)
    sp = add("last-activity", [fcommon], help="last change time per signal, oldest first")
    sp.add_argument("scope")
    sp.add_argument("--depth", type=int, default=0, help="scope levels below SCOPE (default 0: SCOPE only)")
    sp.add_argument("--recursive", dest="depth", action="store_const", const=None, help="every level")
    sp = add("hs", [fcommon], help="valid/ready handshake statistics")
    sp.add_argument("--valid", required=True)
    sp.add_argument("--ready", required=True)
    sp = add(
        "objs",
        [fcommon],
        help="removed: objq reads class objects (no license); exits 1 with the objq command",
    )
    sp.add_argument("items", nargs="*", metavar="OBJ")
    sp.add_argument("--class", dest="cls", help="substring of the class scope")
    sp.add_argument("--grep", help="substring of the object name or UVM path")
    kdb = P()
    kdb.add_argument("--kdb", help="simv.daidir (default: next to the FSDB)")
    tbn = P()
    tbn.add_argument("--tb", default="tb_top", help="testbench top (default tb_top)")
    tbn.add_argument("--vif", help="virtual-interface instance (default <tb>.vif)")
    tbn.add_argument("--dut", help="DUT instance (default <tb>.dut)")
    sp = add("drivers", [fcommon], help="statements driving SIG (file:line)")
    sp.add_argument("sigs", nargs="+", metavar="SIG")
    sp = add("loads", [fcommon], help="statements reading SIG (file:line)")
    sp.add_argument("sigs", nargs="+", metavar="SIG")
    sp = add(
        "fanin",
        [fcommon],
        help="SIG and its driver signals (one level): every change in -b/-e, time order",
    )
    sp.add_argument("sig")
    sp = add(
        "xtrace",
        [fcommon],
        help="follow X on SIG at @T back through drivers to its source",
    )
    sp.add_argument("sig")
    sp.add_argument("--depth", type=int, default=20, help="driver levels to follow (default 20)")
    sp = add(
        "path",
        [fcommon],
        help="static data upstream of SIG (stages, ctrl) from the design",
    )
    sp.add_argument("sig")
    sp.add_argument("--to", help="report register stages to this upstream signal")
    sp.add_argument("--max-stages", dest="max_stages", type=int, default=8)
    sp = add(
        "timeline",
        [fcommon],
        help="one upstream chain of SIG at @T with produce times",
    )
    sp.add_argument("sig")
    sp.add_argument("--follow", action="append", help="switch to this input where read")
    sp.add_argument("--stop", action="append", help="end the chain at this signal")
    sp.add_argument("--max-stages", dest="max_stages", type=int, default=8)
    sp = add(
        "sva",
        [fcommon],
        help="an assertion (full name or a unique suffix): its clock, disable iff and property, "
        "and its signals sampled on its clock (@T: from -8cyc to +1cyc)",
    )
    sp.add_argument("name", metavar="ASSERTION")
    sp = add(
        "state",
        [fcommon],
        help="state machines, counters and pointers under SCOPE (every level): value at @T (default: the end)",
    )
    sp.add_argument("scope")
    sp = add(
        "rc",
        [common, kdb, tbn],
        help="removed: fsdbrc writes the signal.rc (no license, no Verdi); exits 1 with the fsdbrc command",
    )
    sp.add_argument("--timeline", action="append", help="timeline TSV (repeatable)")
    sp.add_argument("--clk", help="clock signal")
    sp.add_argument("--rst", help="reset signal")
    sp.add_argument("--log", help="run.log: add a group for the first error's signals")
    sp.add_argument(
        "--group",
        action="append",
        metavar="NAME=s1,s2",
        help="extra group, names written verbatim (repeatable)",
    )
    sp.add_argument(
        "--marker",
        action="append",
        metavar="T:LABEL",
        help="userMarker; labels first_error / divergence are special (max 3)",
    )
    sp.add_argument(
        "--note",
        nargs=2,
        action="append",
        metavar=("WHERE", "TEXT"),
        help="note: WHERE = T or T1-T2, optional @SIGNAL or @GROUP prefix; ASCII text (repeatable)",
    )
    sp.add_argument(
        "--color",
        action="append",
        metavar="COLOR=SIG,...",
        help="color these signals' rows (%s or ID_...; repeatable)" % "|".join(RC_COLORS),
    )
    sp.add_argument("-o", dest="out", help="output rc file")
    sp.add_argument("--check", action="store_true", help="load the generated rc in headless Verdi")
    sp.add_argument(
        "--verify",
        metavar="RCFILE",
        help="only verify an existing rc (exit 5 unresolved, 4 not run)",
    )
    sp = add(
        "errors",
        [tbn],
        help="UVM/SVA errors of a run.log and the vif signals involved",
    )
    sp.add_argument("log", help="simulation run.log")
    sp.add_argument("--fsdb", help="FSDB (default: novas.fsdb next to the log)")
    sp.add_argument("--kdb", help="simv.daidir (default: next to the FSDB)")
    sp.add_argument("--first", type=int, default=5, help="error rows to list (default 5)")
    sp.set_defaults(log_tool=True)
    return p


# options of the removed `fsdbq rc` that take a value (--note takes two)
_RC_VALUED = ("--timeline", "--clk", "--rst", "--log", "--group", "--marker", "--color", "-o", "--verify",
              "--kdb", "--tb", "--vif", "--dut", "--max")
_RC_DROP = ("--clk", "--kdb", "--tb", "--vif", "--dut", "--max", "--check", "--bin")


def rc_migration(argv, fsdbq_prog, fsdbrc_prog):
    """`fsdbq rc ...` -> QError (exit 1) whose try: lines are the same request
    for fsdbrc: no FSDB argument, no --clk/--check/--kdb/--tb/--vif/--dut;
    --log becomes `fsdbq errors LOG > <dir of -o>/err.tsv` plus --errors;
    a note range T1-T2 becomes T1..T2 (spec 9.2, 9.5)."""
    msg = "rc moved to fsdbrc (no license, no Verdi)"
    words, i, log, out, verify = [], 1, None, None, False
    while i < len(argv):
        w = argv[i]
        name, eq, val = w.partition("=")
        if name == "--note" and i + 2 < len(argv):
            where = re.sub(r"^([^@+-]+)-([^@+-]+)", r"\1..\2", argv[i + 1])
            words += ["--note", where, argv[i + 2]]
            i += 3
            continue
        if name in _RC_VALUED or name in _RC_DROP:
            v = val if eq else (argv[i + 1] if name in _RC_VALUED and i + 1 < len(argv) else None)
            i += 1 if (eq or name not in _RC_VALUED) else 2
            if name == "--log":
                log = v
            elif name == "--verify":
                verify = True
            elif name not in _RC_DROP:
                if name == "-o":
                    out = v
                words += [name, v]
            continue
        if not w.startswith("-") and not words and i == 1:
            i += 1  # the FSDB argument: fsdbrc reads it from the timeline
            continue
        words.append(w)
        i += 1
    if verify:
        return QError(EXIT_USAGE, msg + "; rc --verify is gone: fsdbrc never starts Verdi")
    tries = []
    if log:
        err_tsv = os.path.join(os.path.dirname(out or "") or ".", "err.tsv")
        tries.append("%s errors %s > %s" % (fsdbq_prog, shell_quote(log), shell_quote(err_tsv)))
        words += ["--errors", err_tsv]
    tries.append(" ".join([fsdbrc_prog] + [shell_quote(w) for w in words]))
    return QError(EXIT_USAGE, msg, tries=tries)


_OBJ_NAME = re.compile(r"@\d+\.")  # <obj>@<n>.<field>, [<pkg>::]: a class object field
_OBJQ_SAME = ("value", "changes", "find", "sample")  # objq has them, with fsdbq's options they use


def _drop_options(argv, drop):
    """argv without the options in drop and their values (--opt V, --opt=V)."""
    valued = _valued_options()
    out, i = [], 0
    while i < len(argv):
        w = argv[i]
        name = w.split("=", 1)[0]
        if w.startswith("-") and name in drop:
            i += 1 if ("=" in w or name not in valued) else 2
            continue
        out.append(w)
        i += 1
    return out


def _from_at(at, rel):
    """-b/-e value rel (+/-..., relative to @T at) as one absolute time: at's
    terms, then rel's (5ns and +2cyc: 5ns+2cyc). A bare 0 gets a unit."""
    body = at.lstrip("@")
    if re.match(r"^0+(?:\.0*)?$", body):
        body = "0ns"
    return body + rel


def _objs_words(a):
    """objq words for `fsdbq objs` a: fields of OBJ at @T, else list (its -b/-e
    made absolute, objq list takes no @T); --clk, --max and --bin kept."""
    keep = ["--clk", a.clk] if a.clk else []
    if "--max" in getattr(a, "given", []):
        keep += ["--max", str(a.max)]
    if a.radix == "bin":
        keep.append("--bin")
    if a.items and a.at:
        return ["fields", a.fsdb, a.items[0], "@" + a.at.lstrip("@")] + keep
    words = ["list", a.fsdb]
    for opt, v in (("--class", a.cls), ("--grep", a.grep), ("-b", a.b), ("-e", a.e)):
        if v is not None:
            if opt in ("-b", "-e") and a.at and v[:1] in ("+", "-"):
                v = _from_at(a.at, v)
            words += [opt, v]
    return words + keep


def obj_migration(a, argv, fsdbq_prog, objq_prog):
    """Class objects moved to objq, which needs no license: `fsdbq objs ...`
    or a class object field among the names a reads -> QError (exit 1), else
    None. Only the arguments are looked at, so it runs before the license is
    checked out. try: is the objq command when objq answers the same request
    (objs: list, or fields of OBJ @T; value/changes/find/sample when every
    name, --when's included, is an object field and --clk is not: the same
    words, less the options the fsdbq command ignores, which objq refuses).
    The signature is rc_migration's; no rule here needs fsdbq_prog."""
    if a.cmd == "objs":
        if len(a.items) > 1:
            return QError(EXIT_USAGE, "give at most one object", usage=True)
        return QError(EXIT_USAGE, "class objects moved to objq (no license)",
                      tries=[" ".join([objq_prog] + [shell_quote(w) for w in _objs_words(a)])])
    names = []
    for attr in ("items", "sigs", "sig", "valid", "ready"):
        v = getattr(a, attr, None)
        names += [v] if isinstance(v, str) else (v or [])
    when = getattr(a, "when", None)
    clk = getattr(a, "clk", None)
    if not any(_OBJ_NAME.search(n) for n in names + [when or "", clk or ""]):
        return None  # RTL only (a --when written wrong is left to the command)
    if when:
        names += When(when).names
    objs = [n for n in names + ([clk] if clk else []) if _OBJ_NAME.search(n)]
    if a.cmd not in _OBJQ_SAME:
        return QError(EXIT_USAGE, "class object field has no RTL driver: %s (objq reads class objects)" % objs[0])
    if not all(_OBJ_NAME.search(n) for n in names):
        return QError(EXIT_USAGE, "read RTL signals with fsdbq and class object fields with objq: %s" % objs[0])
    if clk and _OBJ_NAME.search(clk):
        return QError(EXIT_USAGE, "--clk must be an RTL clock, not a class object field: %s" % clk)
    words = _drop_options(argv, set(ignored(a)) | set(["--kdb"]))
    return QError(EXIT_USAGE, "class object fields moved to objq (no license): %s" % objs[0],
                  tries=[" ".join([objq_prog] + [shell_quote(w) for w in words])])


def _subparsers(p):
    for a in p._actions:
        if isinstance(a, argparse._SubParsersAction):
            return a.choices
    return {}


def _options(sp):
    return set(o for o in sp._option_string_actions if o not in ("-h", "--help"))


_NUM = re.compile(r"^-\d")
_TIME_OPTS = ("-b", "-e", "--at")


def _valued_options(p=None):
    p = build_parser() if p is None else p
    out = set()
    for sp in [p] + list(_subparsers(p).values()):
        for o, act in sp._option_string_actions.items():
            if act.nargs != 0:
                out.add(o)
    return out


def extract_at(argv, valued=None):
    """-> (argv without the @T tokens, [@T tokens]). A token starting with '@'
    is a time unless it is the value of an option; a -b/-e/--at value that
    starts with + or - is joined to its option (-b=-2cyc) so argparse does
    not take it for an option."""
    valued = _valued_options() if valued is None else valued
    out, ats, i = [], [], 0
    while i < len(argv):
        tok = argv[i]
        nxt = argv[i + 1] if i + 1 < len(argv) else None
        if tok in _TIME_OPTS and nxt is not None and len(nxt) > 1 and nxt[0] in "+-":
            out.append("%s=%s" % (tok, nxt))
            i += 2
            continue
        if tok.startswith("@") and len(tok) > 1 and not (out and out[-1] in valued):
            ats.append(tok)
        else:
            out.append(tok)
        i += 1
    return out, ats


def parse_argv(argv, description=None, build=None):
    """argv (without the program name) -> Namespace with .cmd; QError (exit
    1) for anything written wrong, with near names / the owning subcommand
    for an option this subcommand does not have."""
    p = (build or build_parser)(description)
    subs = _subparsers(p)
    if argv and not argv[0].startswith("-") and argv[0] not in subs:
        raise QError(
            EXIT_USAGE,
            "unknown command %s" % argv[0],
            near=difflib.get_close_matches(argv[0], sorted(subs), n=5, cutoff=0.5),
        )
    rest, ats = extract_at(argv, _valued_options(p))
    a, extra = p.parse_known_args(rest)
    given = []
    for tok in argv:
        name = "--at" if tok in ats else tok.split("=", 1)[0]
        if name in COMMON and name not in given:
            given.append(name)
    a.given = given
    if extra:
        cmd = getattr(a, "cmd", None)
        own = _options(subs[cmd]) if cmd in subs else set()
        opt = next((x for x in extra if x.startswith("-") and len(x) > 1 and not _NUM.match(x)), None)
        if opt is None:
            raise QError(EXIT_USAGE, "unexpected argument %s" % extra[0], usage=True)
        name = opt.split("=", 1)[0]
        owners = [c for c in subs if c != cmd and name in _options(subs[c])]
        if owners and name not in own:
            raise QError(EXIT_USAGE, "%s belongs to %s" % (name, ", ".join(owners)), usage=True)
        raise QError(
            EXIT_USAGE,
            "unknown option %s" % name,
            near=difflib.get_close_matches(name, sorted(own), n=5, cutoff=0.5),
            usage=True,
        )
    cmd = getattr(a, "cmd", None)
    for attr in ("max", "depth", "max_stages", "first"):  # a negative count would print only '... N more'
        v = getattr(a, attr, None)
        if isinstance(v, int) and v < 0:
            raise QError(EXIT_USAGE, "--%s %d: a count cannot be negative" % (attr.replace("_", "-"), v), usage=True)
    if "--recursive" in argv and any(t == "--depth" or t.startswith("--depth=") for t in argv):
        raise QError(EXIT_USAGE, "give --depth N or --recursive, not both", usage=True)
    for attr in ("sig", "sigs", "items", "scope"):  # a digit-leading word is never a hierarchical name
        vals = getattr(a, attr, None)
        for v in [vals] if isinstance(vals, str) else (vals or []):
            if v and v[0].isdigit():
                try:
                    parse_tspec(v)
                except QError:
                    raise QError(EXIT_USAGE, "'%s' is not a signal name (names are full paths)" % v, usage=True)
                raise QError(EXIT_USAGE, "'%s' is a time, not a signal: write @%s" % (v, v), fix=(v, ["@" + v]))
    if ats and (cmd not in subs or "--at" not in _options(subs[cmd])):
        raise QError(EXIT_USAGE, "unexpected argument %s" % ats[0], usage=True)
    times_given = ats + ([a.at] if getattr(a, "at", None) else [])
    if len(times_given) > 1:
        raise QError(EXIT_USAGE, "more than one time: %s" % " ".join(times_given))
    if hasattr(a, "at"):
        a.at_token = times_given[0] if times_given else None
        a.at = times_given[0] if times_given else None
    return a


# ---------------------------------------------------------------- @T, window, rel column

Times = collections.namedtuple("Times", "anchor b e")


def tick(f, clk, text, token, anchor=None, edge=None, up=False):
    """One time argument -> ticks; a number without a unit gets try: lines
    (token with ns / ps) for the values inside the dump."""
    try:
        spec = parse_tspec(text)
    except QError as ex:
        if ex.msg.endswith("give a unit") and token:
            ex.fix = (token, bare_fix(token, clk, f.min_time(), f.max_time()))
        raise
    return eval_tspec(spec, clk, anchor=anchor, edge=edge, up=up)


def times(f, clk, a, edges=None, window=None):
    """@T and the -b/-e window of a command (spec 6.1, 7.4). @T must lie in
    the dump; -b/-e default to its begin/end, a leading +/- is relative to
    @T, and a window running past the dump is clipped (a '# window clipped'
    comment). cyc terms count edges of the clock (--clk), via edges."""
    begin, end = f.min_time(), f.max_time()
    edge = edges.edge if edges is not None else None
    anchor = None
    at = getattr(a, "at", None)
    if at:
        try:
            anchor = tick(f, clk, at, a.at_token, edge=edge)
        except EdgeShort as ex:
            raise QError(
                EXIT_USAGE,
                "%s: only %d rising edges %s %s"
                % (at, ex.have, "after" if ex.n > 0 else "before", clk.fmt(ex.base)),
            )
        check_at(anchor, begin, end, at, clk)
    b, e, clipped = begin, end, False
    if window is None:  # -b/-e of a command that does not use them are ignored (a note says so)
        window = "-b" in USES.get(a.cmd, ())
    for name in ("b", "e") if window else ():
        text = getattr(a, name, None)
        if not text:
            continue
        try:
            t = tick(f, clk, text, text, anchor=anchor, edge=edge, up=(name == "b"))
        except EdgeShort as ex:
            if (name == "b") == (ex.n > 0):  # -b past the last edge, -e before the first: no window
                raise QError(
                    EXIT_USAGE,
                    "-%s %s: only %d rising edges %s %s"
                    % (name, text, ex.have, "after" if ex.n > 0 else "before", clk.fmt(ex.base)),
                )
            t, clipped = (begin if ex.n < 0 else end), True
        if name == "b":
            b = t
        else:
            e = t
    b, e, c2 = clip_window(b, e, begin, end, clk)
    if clipped or c2:
        comment("window clipped to %s..%s" % (clk.fmt(b), clk.fmt(e)))
    return Times(anchor, b, e)


def need_clk(a):
    if not getattr(a, "clk", None):
        raise QError(EXIT_USAGE, "%s needs --clk" % a.cmd, usage=True)


def need_at(a):
    if not getattr(a, "at", None):
        raise QError(EXIT_USAGE, "%s needs @T" % a.cmd, usage=True)


def anchor_comment(clk, anchor, a, extra=""):
    """'# at <T>[ clk C]' before the header of a command with an anchor."""
    name = getattr(a, "clk", None)
    comment("at %s%s%s" % (clk.fmt(anchor), " clk %s" % name if name else "", extra))


def window_note(a, anchor):
    """A window command given @T whose -b/-e are absolute: @T only sets rel."""
    rel = [x for x in (a.b, a.e) if x and parse_tspec(x).rel]
    if anchor is not None and not rel:
        note("@T sets only the rel column; the window is -b/-e")


class Rel(object):
    """The rel column (spec 5.2): rising edges of the clock from the anchor
    (cyc), or the time difference (time). Edges are read once over
    [min(anchor, lo), max(anchor, hi)], which must cover every row's time."""

    def __init__(self, clk, a, anchor, edges, lo, hi):
        self.clk, self.anchor = clk, anchor
        self.mode = rel_mode(getattr(a, "rel", None), anchor is not None, edges is not None)
        self.on = self.mode is not None
        self.edges = []
        if self.mode == "cyc":
            self.edges = edges.rising(min(anchor, lo), max(anchor, hi))

    def cols(self, name):
        return [name, "rel"] if self.on else [name]

    def cell(self, t):
        if t is None:
            return "-"
        if self.mode == "cyc":
            return fmt_rel("cyc", cyc_offset(self.edges, self.anchor, t), self.clk)
        return fmt_rel("time", t - self.anchor, self.clk)

    def tcells(self, t):
        """[time] or [time, rel] for row time t."""
        tt = self.clk.fmt(t) if t is not None else "-"
        return [tt, self.cell(t)] if self.on else [tt]



def window_rel(clk, a, anchor, edges, b, e):
    """Rel of a window command; '# at' and the @T-only note when anchored."""
    if anchor is not None:
        anchor_comment(clk, anchor, a)
        window_note(a, anchor)
    return Rel(clk, a, anchor, edges, b, e)
