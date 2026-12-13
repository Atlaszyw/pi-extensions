#!/usr/bin/env python3
"""The skill docs say exactly what the tools do (spec 10.2). Runs locally
(no Verdi): python3 dv-debug/skills/fsdb-tool/test_skill_docs.py
The tools are read from the dv-tools package next to dv-debug.

1. every fsdbq / objq / fsdbrc command template in the docs parses with the
   real command-line definition (placeholders filled with sample values);
2. the exit-code table in fsdb-tool's SKILL.md is fsdbq_core's, verbatim;
3. column names the docs cite exist in that command's header (fsdbq_core.COLS,
   objq.COLS for 'objq <cmd>');
4. quoted tool texts ('# note:', 'try:', ...) exist in the tool sources;
plus STALE: wording of behavior that no longer exists.
"""
import glob
import os
import re
import shlex
import sys
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
SKILLS = os.path.dirname(HERE)
TOOLS = os.path.join(os.path.dirname(os.path.dirname(SKILLS)), "dv-tools")
FSDBQ_DIR = os.path.join(TOOLS, "fsdb-tool")
sys.path.insert(0, FSDBQ_DIR)
import fsdbq_core as core  # noqa: E402

RC_DIR = os.path.join(TOOLS, "fsdb-rc")
fsdbrc = None
if os.path.isfile(os.path.join(RC_DIR, "fsdbrc.py")):
    sys.path.insert(0, RC_DIR)
    import fsdbrc  # noqa: E402,F401

OBJ_DIR = os.path.join(TOOLS, "fsdb-class-objects")
sys.path.insert(0, OBJ_DIR)
import objq  # noqa: E402

DOC_DIRS = ("fsdb-tool", "debugging-with-waveforms", "fsdb-class-objects", "fsdb-rc")
SOURCES = [os.path.join(FSDBQ_DIR, "fsdbq_core.py"), os.path.join(FSDBQ_DIR, "fsdb_tool.py"), os.path.join(FSDBQ_DIR, "slang_db.py"),
           os.path.join(FSDBQ_DIR, "rtlq.py"),
           os.path.join(RC_DIR, "fsdbrc.py"),
           os.path.join(OBJ_DIR, "objq.py"), os.path.join(OBJ_DIR, "fsdbobj_client.py")]

# Wording of behavior that is gone; each later change appends what it retires.
STALE = [
    r"object field exits? 2",
    r"exits? 2 with a hint",
    r"Exit codes: 2 = name not found",
    r"\b\w+_ps\b",
    r"values? (are )?bare hex",
    r"--depth-limit",
    r"\$Q rc\b",
    r"\brc --(check|verify|note|color)",
    r"--check\b",
    r"unresolved",
    r"exits? 5",
    r"Xvfb",
    r"\bT1-T2\b",
    r"exact FSDB ticks",
    r"Header only",
    r"@<[^>]*-1>",
    r"\+ ?\d* ?clocks?>|- ?\d+ clocks?>",
    r"bare number",
    r"(?<![\w.@])@\d+(?![\d.]*(fs|ps|ns|us|ms|s|cyc))\b",
    r"\bobjs F\b",
    r"\bfsdb_objs\b",
    r"FSDBQ_BUILDDIR",
    r"FSDBQ_DEBUG=1 adds the compiler",
    r"-kdb -lca",                         # tracing needs no -kdb compile (slang reads vcs_rebuild)
    r"-debug_access\+all -kdb",          # objq dumps need no -kdb either (checked on THU)
    r"KDB is unavailable",
    r"missing signal or KDB",
    r"TB or interface signal",            # slang follows interface port connections
    r"FSDB and KDB loaded",
]
# (doc, column word, command): the word must be in fsdbq_core.COLS[command]
# ('objq <cmd>': objq.COLS[cmd]).
COLUMN_REFS = [
    ("debugging-with-waveforms/SKILL.md", "inputs@produce", "timeline"),
    ("debugging-with-waveforms/SKILL.md", "actual_cyc", "timeline"),
    ("debugging-with-waveforms/SKILL.md", "dut_signal", "errors"),
    ("debugging-with-waveforms/mismatch.md", "row", "errors"),
    ("debugging-with-waveforms/mismatch.md", "fields", "errors"),
    ("debugging-with-waveforms/hang.md", "pending_at_end", "hs"),
    ("debugging-with-waveforms/hang.md", "longest_stall_begin", "hs"),
    ("fsdb-tool/SKILL.md", "produced", "timeline"),
    ("fsdb-class-objects/SKILL.md", "born", "objq list"),
    ("fsdb-tool/SKILL.md", "rel", "changes"),
    ("fsdb-tool/SKILL.md", "produced_rel", "timeline"),
    ("debugging-with-waveforms/SKILL.md", "rel", "sample"),
    ("fsdb-tool/SKILL.md", "loc", "timeline"),
]
# Doc texts that must stay (they state an exit code's meaning).
MUST_SAY = [
    ("debugging-with-waveforms/preparing-dumps.md", "exit 2"),
    ("debugging-with-waveforms/preparing-dumps.md", "Exit 1"),
    ("fsdb-class-objects/SKILL.md", "exit 1 ("),
]
QUOTED_PREFIXES = ("# note:", "# at", "# window", "(none", "try:", "did you mean:")

