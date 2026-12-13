#!/usr/bin/env python3
"""dv-tools MCP server: fsdbq (FSDB waveforms), objq (class objects in an FSDB,
no license), covq (VCS coverage) and fsdbrc (Verdi signal.rc) as MCP tools over
stdio.

Every tool runs the command-line tool it is named after, and its parameters
are generated from that command's own argparse definition: a tool call does
exactly what the command does (same output, same exit codes), and fsdbq keeps
its background server (one Verdi license for fsdbq and covq, the FSDB and the
design database kept loaded).

The outputs fsdbrc reads (timeline, errors, value, sample, changes) and covq
items tables are saved under DV_TOOLS_OUT: fsdb_rc uses them when its inputs
are not given and cov_delta compares two items tables, so nothing needs a
`| tee` or `> file`.

Standard library only; Python 3.6+ (Verdi's bundled Python works).

Environment (the old names DV_DEBUG_* are read when the DV_TOOLS_* one is unset):
  DV_TOOLS_TOOL_DIR  take fsdbq, objq, covq and fsdbrc from this directory (a
                     flat install such as ~/Tools/fsdb_tool) instead of this package
  DV_TOOLS_OUT       where outputs are saved
                     (default ~/fsdbq_out/mcp-<date>-<time>-<pid>)
  DV_TOOLS_PROGRESS  seconds between progress notifications (default 10)
"""
import argparse
import importlib.util
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections import OrderedDict

VERSION = "0.1.0"
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.dirname(HERE)  # the dv-tools package: one directory per tool
SRC = {
    "fsdbq": os.path.join(TOOLS, "fsdb-tool"),
    "covq": os.path.join(TOOLS, "vcs-coverage-tool"),
    "fsdbrc": os.path.join(TOOLS, "fsdb-rc"),
    "objq": os.path.join(TOOLS, "fsdb-class-objects"),
    "rtlq": os.path.join(TOOLS, "fsdb-tool"),
}

INSTRUCTIONS = """\
Simulation debug and RTL queries, each tool one command of a command-line tool: FSDB waveforms (fsdb_*, `fsdbq`: values, changes, clock-by-clock tables, handshakes, X sources, the RTL statements that drive a signal), class objects in an FSDB without a Verdi license (obj_*, `objq`), VCS coverage databases (cov_*, `covq`), Verdi signal.rc views (fsdb_rc, `fsdbrc`), and RTL structure and data flow from the sources alone, no simulation (rtl_*, `rtlq`, using slang).
Calls: fsdb_value = `fsdbq value`, obj_value = `objq value`, cov_items = `covq items`, rtl_tree = `rtlq tree`, fsdb_rc = `fsdbrc`. Positional words are the parameters fsdb/signals/signal/scope/vdb/log/instance/sources, `@T` is `at`, `-b`/`-e` are `begin`/`end`, `-o` is `out`, every other `--opt` is `opt`. Relative paths resolve against `cwd` (default: the session directory).
Names are full hierarchical names (tb_top.dut.u_core.cnt_q); times carry a unit (1234ns, 1233999ps); fsdb_sigs, obj_list and rtl_tree find names. rtl_* take the RTL as sources (files, directories, -f lists) or cmd (a whole compile command); slang must be installed.
Output is TSV with a header; `#` lines come first: `# note:` lines change how to read the result (an incomplete design, a name resolved to another). A failed call starts with `exit N` and its meaning: 2 = a name is not there (the message lists candidates), 3 = a missing database or tool (slang, Verdi, the KDB). A `try:` line is the corrected call written as a command: map its words to parameters the same way.
timeline, errors, value, sample, changes and cov_items outputs are saved (`# saved:` line): fsdb_rc uses the ones saved from the same cwd when its timeline/errors/seen are not given, and cov_delta takes two saved items tables.
In pi, the dv-debug skills hold the debugging procedures."""

