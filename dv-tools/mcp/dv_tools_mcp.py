#!/usr/bin/env python3
"""dv-tools MCP server: fsdbq (FSDB waveforms), objq (class objects in an FSDB,
no license), covq (VCS coverage) and fsdbrc (Verdi signal.rc) as MCP tools over
stdio.

Every tool runs the command-line tool it is named after, and its parameters
are generated from that command's own argparse definition: a tool call does
exactly what the command does (same output, same exit codes), and fsdbq keeps
its background server (one Verdi license for fsdbq and covq, the FSDB and the
design database kept loaded).

The outputs fsdbrc reads (value, sample, changes) and covq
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
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections import OrderedDict

HERE = os.path.dirname(os.path.abspath(__file__))

sys.path.insert(0, HERE)
from tool_schema import (  # noqa: E402,F401 -- re-exported for tests and the server
    DESCRIBE,
    SRC,
    ArgError,
    Param,
    Tool,
    build_tools,
    load,
    params_of,
    subparsers,
    to_argv,
)

VERSION = "0.1.0"
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
INSTRUCTIONS = """\
Simulation debug and RTL queries, each tool one command of a command-line tool: FSDB waveforms (fsdb_*, `fsdbq`: values, changes, clock-by-clock tables, X sources, the RTL statements that drive a signal), VCD waveforms without Verdi (vcd_*, `vcdq`: info, scopes, sigs, value, changes, sample, find, xscan, last-activity), class objects in an FSDB without a Verdi license (obj_*, `objq`), VCS coverage databases (cov_*, `covq`), Verdi signal.rc views (fsdb_rc, `fsdbrc`), and RTL structure and data flow from the sources alone, no simulation (rtl_*, `rtlq`, using slang).
Calls: fsdb_value = `fsdbq value`, vcd_value = `vcdq value`, obj_value = `objq value`, cov_items = `covq items`, rtl_tree = `rtlq tree`, fsdb_rc = `fsdbrc`. Positional words are the parameters fsdb/vcd/signals/signal/scope/vdb/log/instance/sources, `@T` is `at`, `-b`/`-e` are `begin`/`end`, `-o` is `out`, every other `--opt` is `opt`. Relative paths resolve against `cwd` (default: the session directory).
Names are full hierarchical names (tb_top.dut.u_core.cnt_q); times carry a unit (1234ns, 1233999ps); fsdb_sigs, obj_list and rtl_tree find names. rtl_* take the RTL as sources (files, directories, -f lists) or cmd (a whole compile command); slang must be installed.
Output is TSV with a header; `#` lines come first: `# note:` lines change how to read the result (an incomplete design, a name resolved to another). A failed call starts with `exit N` and its meaning: 2 = a name is not there (the message lists candidates), 3 = a missing database or tool (slang, Verdi, the KDB). A `try:` line is the corrected call written as a command: map its words to parameters the same way.
value, sample, changes and cov_items outputs are saved (`# saved:` line): fsdb_rc uses the ones saved from the same cwd when its seen is not given, and cov_delta takes two saved items tables.
In pi, the dv-debug skills hold the debugging procedures."""


EXIT_MEANING = {
    "fsdbq": {1: "the call is written wrong", 2: "a name is not in the FSDB",
              3: "no design database (slang and the KDB both unavailable)",
              4: "license, FSDB file or tool failure"},
    "objq": {1: "the call is written wrong", 2: "a name is not in the FSDB", 3: "class-object helper unavailable",
             4: "FSDB file or tool failure"},
    "covq": {1: "usage", 2: "not found (vdb, test, scope or id)", 3: "Verdi/pynpi unavailable"},
    "fsdbrc": {1: "an input or option is wrong", 4: "fsdbrc failed"},
    "rtlq": {1: "the call is written wrong", 2: "a name is not in the design", 3: "slang unavailable or no AST"},
    "vcdq": {1: "the call is written wrong", 2: "a name is not in the VCD", 4: "VCD file or tool failure"},
}


def env(name):
    """DV_TOOLS_<name>, else the old DV_DEBUG_<name>, else None."""
    return os.environ.get("DV_TOOLS_" + name) or os.environ.get("DV_DEBUG_" + name) or None


def log(msg):
    sys.stderr.write("dv-tools-mcp: %s\n" % msg)
    sys.stderr.flush()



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
        for key in ("seen",):
            if args.get(key) is None:
                paths = [p for k, p in mine if k == key]
                if paths:
                    args[key] = paths
                    used.append("%s %s" % (key, " ".join(paths)))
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