TIME = "2095000ps"
TIME_OPTS = ("--at", "-b", "-e", "--marker")
INT_OPTS = ("--max", "--depth", "--max-stages", "--first", "--depth-limit")
VALUE_OPTS = ("--eq",)  # filled with a value as fsdbq prints it: unquoted, its ' breaks the shell
VALUE = "16'h97d1"


def read(path):
    with open(path) as f:
        return f.read()


def docs():
    out = []
    for d in DOC_DIRS:
        out += sorted(glob.glob(os.path.join(SKILLS, d, "*.md")))
    return out


def rel(path):
    return os.path.relpath(path, SKILLS)


def _code_lines(text):
    """Lines inside ``` blocks, '\\' continuations joined."""
    lines, on, cur = [], False, ""
    for ln in text.splitlines():
        if ln.strip().startswith("```"):
            on = not on
            continue
        if not on:
            continue
        if ln.rstrip().endswith("\\"):
            cur += ln.rstrip()[:-1] + " "
            continue
        lines.append(cur + ln)
        cur = ""
    return lines


TOOL_HEAD = re.compile(r"^(\$Q|fsdbq|\$R|fsdbrc|objq)\s")


def templates(text):
    """Command templates: code-block commands and backticked spans that start
    with $Q/fsdbq/$R/fsdbrc/objq, or with a subcommand followed by F / $F
    (Question tables), 'errors <log>' included. Pipes, redirections and
    comments cut; templates with an ellipsis (prose shorthand) skipped."""
    subs = set(core.USAGE)
    cands = []
    for ln in _code_lines(text):
        cands += [seg.strip() for seg in re.split(r";|&&", ln)]
    cands += [span.strip() for span in re.findall(r"`([^`\n]+)`", text)]
    out = []
    for c in cands:
        if "\u2026" in c:
            continue
        c = re.split(r"\s+(?:\||>>?|2>&1|#)(?:\s|$)", c)[0].strip()
        words = c.split()
        if not words:
            continue
        if TOOL_HEAD.match(c):
            if words[0] in ("$Q", "fsdbq") and (len(words) < 3 or words[1] not in subs):
                continue   # prose ('fsdbq <cmd>: error:'), or the client's daemon command
            if words[0] == "objq" and (len(words) < 3 or words[1] not in objq.USAGE):
                continue   # prose ('objq <cmd>: error:')
            out.append(c)
        elif words[0] in subs and len(words) > 1 and (words[1] in ("F", "$F") or words[0] == "errors"):
            out.append("fsdbq " + c)
    return out


def fill(cmd):
    """Template -> (program, argv without it), placeholders filled: a time
    after '@' or a time option, a number after an int option, else a name."""
    cmd = re.sub(r"@(?:<[^<>]*>|t\b|T\b)", "@" + TIME, cmd)
    cmd = re.sub(r"(%s)(\s+\"?)<[^<>]*>" % "|".join(VALUE_OPTS), lambda m: m.group(1) + m.group(2) + VALUE, cmd)
    toks = shlex.split(re.sub(r"<[^<>]*>", "\0P\0", cmd.replace("$O", "/tmp/o")))
    prog, toks = toks[0], toks[1:]
    out = []
    for t in toks:
        prev = out[-1] if out else ""
        if "\0P\0" in t:
            sample = TIME if prev in TIME_OPTS else ("1" if prev in INT_OPTS else "tb_top.dut.x")
            if prev in VALUE_OPTS:
                sample = VALUE
            t = t.replace("\0P\0", sample)
        out.append(t.replace("$F", "novas.fsdb"))
    if prog in ("$Q", "fsdbq", "objq") and len(out) > 1 and out[1] == "F":
        out[1] = "novas.fsdb"
    return prog, out