# Tool descriptions: the question each one answers (the skills' question tables).
DESCRIBE = {
    "fsdb_info": "Time range, time unit and top scopes of an FSDB.",
    "fsdb_scopes": "Scope hierarchy below a scope.",
    "fsdb_sigs": "Signal names under a scope (recursive); filter with grep (substring) or regex. Use it before guessing hierarchical names.",
    "fsdb_value": "Values of signals at one time `at` (a UVM error stamped T was sampled at T-1ps).",
    "fsdb_changes": "Every change of one or more signals in a window (begin/end), in time order.",
    "fsdb_sample": "Clock-by-clock table: the value just BEFORE each rising edge of clk (what flops and monitors see); `when` keeps only edges where an expression holds.",
    "fsdb_find": "First time (or every time with all) a signal equals a value (eq) or holds X/Z (x).",
    "fsdb_xscan": "Signals under a scope holding X/Z at `at`, oldest first.",
    "fsdb_last_activity": "Last change time per signal under a scope, oldest first: which signals stopped first (hang).",
    "fsdb_hs": "valid/ready handshake statistics on clk: throughput, longest stall, stuck at the end.",
    "fsdb_drivers": "RTL statements (file:line) that drive a signal; reads the design from simv.daidir next to the FSDB (any VCS compile, no -kdb needed).",
    "fsdb_loads": "RTL statements (file:line) that read a signal.",
    "fsdb_fanin": "One level of fan-in: the signals the driver statements read (role data/ctrl) and the signal itself, every change in begin/end merged in time order.",
    "fsdb_xtrace": "Follow an X on a signal at `at` back through its drivers to the source.",
    "fsdb_path": "Static register path upstream of a signal (stage = register count), from the design.",
    "fsdb_timeline": "One upstream chain of a signal's value at `at`: per stage the value, when it was produced, the inputs then, and cycles from `at`.",
    "fsdb_errors": "UVM/SVA errors of a run.log, their counts, and the DUT signals they name.",
    "fsdb_sva": "One assertion (the id of an fsdb_errors SVA row, or a unique suffix): its clock, disable iff and property, and every signal it reads sampled on its clock around `at` (-8cyc..+1cyc).",
    "fsdb_state": "State machines, counters and pointers under a scope with their values at `at` (default: the end): what a hang is stuck in.",
    "fsdb_daemon": "The background server fsdb_* and cov_* calls share, which holds one Verdi license while it lives: status (time until it exits), or stop to free the license now.",
    "cov_tests": "The tests (-cm_name of each run) in a coverage database (simv.vdb).",
    "cov_summary": "Covered/coverable per metric.",
    "cov_items": "Every coverage item (leaf bin) with a stable id, or only the holes (holes=true).",
    "cov_hits": "Which tests covered each covered item (ids: only these, first column of a TSV).",
    "cov_grade": "Per test: items covered and items only it covers.",
    "cov_asserts": "Per assertion: attempts, successes, failures and a verdict (never_attempted, vacuous_only, ...).",
    "cov_why": "Every hole with a verdict: static (the design can never cover it in that instance, with the reason: a constant condition, a tied signal, an unreachable state) or needs (the condition, transition, property or bin values it takes); exclude_ids gives the static ones as cov_exclude's ids file.",
    "cov_delta": "Status changes between two items tables (old, new: the `# saved:` paths of two cov_items calls with the same scope/metric/el); needs no Verdi.",
    "cov_exclude": "Exclude holes, each with a reason (ids: TSV id<TAB>reason), into an exclusion file `out` that covq writes and keeps (new, or one it wrote before); never a project's existing .el.",
    "obj_info": "Time unit, begin and end time and top scopes of an FSDB, without a Verdi license (objq).",
    "obj_list": "Class objects (UVM components, transactions) in the FSDB: object, class, uvm_path, born; no Verdi license needed.",
    "obj_fields": "All fields of one class object at a time `at`; no Verdi license needed.",
    "obj_value": "Values of class-object fields at one time `at`, following handles; no Verdi license needed.",
    "obj_changes": "Every change of class-object fields in a window (begin/end), in time order; no Verdi license needed.",
    "obj_find": "First time (or every time with all) a class-object field equals a value (eq) or holds X/Z (x); no Verdi license needed.",
    "obj_sample": "Clock-by-clock table of class-object fields: the value just BEFORE each rising edge of clk (a 1-bit RTL clock); no Verdi license needed.",
    "obj_writers": "Where a class field changes: every class-method statement that writes it (assignments, ++/+=, queue methods), along the base classes, from the design's sources; no Verdi license needed.",
    "rtl_tree": "Instance hierarchy of RTL compiled by slang (no simulation): instance, module, where it is instantiated; generate blocks and instance arrays included.",
    "rtl_ports": "Ports of an RTL instance: direction, width (typedefs resolved; 8x4 = an unpacked array of 4), type, the parent signal connected.",
    "rtl_params": "Resolved parameter values of an RTL instance ($clog2 and overrides applied), parameter or localparam, where declared.",
    "rtl_signals": "Every signal of an RTL instance with kind, width and how it is written (ff@<edge> <clock>, comb, assign, latch, port, multi, ?, - never written); match filters by name.",
    "rtl_procs": "always/assign processes that write an RTL instance's signals: kind, clock, reset, what each writes.",
    "rtl_drivers": "Every RTL statement that writes a signal, followed through ports, from the sources (no simulation).",
    "rtl_loads": "Every RTL statement that reads a signal, followed through ports, from the sources (no simulation).",
    "rtl_depends": "Whether signal depends on from_signal in the same cycle (assign/always_comb/ports): the shortest chain of statements, or (none); through_regs also follows registers.",
    "rtl_fsm": "State machines of RTL (states, reset state, transitions, closed), or with a state register as name, its transitions (from, to, condition, file:line).",
    "rtl_clocks": "Clock domains of RTL: each clock traced through ports, buffers and gates to its source, edges, register count, resets.",
    "rtl_cdc": "Clock-domain crossings in RTL: a register of one domain read by a register of another, directly or through logic; sync = 2-flop when two copying registers stand between.",
    "rtl_uninit": "RTL registers with no reset value: not-reset (never assigned in the reset branch), no-reset (no reset event), unknown (a reset test not evaluated).",
    "cov_remap": "Waiver (.el) entries that no longer apply in this vdb, each matched to what it is now (matched, ambiguous, now_covered, gone, ...); draft writes the matched ones as an id<TAB>reason file for cov_exclude, every reason marked UNCONFIRMED until checked against the new RTL.",
    "fsdb_rc": "Write a Verdi signal.rc view of the debug session (timeline stages, first error, divergence, evidence, colors, notes) from saved fsdbq outputs; starts no Verdi.",
}

