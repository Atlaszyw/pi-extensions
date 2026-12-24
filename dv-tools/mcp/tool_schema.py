"""The dv-tools MCP tools' descriptions and parameters, generated from each command's argparse definition, and tool arguments back to argv."""

import argparse
import importlib.util
import os
import re
from collections import OrderedDict

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.dirname(HERE)  # the dv-tools package: one directory per tool
SRC = {
    "fsdbq": os.path.join(TOOLS, "fsdb-tool"),
    "covq": os.path.join(TOOLS, "vcs-coverage-tool"),
    "fsdbrc": os.path.join(TOOLS, "fsdb-rc"),
    "objq": os.path.join(TOOLS, "fsdb-class-objects"),
    "rtlq": os.path.join(TOOLS, "fsdb-tool"),
    "vcdq": os.path.join(TOOLS, "vcd-tool"),
}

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
    "fsdb_drivers": "RTL statements (file:line) that drive a signal; reads the design from simv.daidir next to the FSDB (any VCS compile, no -kdb needed).",
    "fsdb_loads": "RTL statements (file:line) that read a signal.",
    "fsdb_fanin": "One level of fan-in: the signals the driver statements read (role data/ctrl) and the signal itself, every change in begin/end merged in time order.",
    "fsdb_xtrace": "Follow an X on a signal at `at` back through its drivers to the source.",
    "fsdb_path": "Static register path upstream of a signal (stage = register count), from the design.",
    "fsdb_sva": "One assertion (its full name, as an SVA failure line in run.log gives it, or a unique suffix): its clock, disable iff and property, and every signal it reads sampled on its clock around `at` (-8cyc..+1cyc).",
    "fsdb_daemon": "The background server fsdb_* and cov_* calls share, which holds one Verdi license while it lives: status (time until it exits), or stop to free the license now.",
    "cov_tests": "The tests (-cm_name of each run) in a coverage database (simv.vdb).",
    "cov_summary": "Covered/coverable per metric.",
    "cov_items": "Every coverage item (leaf bin) with a stable id, or only the holes (holes=true).",
    "cov_hits": "Which tests covered each covered item (ids: only these, first column of a TSV).",
    "cov_grade": "Per test: items covered and items only it covers.",
    "cov_asserts": "Per assertion: attempts, successes, failures and a verdict (never_attempted, vacuous_only, ...).",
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
    "rtl_clocks": "Clock domains of RTL: each clock traced through ports, buffers and gates to its source, edges, register count, resets.",
    "cov_remap": "Waiver (.el) entries that no longer apply in this vdb, each matched to what it is now (matched, ambiguous, now_covered, gone, ...); draft writes the matched ones as an id<TAB>reason file for cov_exclude, every reason marked UNCONFIRMED until checked against the new RTL.",
    "fsdb_rc": "Write a Verdi signal.rc view of the debug session: the groups of signals you name, the first error and divergence markers, colors, notes (each note also writes a note marker at its time); the FSDB, its time scale and the signal widths come from saved fsdb_value/fsdb_sample/fsdb_changes outputs; starts no Verdi.",
    "vcd_info": "Time range, time unit and top scopes of a VCD (no Verdi needed).",
    "vcd_scopes": "Scope hierarchy below a scope in a VCD.",
    "vcd_sigs": "Signal names under a scope in a VCD (recursive); filter with grep (substring) or regex. Use it before guessing hierarchical names.",
    "vcd_value": "Values of signals in a VCD at one time `at` (a UVM error stamped T was sampled at T-1ps).",
    "vcd_changes": "Every change of one or more signals in a VCD in a window (begin/end), in time order.",
    "vcd_sample": "Clock-by-clock table from a VCD: the value just BEFORE each rising edge of clk (what flops and monitors see); `when` keeps only edges where an expression holds.",
    "vcd_find": "First time (or every time with all) a signal in a VCD equals a value (eq) or holds X/Z (x).",
    "vcd_xscan": "Signals under a scope in a VCD holding X/Z at `at`, oldest first.",
    "vcd_last_activity": "Last change time per signal under a scope in a VCD, oldest first: which signals stopped first (hang).",
}

# Positional parameter names (argparse dest -> parameter), per tool family.
POS_NAMES = {"items": "signals", "sigs": "signals", "sig": "signal"}
OPT_NAMES = {"-b": "begin", "-e": "end", "-o": "out", "--re": "regex"}
# Outputs fsdbrc reads, saved for fsdb_rc: command -> fsdbrc option.
SAVED = {"value": "seen", "sample": "seen", "changes": "seen"}
READ_ONLY = {"readOnlyHint": True, "openWorldHint": False}
WRITES = {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False}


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
    vcdq = load("vcdq", os.path.join(SRC["vcdq"], "vcdq.py"))
    for cmd, (sp, hlp) in subparsers(vcdq.build_parser()).items():
        name = "vcd_" + cmd.replace("-", "_")
        add(Tool(name, "vcdq", [cmd], params_of(sp), DESCRIBE.get(name, hlp or cmd), READ_ONLY))
    rc_params = params_of(fsdbrc.build_parser())
    for p in rc_params:
        if p.name in ("seen", "out"):
            p.schema["description"] = p.schema.get("description", "") + {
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