def parse_times(a):
    """Every time argument of parsed command a is valid syntax."""
    for name in ("at", "b", "e"):
        if getattr(a, name, None):
            core.parse_tspec(getattr(a, name))


class TestSkillDocs(unittest.TestCase):
    def test_templates_parse(self):
        bad, seen = [], 0
        for path in docs():
            for t in templates(read(path)):
                seen += 1
                try:
                    prog, argv = fill(t)
                    if prog in ("$R", "fsdbrc"):
                        if fsdbrc is None:
                            bad.append("%s: %s: fsdbrc.py missing" % (rel(path), t))
                            continue
                        fsdbrc.build_parser().parse_args(argv)
                    elif prog == "objq":
                        parse_times(objq.parse_argv(argv))
                    else:
                        parse_times(core.parse_argv(argv))
                except core.QError as ex:
                    bad.append("%s: %s -> %s" % (rel(path), t, ex.msg))
                except SystemExit as ex:
                    bad.append("%s: %s -> exit %s" % (rel(path), t, ex.code))
                except Exception as ex:  # fsdbrc's own error type; shlex: unbalanced quotes
                    bad.append("%s: %s -> %s" % (rel(path), t, ex))
        self.assertGreater(seen, 20)
        self.assertEqual(bad, [])

    def test_exit_table(self):
        text = read(os.path.join(SKILLS, "fsdb-tool", "SKILL.md"))
        self.assertIn(core.render_exit_table(), text)
        for doc, phrase in MUST_SAY:
            self.assertIn(phrase, read(os.path.join(SKILLS, doc)), doc)

    def test_fsdbrc_exit_codes(self):
        path = os.path.join(SKILLS, "fsdb-rc", "SKILL.md")  # the docs are dv-debug's, the tool dv-tools'
        if not os.path.isfile(path):
            self.skipTest("no fsdb-rc skill yet")
        text = read(path)
        codes = set(int(c) for c in re.findall(r"(?m)^\| (\d+) \|", text))
        codes |= set(int(c) for c in re.findall(r"\bexits? (\d+)", text))
        self.assertEqual(codes, set([fsdbrc.EXIT_OK, fsdbrc.EXIT_USAGE, fsdbrc.EXIT_ENV]))

    def test_columns(self):
        for doc, word, cmd in COLUMN_REFS:
            self.assertIn(word, read(os.path.join(SKILLS, doc)), doc)
            cols = objq.COLS.get(cmd[5:]) if cmd.startswith("objq ") else core.COLS.get(cmd)
            self.assertIn(word, cols or [], "%s: %s not a %s column" % (doc, word, cmd))

    def test_quoted_texts_exist(self):
        src = "".join(read(p) for p in SOURCES if os.path.isfile(p))
        bad = []
        for path in docs():
            for span in re.findall(r"`([^`\n]+)`", read(path)):
                if span.startswith(QUOTED_PREFIXES):
                    # '# note: X' / '# X' print from note("X") / comment("X"); every
                    # fixed piece between placeholders (<...>, …) must be in a source
                    bare = re.sub(r"^# (note: )?", "", span)
                    pieces = [x.strip() for x in re.split(r"<[^<>]*>|…", bare) if x.strip()]
                    if pieces and not all(x in src for x in pieces):
                        bad.append("%s: %s" % (rel(path), span))
        self.assertEqual(bad, [])

    def test_no_stale(self):
        bad = []
        for path in docs():
            text = read(path)
            for pat in STALE:
                for m in re.finditer(pat, text):
                    bad.append("%s: %r matches %r" % (rel(path), m.group(0), pat))
        self.assertEqual(bad, [])


LOG_KEYS = {"n", "exp", "got", "sent", "received", "started", "offending"}  # run.log fields: log text, not fsdbq output