# Positional parameter names (argparse dest -> parameter), per tool family.
POS_NAMES = {"items": "signals", "sigs": "signals", "sig": "signal"}
OPT_NAMES = {"-b": "begin", "-e": "end", "-o": "out", "--re": "regex"}
# Outputs fsdbrc reads, saved for fsdb_rc: command -> fsdbrc option.
SAVED = {"timeline": "timeline", "errors": "errors", "value": "seen", "sample": "seen", "changes": "seen"}
EXIT_MEANING = {
    "fsdbq": {1: "the call is written wrong", 2: "a name is not in the FSDB",
              3: "no design database (slang and the KDB both unavailable)",
              4: "license, FSDB file or tool failure"},
    "objq": {1: "the call is written wrong", 2: "a name is not in the FSDB", 3: "class-object helper unavailable",
             4: "FSDB file or tool failure"},
    "covq": {1: "usage", 2: "not found (vdb, test, scope or id)", 3: "Verdi/pynpi unavailable"},
    "fsdbrc": {1: "an input or option is wrong", 4: "fsdbrc failed"},
    "rtlq": {1: "the call is written wrong", 2: "a name is not in the design", 3: "slang unavailable or no AST"},
}
READ_ONLY = {"readOnlyHint": True, "openWorldHint": False}
WRITES = {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False}