# The tools are the dv-tools package's: skills call them by command name (on PATH; in pi the
# dv-tools extension puts dv-tools/bin there) or as MCP tools, never by a path into a skill.
OLD_TOOL_PATHS = re.compile(
    r"<this skill's directory>/(fsdbq|covq|objq|fsdbrc|rtlq)|<fsdb-tool dir>|<fsdb-rc dir>|"
    r"rtlq/rtlq\.(py|md)|python3 <rtlq>|\$RT/rtlq|\$VT/rtlq|dv-debug/skills/fsdb-tool/rtlq|dv-debug/mcp/")


class TestToolPaths(unittest.TestCase):
    def test_mcp_server_name(self):
        """The server is dv-tools; a skill saying 'dv-debug MCP' sends a tool search the wrong way."""
        bad = [rel(p) for p in glob.glob(os.path.join(SKILLS, "*", "*.md")) if re.search(r"dv-debug MCP", read(p))]
        self.assertEqual(bad, [])

    def test_prerequisite_names_dv_tools(self):
        """Every skill that runs a tool says the tools come from dv-tools."""
        bad = []
        for path in glob.glob(os.path.join(SKILLS, "*", "SKILL.md")):
            text = read(path)
            if re.search(r"\b(Q|R)=(fsdbq|fsdbrc|covq)\b|`objq`", text) and "dv-tools" not in text:
                bad.append(rel(path))
        self.assertEqual(bad, [])

    def test_no_old_tool_paths(self):
        repo = os.path.dirname(os.path.dirname(SKILLS))
        bad = []
        for pkg in ("dv-debug", "dv-vp", "dv-rampup"):
            for d, _, files in os.walk(os.path.join(repo, pkg)):
                for f in files:
                    if f.endswith(".md"):
                        path = os.path.join(d, f)
                        for n, ln in enumerate(read(path).splitlines(), 1):
                            if OLD_TOOL_PATHS.search(ln):
                                bad.append("%s:%d: %s" % (os.path.relpath(path, repo), n, ln.strip()[:100]))
        self.assertEqual(bad, [])


class TestValueExamples(unittest.TestCase):
    def test_name_value_examples_are_r2(self):
        """A `name=value` example in inline code shows the value as fsdbq prints
        it (R2): one bit 0/1/x/z, wider <w>'h…, a struct {…}; run.log fields
        and +plusargs are not fsdbq output."""
        bad = []
        for path in docs():
            for i, ln in enumerate(read(path).splitlines(), 1):
                for code in re.findall(r"`([^`]+)`", ln):
                    if CALL_HEAD.match(code):  # an MCP call: its k=v are parameters (TestToolCalls)
                        continue
                    for m in re.finditer(r"(?<![\w.\-+])([A-Za-z_][\w.\[\]]*)=([^\s,`)}\"]+)", code):
                        k, v = m.groups()
                        if k.split(".")[-1] in LOG_KEYS or k.isupper():
                            continue
                        if re.match(r"^(\d+'[hbd]|'[hbd]|[01xz]$|\{|<|\$|\.\.\.|[a-z_][a-z_.,]*$)", v):
                            continue
                        bad.append("%s:%d: %s" % (rel(path), i, m.group(0)))
        self.assertEqual(bad, [])


# ---------------------------------------------------------------- MCP calls
# `fsdb_value fsdb=F signals=[a, b] at=<T>-1ps` in the docs: the dv-debug MCP
# tool exists, takes those parameters, and they become words the real command
# line accepts (same placeholders as the command templates).
MCP_PATH = os.path.join(TOOLS, "mcp", "dv_tools_mcp.py")
CALL_HEAD = re.compile(r"^(fsdb|cov|obj)_[a-z_]+(\s|$)")
CALL_DOC_DIRS = DOC_DIRS + ("vcs-coverage-tool",)
NUM_PARAMS = ("max", "depth", "max_stages", "first")