def env(name):
    """DV_TOOLS_<name>, else the old DV_DEBUG_<name>, else None."""
    return os.environ.get("DV_TOOLS_" + name) or os.environ.get("DV_DEBUG_" + name) or None


def log(msg):
    sys.stderr.write("dv-tools-mcp: %s\n" % msg)
    sys.stderr.flush()


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def subparsers(parser):
    """name -> (subparser, help) in definition order."""
    for act in parser._actions:
        if isinstance(act, argparse._SubParsersAction):
            helps = dict((a.dest, a.help) for a in act._choices_actions)
            return OrderedDict((n, (p, helps.get(n))) for n, p in act.choices.items())
    return OrderedDict()


# ---------------------------------------------------------------- parameters

class Param(object):
    """One tool parameter and how it becomes command-line words.
    kind: pos | pos+ | flag | value | append | pair."""

    def __init__(self, name, kind, schema, required=False, opt=None):
        self.name, self.kind, self.schema, self.required, self.opt = name, kind, schema, required, opt


def _help(act):
    h = act.help or ""
    if "%(" in h:
        try:
            h = h % {"default": act.default, "prog": "", "metavar": act.metavar}
        except (KeyError, TypeError, ValueError):
            pass
    return h


def params_of(sp, keep=None, pos_names=None):
    """Parameters from a subparser's actions. keep(option_strings) -> bool
    filters options; positionals are always kept."""
    pos_names = pos_names or {}
    out = []
    for act in sp._actions:
        if isinstance(act, argparse._HelpAction) or act.help == argparse.SUPPRESS:
            continue
        desc = _help(act)
        if not act.option_strings:
            many = act.nargs in ("+", "*")
            schema = {"type": "array", "items": {"type": "string"}} if many else {"type": "string"}
            if act.nargs == "+":
                schema["minItems"] = 1
            if desc:
                schema["description"] = desc
            name = pos_names.get(act.dest, POS_NAMES.get(act.dest, act.dest))
            out.append(Param(name, "pos+" if many else "pos", schema, act.nargs not in ("?", "*")))
            continue
        if keep is not None and not keep(act.option_strings):
            continue
        opt = max(act.option_strings, key=len)
        name = OPT_NAMES.get(opt, opt.lstrip("-").replace("-", "_"))
        if act.nargs == 0:
            kind, schema = "flag", {"type": "boolean"}
        elif type(act).__name__ == "_AppendAction" and act.nargs == 2:
            keys = [str(m).lower() for m in (act.metavar or ("first", "second"))]
            kind = "pair"
            schema = {"type": "array", "items": {
                "type": "object", "properties": OrderedDict((k, {"type": "string"}) for k in keys),
                "required": keys, "additionalProperties": False}}
        elif type(act).__name__ == "_AppendAction":
            kind = "append"
            schema = {"type": "array", "items": {"type": "integer" if act.type is int else "string"}}
        else:
            kind = "value"
            schema = {"type": "integer" if act.type is int else "string"}
            if act.default not in (None, argparse.SUPPRESS, "", []) and not isinstance(act.default, bool):
                schema["default"] = act.default
        if act.choices:
            schema["enum"] = list(act.choices)
        if desc:
            schema["description"] = desc
        out.append(Param(name, kind, schema, bool(act.required), opt))
    return out


class Tool(object):
    def __init__(self, name, family, words, params, description, annotations, saved=None):
        self.name, self.family, self.words, self.params = name, family, words, params
        self.description, self.annotations, self.saved = description, annotations, saved

    def spec(self):
        props = OrderedDict((p.name, p.schema) for p in self.params)
        props["cwd"] = {"type": "string", "description": "directory relative paths resolve against (default: the session directory)"}
        schema = {"type": "object", "properties": props, "additionalProperties": False}
        req = [p.name for p in self.params if p.required]
        if req:
            schema["required"] = req
        return OrderedDict([("name", self.name), ("description", self.description),
                            ("inputSchema", schema), ("annotations", self.annotations)])