def _split_top(s, sep=None):
    """Split on whitespace (or sep) outside [] {} and quotes."""
    out, cur, depth, angle, quote = [], "", 0, 0, None
    for ch in s:
        if quote:
            cur += ch
            if ch == quote:
                quote = None
            continue
        if ch in "'\"" and (not cur or cur[-1] in "=[{:, "):
            quote = ch
            cur += ch
            continue
        if ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
        elif ch == "<":  # a <placeholder> is one word, commas and spaces included
            angle += 1
        elif ch == ">" and angle:
            angle -= 1
        if depth == 0 and angle == 0 and ((sep is None and ch.isspace()) or ch == sep):
            if cur.strip():
                out.append(cur.strip())
            cur = ""
            continue
        cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def _unquote(v):
    return v[1:-1] if len(v) > 1 and v[0] == v[-1] and v[0] in "'\"" else v


def _value(v):
    if v.startswith("[") and v.endswith("]"):
        return [_value(x) for x in _split_top(v[1:-1], ",")]
    if v.startswith("{") and v.endswith("}"):
        return dict((k.strip(), _value(x.strip())) for k, x in
                    (kv.split(":", 1) for kv in _split_top(v[1:-1], ",")))
    return _unquote(v)


def _fill(name, v):
    if isinstance(v, list):
        return [_fill(name, x) for x in v]
    if isinstance(v, dict):
        return dict((k, _fill(k, x)) for k, x in v.items())
    if name in NUM_PARAMS and re.match(r"^<[^<>]*>$", v):
        return "1"
    if name == "eq":
        return re.sub(r"<[^<>]*>", VALUE, v)
    if name in ("at", "begin", "end", "where", "marker"):
        v = re.sub(r"^([+-]?)<[^<>]*>", lambda m: m.group(1) + (TIME if not m.group(1) else "2cyc"), v)
    return re.sub(r"<[^<>]*>", "tb_top.dut.x", v).replace("$F", "novas.fsdb").replace("$O", "/tmp/o")


def tool_calls(text):
    cands = []
    for ln in _code_lines(text):
        cands.append(ln.strip())
    cands += [span.strip() for span in re.findall(r"`([^`\n]+)`", text)]
    cands = [re.split(r"\s+#(?:\s|$)", c)[0].strip() for c in cands]
    return [c for c in cands if CALL_HEAD.match(c) and "\u2026" not in c]


class TestToolCalls(unittest.TestCase):
    def test_calls_parse(self):
        spec = __import__("importlib.util").util.spec_from_file_location("dv_tools_mcp", MCP_PATH)
        mcp = __import__("importlib.util").util.module_from_spec(spec)
        spec.loader.exec_module(mcp)
        tools = mcp.build_tools()
        covq = mcp.load("covq_docs", os.path.join(TOOLS, "vcs-coverage-tool", "covq.py"))
        bad, seen = [], 0
        for d in CALL_DOC_DIRS:
            for path in sorted(glob.glob(os.path.join(SKILLS, d, "*.md"))):
                for call in tool_calls(read(path)):
                    seen += 1
                    words = _split_top(call)
                    tool = tools.get(words[0])
                    if tool is None:
                        bad.append("%s: %s -> no such tool" % (rel(path), call))
                        continue
                    try:
                        args = {}
                        for w in words[1:]:
                            k, _, v = w.partition("=")
                            if k != "cwd":
                                args[k] = _fill(k, _value(v))
                        for p in tool.params:  # a call may leave out fsdb when the text says every call takes it
                            if p.required and p.name not in args:
                                args[p.name] = "novas.fsdb" if p.name == "fsdb" else "tb_top.dut.x"
                        argv = mcp.to_argv(tool, args)
                        if tool.name == "fsdb_daemon":
                            continue
                        if tool.family == "fsdbq":
                            parse_times(core.parse_argv(argv))
                        elif tool.family == "objq":
                            parse_times(objq.parse_argv(argv))
                        elif tool.family == "covq":
                            covq.build_parser().parse_args(argv)
                        else:
                            fsdbrc.build_parser().parse_args(argv)
                    except mcp.ArgError as ex:
                        bad.append("%s: %s -> %s" % (rel(path), call, ex))
                    except core.QError as ex:
                        bad.append("%s: %s -> %s" % (rel(path), call, ex.msg))
                    except SystemExit as ex:
                        bad.append("%s: %s -> exit %s" % (rel(path), call, ex.code))
                    except Exception as ex:  # noqa: BLE001
                        bad.append("%s: %s -> %s: %s" % (rel(path), call, type(ex).__name__, ex))
        self.assertGreater(seen, 3)
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