def build_tools():
    core = load("fsdbq_core", os.path.join(SRC["fsdbq"], "fsdbq_core.py"))
    covq = load("covq", os.path.join(SRC["covq"], "covq.py"))
    fsdbrc = load("fsdbrc", os.path.join(SRC["fsdbrc"], "fsdbrc.py"))
    objq = load("objq", os.path.join(SRC["objq"], "objq.py"))
    tools = OrderedDict()

    def add(t):
        tools[t.name] = t

    for cmd, (sp, hlp) in subparsers(core.build_parser()).items():
        if cmd in ("rc", "objs"):  # removed from fsdbq: fsdb_rc is fsdbrc, obj_* is objq
            continue
        uses = core.USES.get(cmd)
        keep = None
        if uses is not None:  # a common option it does not use would only print '# note: ignores'
            keep = lambda opts, uses=uses: not any(o in core.COMMON for o in opts) or any(o in uses for o in opts)
        name = "fsdb_" + cmd.replace("-", "_")
        add(Tool(name, "fsdbq", [cmd], params_of(sp, keep), DESCRIBE.get(name, hlp or cmd), READ_ONLY, SAVED.get(cmd)))
    add(Tool("fsdb_daemon", "fsdbq", ["daemon"],
             [Param("action", "pos", {"type": "string", "enum": ["status", "stop"]}, True)],
             DESCRIBE["fsdb_daemon"], dict(WRITES, idempotentHint=True)))
    for cmd, (sp, hlp) in subparsers(covq.build_parser()).items():
        name = "cov_" + cmd
        ann = dict(WRITES, idempotentHint=False) if cmd in ("exclude", "remap") else READ_ONLY
        saved = "items" if cmd == "items" else None  # cov_delta compares two saved items tables
        add(Tool(name, "covq", [cmd], params_of(sp), DESCRIBE.get(name, hlp or cmd), ann, saved))
    for cmd, (sp, hlp) in subparsers(objq.build_parser()).items():
        name = "obj_" + cmd
        add(Tool(name, "objq", [cmd], params_of(sp, None, {"obj": "object"}), DESCRIBE.get(name, hlp or cmd), READ_ONLY))
    rtlq = load("rtlq", os.path.join(SRC["rtlq"], "rtlq.py"))
    for cmd, (sp, hlp) in subparsers(rtlq.build_parser()).items():
        name = "rtl_" + cmd
        add(Tool(name, "rtlq", [cmd], params_of(sp), DESCRIBE.get(name, hlp or cmd), READ_ONLY))
    rc_params = params_of(fsdbrc.build_parser())
    for p in rc_params:
        if p.name in ("timeline", "errors", "seen", "out"):
            p.schema["description"] = p.schema.get("description", "") + {
                "timeline": " (default: every timeline saved from this cwd)",
                "errors": " (default: the last errors output saved from this cwd)",
                "seen": " (default: every value/sample/changes output saved from this cwd)",
                "out": " (default: signal.rc in the session's output directory)"}[p.name]
    add(Tool("fsdb_rc", "fsdbrc", [], rc_params, DESCRIBE["fsdb_rc"], dict(WRITES, idempotentHint=True)))
    return tools


# ---------------------------------------------------------------- arguments

class ArgError(Exception):
    pass


def _coerce(name, schema, v):
    t = schema.get("type")
    if t == "array":
        if not isinstance(v, list):
            v = [v]
        out = [_coerce(name, schema["items"], x) for x in v]
        if schema.get("minItems") and len(out) < schema["minItems"]:
            raise ArgError("%s: give at least %d" % (name, schema["minItems"]))
        return out
    if t == "object":
        keys = list(schema["properties"])
        if isinstance(v, list) and len(v) == len(keys):
            v = dict(zip(keys, v))
        if not isinstance(v, dict) or sorted(v) != sorted(keys):
            raise ArgError("%s: each item is {%s}" % (name, ", ".join(keys)))
        return [str(v[k]) for k in keys]
    if t == "boolean":
        if isinstance(v, bool):
            return v
        if isinstance(v, str) and v.lower() in ("true", "false"):
            return v.lower() == "true"
        raise ArgError("%s: true or false" % name)
    if t == "integer":
        if isinstance(v, bool):
            raise ArgError("%s: an integer" % name)
        if isinstance(v, int):
            return v
        if isinstance(v, float) and v.is_integer():
            return int(v)
        if isinstance(v, str) and re.match(r"^-?\d+$", v.strip()):
            return int(v)
        raise ArgError("%s: an integer" % name)
    if isinstance(v, bool) or not isinstance(v, (str, int, float)):
        raise ArgError("%s: a string" % name)
    v = str(v)
    if "enum" in schema and v not in schema["enum"]:
        raise ArgError("%s: one of %s" % (name, ", ".join(schema["enum"])))
    return v


def to_argv(tool, args):
    """Tool arguments -> command words after the program name."""
    params = dict((p.name, p) for p in tool.params)
    unknown = [k for k in args if k not in params]
    if unknown:
        raise ArgError("unknown parameter %s; %s takes: %s" % (
            ", ".join(unknown), tool.name, ", ".join(p.name for p in tool.params) + ", cwd"))
    missing = [p.name for p in tool.params if p.required and args.get(p.name) in (None, [], "")]
    if missing:
        raise ArgError("missing %s" % ", ".join(missing))
    pos, opts = [], []
    for p in tool.params:
        v = args.get(p.name)
        if v is None:
            continue
        v = _coerce(p.name, p.schema, v)
        if p.kind == "pos":
            pos.append(v)
        elif p.kind == "pos+":
            pos.extend(v)
        elif p.kind == "flag":
            if v:
                opts.append(p.opt)
        elif p.kind == "append":
            opts.extend("%s=%s" % (p.opt, x) for x in v)
        elif p.kind == "pair":  # nargs=2: '--opt=' cannot carry two words
            for pair in v:
                opts.append(p.opt)
                opts.extend(pair)
        else:  # '--opt=value' keeps a value starting with - or @ a value
            opts.append("%s=%s" % (p.opt, v))
    return list(tool.words) + pos + opts


# ---------------------------------------------------------------- running

class Server(object):
    def __init__(self, out_fd):
        self.out = os.fdopen(out_fd, "wb", 0)
        self.lock = threading.Lock()
        self.tools = build_tools()
        self.running = {}  # request id -> Popen
        self.cancelled = set()
        self.saved = []  # (fsdbrc option, path, cwd)
        self.seq = 0
        self.outdir = None
        self.tick = float(env("PROGRESS") or 10)

    # -- transport
    def send(self, msg):
        data = json.dumps(msg, separators=(",", ":"), ensure_ascii=False).encode("utf-8") + b"\n"
        with self.lock:
            self.out.write(data)

    def reply(self, rid, result=None, error=None):
        msg = {"jsonrpc": "2.0", "id": rid}
        if error is not None:
            msg["error"] = error
        else:
            msg["result"] = result
        self.send(msg)

    def serve(self, stdin):
        while True:
            line = stdin.readline()
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line.decode("utf-8"))
            except ValueError:
                self.reply(None, error={"code": -32700, "message": "parse error"})
                continue
            for m in msg if isinstance(msg, list) else [msg]:
                try:
                    self.dispatch(m)
                except Exception as ex:  # noqa: BLE001 -- keep serving
                    log("dispatch failed: %s: %s" % (type(ex).__name__, ex))
                    if isinstance(m, dict) and "id" in m and "method" in m:
                        self.reply(m["id"], error={"code": -32603, "message": str(ex)})
        self.stop_all()

    def dispatch(self, m):
        if not isinstance(m, dict) or "method" not in m:
            return  # a response: this server sends no requests
        method, params, rid = m["method"], m.get("params") or {}, m.get("id")
        if "id" not in m:
            if method == "notifications/cancelled":
                self.cancel(params.get("requestId"))
            return
        if method == "initialize":
            want = params.get("protocolVersion")
            self.reply(rid, OrderedDict([
                ("protocolVersion", want if want in PROTOCOLS else PROTOCOLS[0]),
                ("capabilities", {"tools": {"listChanged": False}}),
                ("serverInfo", {"name": "dv-tools", "version": VERSION}),
                ("instructions", INSTRUCTIONS)]))
        elif method == "ping":
            self.reply(rid, {})
        elif method == "tools/list":
            self.reply(rid, {"tools": [t.spec() for t in self.tools.values()]})
        elif method == "tools/call":
            name = params.get("name")
            if name not in self.tools:
                self.reply(rid, error={"code": -32602, "message": "unknown tool %s" % name})
                return
            token = (params.get("_meta") or {}).get("progressToken")
            th = threading.Thread(target=self.call, args=(rid, self.tools[name], params.get("arguments") or {}, token))
            th.daemon = True
            th.start()
        else:
            self.reply(rid, error={"code": -32601, "message": "method not found: %s" % method})

    # -- tools
    def call(self, rid, tool, args, token):
        try:
            result = self.run(rid, tool, dict(args), token)
        except ArgError as ex:
            result = text_result("%s: %s" % (tool.name, ex), True)
        except Exception as ex:  # noqa: BLE001
            log("%s failed: %s: %s" % (tool.name, type(ex).__name__, ex))
            result = text_result("%s: internal error: %s: %s" % (tool.name, type(ex).__name__, ex), True)
        with self.lock:
            cancelled = rid in self.cancelled
            self.cancelled.discard(rid)
        if not cancelled:  # a cancelled request gets no response
            self.reply(rid, result)

    def run(self, rid, tool, args, token):
        cwd = os.path.expanduser(str(args.pop("cwd", None) or os.getcwd()))
        if not os.path.isabs(cwd):
            cwd = os.path.join(os.getcwd(), cwd)
        if not os.path.isdir(cwd):
            raise ArgError("cwd: no such directory %s" % cwd)
        head = []
        if tool.name == "fsdb_rc":
            head = self.rc_defaults(args, cwd)
        argv = to_argv(tool, args)
        exe = tool_path(tool.family)
        prog = [sys.executable, exe] if exe.endswith(".py") else [exe]
        env = dict(os.environ)
        proc = subprocess.Popen(prog + argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        with self.lock:
            self.running[rid] = proc
        done = threading.Event()
        if token is not None and self.tick > 0:
            th = threading.Thread(target=self.progress, args=(token, done, tool.name))
            th.daemon = True
            th.start()
        try:
            out, err = proc.communicate()
        finally:
            done.set()
            with self.lock:
                self.running.pop(rid, None)
        out = short_paths(out.decode("utf-8", "replace"))
        err = short_paths(err.decode("utf-8", "replace"))
        code = proc.returncode
        tail = []
        if code == 0 and tool.saved and out.strip():
            tail.append("# saved: %s" % self.save(tool, out, cwd))
        return text_result(join_output(tool.family, code, out, err, head, tail), code != 0)

    def progress(self, token, done, name):
        n, t0 = 0, time.time()
        while not done.wait(self.tick):
            n += 1
            self.send({"jsonrpc": "2.0", "method": "notifications/progress", "params": {
                "progressToken": token, "progress": n, "message": "%s running %ds" % (name, time.time() - t0)}})

    def cancel(self, rid):
        with self.lock:
            proc = self.running.get(rid)
            if proc is not None:
                self.cancelled.add(rid)
        if proc is not None:
            kill(proc)

    def stop_all(self):
        with self.lock:
            procs = list(self.running.values())
        for th in [kill(p, grace=2) for p in procs]:
            th.join(3)

    # -- saved outputs for fsdb_rc
    def save(self, tool, out, cwd):
        with self.lock:
            if self.outdir is None:
                d = env("OUT") or "~/fsdbq_out/mcp-%s-%d" % (time.strftime("%Y%m%d-%H%M%S"), os.getpid())
                self.outdir = os.path.abspath(os.path.expanduser(d))
                if not os.path.isdir(self.outdir):
                    os.makedirs(self.outdir)
            self.seq += 1
            path = os.path.join(self.outdir, "%03d-%s.tsv" % (self.seq, tool.words[0]))
            self.saved.append((tool.saved, path, cwd))
        with open(path, "w", encoding="utf-8") as f:
            f.write(out)
        return path

    def rc_defaults(self, args, cwd):
        with self.lock:
            mine = [(k, p) for k, p, c in self.saved if c == cwd]
            outdir = self.outdir
        used = []
        for key in ("timeline", "seen"):
            if args.get(key) is None:
                paths = [p for k, p in mine if k == key]
                if paths:
                    args[key] = paths
                    used.append("%s %s" % (key, " ".join(paths)))
        if args.get("errors") is None:
            paths = [p for k, p in mine if k == "errors"]
            if paths:
                args["errors"] = paths[-1]
                used.append("errors %s" % paths[-1])
        if args.get("out") is None and outdir:
            args["out"] = os.path.join(outdir, "signal.rc")
        return ["# inputs (saved): " + "; ".join(used)] if used else []


def tool_path(family):
    """The program of a tool family; rtlq is a Python file (run by this interpreter)."""
    d = env("TOOL_DIR")
    name = family + ".py" if family == "rtlq" else family
    return os.path.join(os.path.expanduser(d), name) if d else os.path.join(SRC[family], name)


def short_paths(text):
    """text with every tool's path written as its name, the called tool's and
    the others' (fsdbq's try: line for objq, objq's for fsdbq), so a try:
    line maps to a call. A longer path that only starts like one
    (.../fsdbq_client.py) stays."""
    for family in sorted(SRC, key=lambda f: -len(tool_path(f))):
        text = re.sub(re.escape(tool_path(family)) + r"(?![\w./-])", family, text)
    return text


def kill(proc, grace=5):
    """SIGTERM the tool's process group (fsdbq forwards it: the background
    server cancels the command), SIGKILL after grace seconds."""
    def go():
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            return
        t = time.time() + grace
        while proc.poll() is None and time.time() < t:
            time.sleep(0.1)
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
    th = threading.Thread(target=go)
    th.daemon = True
    th.start()
    return th


def join_output(family, code, out, err, head, tail):
    parts = list(head)
    if code != 0:
        meaning = EXIT_MEANING.get(family, {}).get(code)
        parts.append("exit %d%s" % (code, " (%s)" % meaning if meaning else ""))
        parts += [s for s in (err.rstrip("\n"), out.rstrip("\n")) if s]
    else:
        parts += [s for s in (out.rstrip("\n"), err.rstrip("\n")) if s]
        if not out.strip() and not err.strip():
            parts.append("(no output)")
    return "\n".join(parts + tail)


def text_result(text, is_error):
    return {"content": [{"type": "text", "text": text}], "isError": bool(is_error)}


def main():
    # The protocol owns the real stdout; anything else printing to fd 1 goes to stderr.
    out_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    try:
        server = Server(out_fd)
    except Exception as ex:  # noqa: BLE001
        log("cannot load the tool definitions: %s: %s" % (type(ex).__name__, ex))
        return 1

    def on_term(signum, frame):
        server.stop_all()
        os._exit(0)

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGHUP, on_term)
    server.serve(sys.stdin.buffer)
    return 0


if __name__ == "__main__":
    sys.exit(main())
