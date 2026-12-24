#!/usr/bin/env python3
"""Tests for the dv-debug MCP server. No Verdi needed: fake fsdbq/covq/fsdbrc
print the words they were given. Python 3.6+.

    python3 dv-tools/mcp/test_dv_tools_mcp.py
"""
import importlib.util
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "dv_tools_mcp.py")
SKILLS = os.path.dirname(HERE)  # the tool directories (dv-tools)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mcp = load("dv_tools_mcp", SERVER)

FAKE = r'''#!/usr/bin/env python3
import json, os, signal, sys, time
args = sys.argv[1:]
if "slow" in args:
    def term(s, f):
        open(os.environ["FAKE_MARK"], "w").write("TERM")
        sys.exit(143)
    signal.signal(signal.SIGTERM, term)
    open(os.environ["FAKE_MARK"] + ".started", "w").write("x")
    time.sleep(30)
if "sleep1" in args:
    time.sleep(1)
if "fail2" in args:
    sys.stderr.write("%s value: error: no signal fail2\n  try: %s sigs F tb --grep fail\n" % (sys.argv[0], sys.argv[0]))
    sys.exit(2)
if "empty" in args:
    sys.exit(0)
if "xfam" in args:  # try: lines naming the other tools by path, and a path that only starts like one
    d = os.path.dirname(sys.argv[0])
    sys.stderr.write("%s value: error: moved\ntry: %s value F x@1.y @0\ntry: %s value F tb.a @0\n"
                     "debug: %s_client.py\n" % (sys.argv[0], os.path.join(d, "objq"),
                                                 os.path.join(d, "fsdbq"), os.path.join(d, "fsdbq")))
    sys.exit(1)
print(json.dumps({"argv": args, "cwd": os.getcwd(), "prog": os.path.basename(sys.argv[0])}))
'''


class Client(object):
    def __init__(self, env, argv=None, cwd=None):
        self.p = subprocess.Popen(argv or [sys.executable, SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=env, cwd=cwd)
        self.q = queue.Queue()
        self.next_id = 100
        t = threading.Thread(target=self._read)
        t.daemon = True
        t.start()

    def _read(self):
        for line in iter(self.p.stdout.readline, b""):
            self.q.put(json.loads(line.decode("utf-8")))
        self.q.put(None)

    def send(self, msg):
        self.p.stdin.write((json.dumps(msg) + "\n").encode("utf-8"))
        self.p.stdin.flush()

    def recv(self, timeout=10):
        return self.q.get(timeout=timeout)

    def request(self, method, params=None, timeout=10):
        self.next_id += 1
        rid = self.next_id
        msg = {"jsonrpc": "2.0", "id": rid, "method": method}
        if params is not None:
            msg["params"] = params
        self.send(msg)
        end = time.time() + timeout
        while True:
            m = self.recv(max(0.1, end - time.time()))
            if m is not None and m.get("id") == rid:
                return m

    def call(self, name, args, **kw):
        return self.request("tools/call", {"name": name, "arguments": args}, **kw)["result"]

    def close(self):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        self.p.wait(10)
        for f in (self.p.stdout, self.p.stderr):
            f.close()


def text(result):
    return result["content"][0]["text"]


def words(result):
    """The fake tool's argv from a result (its first JSON line)."""
    for line in text(result).splitlines():
        if line.startswith("{"):
            return json.loads(line)
    raise AssertionError(text(result))


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="dvmcp.")
        tools = os.path.join(self.tmp, "tools")
        os.mkdir(tools)
        for name in ("fsdbq", "covq", "fsdbrc", "objq", "vcdq"):
            path = os.path.join(tools, name)
            with open(path, "w") as f:
                f.write(FAKE.replace("/usr/bin/env python3", sys.executable, 1))
            os.chmod(path, 0o755)
        self.work = os.path.join(self.tmp, "case")
        os.mkdir(self.work)
        self.mark = os.path.join(self.tmp, "mark")
        env = dict(os.environ, DV_DEBUG_TOOL_DIR=tools, DV_DEBUG_OUT=os.path.join(self.tmp, "out"),
                   DV_DEBUG_PROGRESS="0.2", FAKE_MARK=self.mark)
        self.c = Client(env)
        init = self.c.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                             "clientInfo": {"name": "test", "version": "0"}})
        self.init = init["result"]
        self.c.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def tearDown(self):
        self.c.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_initialize(self):
        self.assertEqual(self.init["protocolVersion"], "2025-06-18")
        self.assertEqual(self.init["serverInfo"]["name"], "dv-tools")
        self.assertIn("tools", self.init["capabilities"])
        self.assertTrue(self.init["instructions"].startswith("Simulation debug and RTL queries"))
        self.assertIn("obj_value = `objq value`", self.init["instructions"])
        other = self.c.request("initialize", {"protocolVersion": "1999-01-01", "capabilities": {}})
        self.assertEqual(other["result"]["protocolVersion"], mcp.PROTOCOLS[0])

    def test_tools_list(self):
        tools = dict((t["name"], t) for t in self.c.request("tools/list")["result"]["tools"])
        self.assertEqual(len(tools), 52)
        self.assertNotIn("fsdb_objs", tools)  # class objects are objq's (obj_*)
        for gone in ("fsdb_hs", "fsdb_errors", "fsdb_state", "fsdb_timeline", "rtl_cdc", "rtl_uninit", "rtl_fsm",
                     "cov_why"):  # analyses: the tools read, the agent judges
            self.assertNotIn(gone, tools)
        for gone in ("errors", "timeline"):
            self.assertNotIn(gone, tools["fsdb_rc"]["inputSchema"]["properties"])
        # fsdbq's exit meanings are fsdbq_core's (2-4; 1 says "call" for a tool call)
        core = load("fsdbq_core", os.path.join(SKILLS, "fsdb-tool", "fsdbq_core.py"))
        for code, what, _ in core.EXIT_DOC:
            if code in (2, 3, 4):
                self.assertEqual(mcp.EXIT_MEANING["fsdbq"][code], what)
        self.assertNotIn("KDB", mcp.__doc__.replace("FSDBQ_ENGINE=kdb", ""))
        for name, t in tools.items():  # tracing reads slang's index; the KDB is only a fallback
            self.assertNotIn("KDB", t.get("description", ""), name)
        v = tools["fsdb_value"]["inputSchema"]
        self.assertEqual(v["required"], ["fsdb", "signals"])
        self.assertNotIn("begin", v["properties"])  # value uses no window
        self.assertIn("cwd", v["properties"])
        self.assertFalse(v["additionalProperties"])
        note = tools["fsdb_rc"]["inputSchema"]["properties"]["note"]["items"]
        self.assertEqual(note["required"], ["where", "text"])
        self.assertEqual(tools["fsdb_changes"]["inputSchema"]["properties"]["rel"]["enum"], ["cyc", "time", "none"])
        self.assertTrue(tools["cov_items"]["annotations"]["readOnlyHint"])
        self.assertFalse(tools["cov_exclude"]["annotations"]["readOnlyHint"])
        self.assertFalse(tools["cov_remap"]["annotations"]["readOnlyHint"])
        self.assertEqual(tools["cov_remap"]["inputSchema"]["required"], ["vdb", "waiver"])
        self.assertEqual(sorted(tools["cov_remap"]["inputSchema"]["properties"]), ["cwd", "draft", "tests", "vdb", "waiver"])
        self.assertNotIn("fsdb_rc_removed", tools)
        o = tools["obj_fields"]["inputSchema"]
        self.assertEqual(o["required"], ["fsdb", "object"])
        self.assertEqual(o["properties"]["object"]["type"], "string")
        self.assertIn("signals", tools["obj_value"]["inputSchema"]["properties"])
        self.assertIn("clk", tools["obj_sample"]["inputSchema"]["required"])
        self.assertTrue(tools["obj_info"]["annotations"]["readOnlyHint"])
        self.assertIn("license", tools["obj_info"]["description"])
        for t in tools.values():
            self.assertTrue(t["description"], t["name"])

    def test_argv_and_cwd(self):
        r = self.c.call("fsdb_changes", {"fsdb": "a.fsdb", "signals": ["tb.x", "tb.y"], "at": "@2095000ps",
                                         "begin": "-20cyc", "end": "+2cyc", "clk": "tb.clk", "max": "5",
                                         "cwd": self.work})
        self.assertFalse(r["isError"], text(r))
        w = words(r)
        self.assertEqual(w["argv"], ["changes", "a.fsdb", "tb.x", "tb.y", "--max=5", "--clk=tb.clk",
                                     "--at=@2095000ps", "-b=-20cyc", "-e=+2cyc"])
        self.assertEqual(os.path.realpath(w["cwd"]), os.path.realpath(self.work))
        self.assertEqual(w["prog"], "fsdbq")
        r = self.c.call("cov_items", {"vdb": "simv.vdb", "holes": True, "scope": ["tb.a", "tb.b"], "tests": "t1,t2"})
        self.assertEqual(words(r)["argv"], ["items", "simv.vdb", "--tests=t1,t2", "--scope=tb.a", "--scope=tb.b",
                                            "--holes"])
        self.assertTrue(text(r).splitlines()[-1].endswith("-items.tsv"), text(r))  # for cov_delta
        r = self.c.call("cov_summary", {"vdb": "simv.vdb"})
        self.assertNotIn("# saved", text(r))
        r = self.c.call("fsdb_path", {"fsdb": "F", "signal": "tb.q", "to": "tb.a", "max_stages": 3})
        self.assertEqual(words(r)["argv"], ["path", "F", "tb.q", "--to=tb.a", "--max-stages=3"])
        r = self.c.call("fsdb_daemon", {"action": "stop"})
        self.assertEqual(words(r)["argv"], ["daemon", "stop"])

    def test_obj_call_argv(self):
        r = self.c.call("obj_value", {"fsdb": "u.fsdb", "signals": ["my_sb@1.x"], "at": "25000ps"})
        self.assertFalse(r["isError"], text(r))
        w = words(r)
        self.assertEqual(w["argv"], ["value", "u.fsdb", "my_sb@1.x", "--at=25000ps"])
        self.assertEqual(w["prog"], "objq")
        self.assertNotIn("# saved", text(r))

    def test_saved_outputs_feed_fsdb_rc(self):
        def call(name, args, cwd=None):
            a = dict(args, cwd=cwd or self.work)
            r = self.c.call(name, a)
            self.assertFalse(r["isError"], text(r))
            return r
        ev1 = call("fsdb_value", {"fsdb": "F", "signals": ["tb.a"], "at": "90ns"})
        ev2 = call("fsdb_sample", {"fsdb": "F", "signals": ["tb.b"], "clk": "tb.clk"})
        call("fsdb_drivers", {"fsdb": "F", "signals": ["tb.a"]})  # not an fsdbrc input
        call("fsdb_value", {"fsdb": "F", "signals": ["tb.z"], "at": "1ns"}, cwd=self.tmp)  # another case
        saved = {}
        for name, r in (("ev1", ev1), ("ev2", ev2)):
            last = text(r).splitlines()[-1]
            self.assertTrue(last.startswith("# saved: "), text(r))
            saved[name] = last[len("# saved: "):]
            with open(saved[name]) as f:
                self.assertEqual(json.loads(f.read())["argv"], words(r)["argv"])
        rc = self.c.call("fsdb_rc", {"group": ["EVIDENCE=tb.a"], "note": [{"where": "55ns", "text": "story"}],
                                     "cwd": self.work})
        self.assertFalse(rc["isError"], text(rc))
        self.assertTrue(text(rc).startswith("# inputs (saved): seen "), text(rc))
        out = os.path.join(self.tmp, "out", "signal.rc")
        self.assertEqual(words(rc)["argv"], [
            "--seen=" + saved["ev1"],
            "--seen=" + saved["ev2"], "--group=EVIDENCE=tb.a", "--note", "55ns", "story", "-o=" + out])
        given = self.c.call("fsdb_rc", {"seen": ["mine.tsv"], "out": "x.rc", "cwd": self.work})
        self.assertEqual(words(given)["argv"], ["--seen=mine.tsv", "-o=x.rc"])

    def test_tool_failure(self):
        r = self.c.call("fsdb_value", {"fsdb": "F", "signals": ["fail2"], "at": "1ns"})
        self.assertTrue(r["isError"])
        lines = text(r).splitlines()
        self.assertEqual(lines[0], "exit 2 (a name is not in the FSDB)")
        self.assertEqual(lines[1], "fsdbq value: error: no signal fail2")  # program path -> its name
        self.assertEqual(lines[2], "  try: fsdbq sigs F tb --grep fail")
        self.assertNotIn("# saved", text(r))
        r = self.c.call("fsdb_value", {"fsdb": "F", "signals": ["empty"]})
        self.assertEqual(text(r), "(no output)")

    def test_other_tools_paths(self):
        """Every tool's path in the output is its name, not only the called tool's: fsdbq's
        try: line for objq and objq's for fsdbq run as calls too."""
        tools = os.path.join(self.tmp, "tools")
        for name, prog in (("fsdb_value", "fsdbq"), ("obj_value", "objq")):
            r = self.c.call(name, {"fsdb": "F", "signals": ["xfam"], "at": "0"})
            self.assertEqual(text(r).splitlines(), [
                "exit 1 (%s)" % mcp.EXIT_MEANING[prog][1], "%s value: error: moved" % prog,
                "try: objq value F x@1.y @0", "try: fsdbq value F tb.a @0",
                "debug: %s_client.py" % os.path.join(tools, "fsdbq")], name)

    def test_short_paths_skills_layout(self):
        env = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(env)))
        os.environ.pop("DV_DEBUG_TOOL_DIR", None)
        objq = os.path.join(SKILLS, "fsdb-class-objects", "objq")
        fsdbq = os.path.join(SKILLS, "fsdb-tool", "fsdbq")
        self.assertEqual(mcp.short_paths("try: %s value F a@1.b @0\ntry: %s value F tb.a @0\n%s_core.py"
                                         % (objq, fsdbq, fsdbq)),
                         "try: objq value F a@1.b @0\ntry: fsdbq value F tb.a @0\n%s_core.py" % fsdbq)

    def test_argument_errors(self):
        for args, want in (
            ({"fsdb": "F", "signals": ["a"], "nosuch": 1}, "unknown parameter nosuch"),
            ({"fsdb": "F"}, "missing signals"),
            ({"fsdb": "F", "signals": ["a"], "max": "abc"}, "max: an integer"),
            ({"fsdb": "F", "signals": ["a"], "bin": "yes"}, "bin: true or false"),
            ({"fsdb": "F", "signals": ["a"], "cwd": "/no/such/dir"}, "cwd: no such directory"),
        ):
            r = self.c.call("fsdb_value", args)
            self.assertTrue(r["isError"], args)
            self.assertIn(want, text(r))
        r = self.c.call("fsdb_changes", {"fsdb": "F", "signals": "tb.a", "rel": "bad"})
        self.assertIn("rel: one of cyc, time, none", text(r))
        r = self.c.call("fsdb_changes", {"fsdb": "F", "signals": "tb.a", "max": 3.0})  # one string -> a list
        self.assertEqual(words(r)["argv"], ["changes", "F", "tb.a", "--max=3"])

    def test_protocol_errors(self):
        self.assertEqual(self.c.request("tools/call", {"name": "nosuch", "arguments": {}})["error"]["code"], -32602)
        self.assertEqual(self.c.request("resources/list")["error"]["code"], -32601)
        self.assertEqual(self.c.request("ping")["result"], {})
        self.c.p.stdin.write(b"{not json\n")
        self.c.p.stdin.flush()
        self.assertEqual(self.c.recv()["error"]["code"], -32700)
        self.assertEqual(self.c.request("ping")["result"], {})

    def test_progress(self):
        self.c.send({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {
            "name": "fsdb_value", "arguments": {"fsdb": "F", "signals": ["sleep1"]}, "_meta": {"progressToken": "tok"}}})
        seen = []
        while True:
            m = self.c.recv()
            if m.get("id") == 7:
                break
            seen.append(m)
        self.assertGreaterEqual(len(seen), 2)
        for n in seen:
            self.assertEqual(n["method"], "notifications/progress")
            self.assertEqual(n["params"]["progressToken"], "tok")
        self.assertEqual([n["params"]["progress"] for n in seen], list(range(1, len(seen) + 1)))
        self.assertFalse(m["result"]["isError"])

    def wait_for(self, path, timeout=10):
        end = time.time() + timeout
        while not os.path.exists(path):
            self.assertLess(time.time(), end, "timed out waiting for " + path)
            time.sleep(0.05)

    def test_cancel(self):
        self.c.send({"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {
            "name": "fsdb_value", "arguments": {"fsdb": "F", "signals": ["slow"]}}})
        self.wait_for(self.mark + ".started")
        self.c.send({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 9, "reason": "t"}})
        self.wait_for(self.mark)  # the tool got SIGTERM
        self.assertEqual(self.c.request("ping")["result"], {})
        time.sleep(0.5)
        self.assertTrue(self.c.q.empty(), "a cancelled request gets no response")

    def test_eof_stops_running_tools(self):
        self.c.send({"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": {
            "name": "cov_summary", "arguments": {"vdb": "slow"}}})
        self.wait_for(self.mark + ".started")
        self.c.close()
        self.wait_for(self.mark, timeout=5)
        self.assertEqual(self.c.p.returncode, 0)

    def test_parallel_calls(self):
        t0 = time.time()
        for rid in (21, 22, 23):
            self.c.send({"jsonrpc": "2.0", "id": rid, "method": "tools/call", "params": {
                "name": "fsdb_info", "arguments": {"fsdb": "sleep1"}}})
        got = set()
        while len(got) < 3:
            m = self.c.recv()
            got.add(m.get("id"))
        self.assertEqual(got, {21, 22, 23})
        self.assertLess(time.time() - t0, 2.5)


class RealParserTest(unittest.TestCase):
    """Every parameter of every tool becomes words the real command line accepts."""

    @classmethod
    def setUpClass(cls):
        cls.tools = mcp.build_tools()
        cls.core = load("fsdbq_core_t", os.path.join(SKILLS, "fsdb-tool", "fsdbq_core.py"))
        cls.covq = load("covq_t", os.path.join(SKILLS, "vcs-coverage-tool", "covq.py"))
        cls.fsdbrc = load("fsdbrc_t", os.path.join(SKILLS, "fsdb-rc", "fsdbrc.py"))
        cls.objq = load("objq_t", os.path.join(SKILLS, "fsdb-class-objects", "objq.py"))
        cls.rtlq = load("rtlq_t", os.path.join(SKILLS, "fsdb-tool", "rtlq.py"))
        cls.vcdq = load("vcdq_t", os.path.join(SKILLS, "vcd-tool", "vcdq.py"))

    SAMPLE = {"at": "100ns", "begin": "-2cyc", "end": "+3cyc", "when": "tb.v && tb.r", "eq": "16'h97d1",
              "fsdb": "novas.fsdb", "vcd": "dump.vcd", "log": "run.log", "vdb": "simv.vdb", "tests": "t1,t2", "metric": "line,branch"}

    def sample(self, p):
        if p.name == "sources":  # rtlq tells sources from names by what exists on disk
            return [os.path.join(SKILLS, "fsdb-tool", "testdata", "slang", "rtl")]
        s = p.schema
        if "enum" in s:
            return s["enum"][0]
        if s["type"] == "boolean":
            return True
        if s["type"] == "integer":
            return 3
        if s["type"] == "array":
            if s["items"]["type"] == "object":
                return [dict((k, "55ns" if k == "where" else "a note") for k in s["items"]["required"])]
            return ["tb_top.dut.a", "tb_top.dut.b"] if p.kind == "pos+" else [self.SAMPLE.get(p.name, "tb_top.dut.a")]
        return self.SAMPLE.get(p.name, "tb_top.dut.a")

    def parse(self, tool, argv):
        if tool.family == "fsdbq":
            return self.core.parse_argv(argv)
        if tool.family == "objq":
            return self.objq.parse_argv(argv)
        if tool.family == "vcdq":
            return self.vcdq.parse_argv(argv)
        if tool.family == "covq":
            return self.covq.build_parser().parse_args(argv)
        if tool.family == "rtlq":  # the real parse (rtlq.main uses it), then argparse for the dests
            self.rtlq.parse(argv)
            return self.rtlq.build_parser().parse_args(argv)
        return self.fsdbrc.build_parser().parse_args(argv)

    def test_every_parameter(self):
        n = 0
        for tool in self.tools.values():
            if tool.name == "fsdb_daemon":  # handled by fsdbq_client before parsing
                continue
            required = dict((p.name, self.sample(p)) for p in tool.params if p.required)
            if tool.family == "rtlq":  # sources or cmd is required; the schema cannot say "one of"
                required["sources"] = self.sample([q for q in tool.params if q.name == "sources"][0])
            for p in [None] + [q for q in tool.params if not q.required]:
                args = dict(required)
                if p is not None:
                    args[p.name] = self.sample(p)
                argv = mcp.to_argv(tool, args)
                try:
                    a = self.parse(tool, argv)
                except BaseException as ex:  # noqa: BLE001 -- QError, RcError, SystemExit
                    self.fail("%s %s: %s %r" % (tool.name, argv, type(ex).__name__, ex))
                if p is not None and p.kind in ("value", "pos") and p.name not in ("at",):
                    dest = [act.dest for act in self._actions(tool) if p.opt in act.option_strings or
                            (p.opt is None and not act.option_strings)]
                    self.assertTrue(any(getattr(a, d, None) is not None for d in dest), (tool.name, p.name))
                n += 1
        self.assertGreater(n, 100)

    def _actions(self, tool):
        if tool.family == "fsdbq":
            p = self.core.build_parser()
        elif tool.family == "objq":
            p = self.objq.build_parser()
        elif tool.family == "covq":
            p = self.covq.build_parser()
        elif tool.family == "rtlq":
            p = self.rtlq.build_parser()
        elif tool.family == "vcdq":
            p = self.vcdq.build_parser()
        else:
            return self.fsdbrc.build_parser()._actions
        return mcp.subparsers(p)[tool.words[0]][0]._actions

    def test_relative_window_and_time(self):
        a = self.core.parse_argv(mcp.to_argv(self.tools["fsdb_changes"], {
            "fsdb": "F", "signals": ["tb.a"], "at": "@2095000ps", "begin": "-20cyc", "end": "+5cyc"}))
        self.assertEqual((a.at, a.b, a.e), ("@2095000ps", "-20cyc", "+5cyc"))
        self.assertEqual(a.given, ["--at", "-b", "-e"])


PKG = os.path.dirname(HERE)  # dv-tools
REAL = {"fsdbq": [os.path.join(PKG, "fsdb-tool", "fsdbq")], "covq": [os.path.join(PKG, "vcs-coverage-tool", "covq")],
        "objq": [os.path.join(PKG, "fsdb-class-objects", "objq")], "fsdbrc": [os.path.join(PKG, "fsdb-rc", "fsdbrc")],
        "rtlq": [sys.executable, os.path.join(PKG, "fsdb-tool", "rtlq.py")],
        "vcdq": [os.path.join(PKG, "vcd-tool", "vcdq")]}


def run(argv, **kw):
    p = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, **kw)
    return p.returncode, p.stdout, p.stderr


class TestPackaging(unittest.TestCase):
    """dv-tools stands alone: bin/ commands, the MCP launcher from anywhere, the env names."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="dvtools.")
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def test_bin_launchers(self):
        for name, real in sorted(REAL.items()):
            got = run([os.path.join(PKG, "bin", name)])
            want = run(real)
            self.assertEqual(got[0], want[0], name)
            self.assertEqual(got[2].splitlines()[:1], want[2].splitlines()[:1], name)

    def test_bin_through_symlink(self):
        for name in ("rtlq", "fsdbq", "vcdq"):
            link = os.path.join(self.tmp, name)
            os.symlink(os.path.join(PKG, "bin", name), link)
            self.assertEqual(run([link])[:1] + (run([link])[2].splitlines()[:1],),
                             run(REAL[name])[:1] + (run(REAL[name])[2].splitlines()[:1],), name)

    def test_launcher_through_symlink(self):
        link = os.path.join(self.tmp, "srv")
        os.symlink(os.path.join(HERE, "dv-tools-mcp"), link)
        c = Client(dict(os.environ), argv=[link], cwd="/")
        try:
            init = c.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                            "clientInfo": {"name": "t", "version": "0"}})
            self.assertEqual(init["result"]["serverInfo"]["name"], "dv-tools")
            c.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            tools = c.request("tools/list")["result"]["tools"]
            self.assertEqual(len(tools), len(mcp.build_tools()))
        finally:
            c.close()

    def test_old_env_names(self):
        old, new = os.path.join(self.tmp, "old"), os.path.join(self.tmp, "new")
        env = dict(os.environ)
        for k in [k for k in env if k.startswith(("DV_TOOLS_", "DV_DEBUG_"))]:
            del env[k]
        env["DV_DEBUG_TOOL_DIR"] = old
        code = "import dv_tools_mcp as m; print(m.tool_path('fsdbq'))"
        out = lambda e: run([sys.executable, "-c", code], cwd=HERE, env=e)[1].strip()  # noqa: E731
        self.assertEqual(out(env), os.path.join(old, "fsdbq"))
        env["DV_TOOLS_TOOL_DIR"] = new
        self.assertEqual(out(env), os.path.join(new, "fsdbq"))


RTL_CMDS = ("tree", "ports", "params", "signals", "procs", "drivers", "loads", "depends", "clocks")
FSDBQ_DIR = os.path.join(PKG, "fsdb-tool")


def have_slang():
    sys.path.insert(0, FSDBQ_DIR)
    import slang_db
    return bool(slang_db.find_slang())


class TestRtlTools(unittest.TestCase):
    """rtl_*: rtlq's commands as MCP tools, and descriptions that stand alone."""

    def test_tool_count(self):
        tools = mcp.build_tools()
        self.assertEqual(len(tools), 52)
        self.assertEqual(sorted(n for n in tools if n.startswith("rtl_")), sorted("rtl_" + c for c in RTL_CMDS))
        self.assertEqual(
            sorted(n for n in tools if n.startswith("vcd_")),
            sorted("vcd_" + c.replace("-", "_") for c in (
                "info", "scopes", "sigs", "value", "changes", "sample", "find", "xscan", "last-activity")),
        )
        self.assertEqual(tools["rtl_depends"].spec()["inputSchema"]["required"], ["signal", "from_signal"])

    def test_descriptions_stand_alone(self):
        pointer = "In pi, the dv-debug skills hold the debugging procedures."
        self.assertIn(pointer, mcp.INSTRUCTIONS)
        self.assertNotIn("skill", mcp.INSTRUCTIONS.replace(pointer, "").lower())
        for name, t in mcp.build_tools().items():
            self.assertTrue(t.description.strip(), name)
            self.assertNotIn("skill", t.description.lower(), name)
            self.assertNotIn("flow", (t.description + json.dumps(t.spec()["inputSchema"])).lower(), name)
        self.assertIn("rtl_", mcp.INSTRUCTIONS)

    @unittest.skipUnless(have_slang(), "slang not installed")
    def test_rtl_calls_match_cli(self):
        env = dict(os.environ, FSDBQ_CACHE=tempfile.mkdtemp(prefix="dvtools-cache."))
        for k in ("DV_TOOLS_TOOL_DIR", "DV_DEBUG_TOOL_DIR"):
            env.pop(k, None)
        tmp = tempfile.mkdtemp(prefix="dvtools-rtl.")
        self.addCleanup(shutil.rmtree, tmp, True)
        self.addCleanup(shutil.rmtree, env["FSDBQ_CACHE"], True)
        flist = os.path.join(tmp, "files.f")
        with open(flist, "w") as f:
            f.write("%s/testdata/slang/rtl/pkg.sv\n%s/testdata/slang/rtl/core.sv\n+incdir+%s/testdata/slang/rtl/inc\n"
                    % (FSDBQ_DIR, FSDBQ_DIR, FSDBQ_DIR))
        c = Client(env)
        try:
            c.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                     "clientInfo": {"name": "t", "version": "0"}})
            c.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            cases = [
                ({"sources": ["testdata/slang/rtl"]}, "rtl_tree", ["tree", "testdata/slang/rtl"]),
                ({"signal": "top.rdy", "from_signal": "top.vld", "sources": ["testdata/slang/rtl"]}, "rtl_depends",
                 ["depends", "top.rdy", "top.vld", "testdata/slang/rtl"]),
                ({"instance": "top.u_core", "sources": ["-f", flist], "match": "st_|rdy"}, "rtl_signals",
                 ["signals", "top.u_core", "-f", flist, "--match", "st_|rdy"]),
                ({"sources": ["testdata/slang/rtl"], "max": 1, "depth": 1}, "rtl_tree",
                 ["tree", "testdata/slang/rtl", "--max", "1", "--depth", "1"]),
            ]
            for args, name, cli in cases:
                args = dict(args, cwd=FSDBQ_DIR)
                got = text(c.call(name, args, timeout=60))
                want = run([sys.executable, os.path.join(FSDBQ_DIR, "rtlq.py")] + cli, cwd=FSDBQ_DIR, env=env)[1]
                self.assertEqual(got.strip(), want.strip(), name)
        finally:
            c.close()

    def test_vcd_calls_match_cli(self):
        env = dict(os.environ)
        for k in ("DV_TOOLS_TOOL_DIR", "DV_DEBUG_TOOL_DIR"):
            env.pop(k, None)
        tmp = tempfile.mkdtemp(prefix="dvtools-vcd.")
        self.addCleanup(shutil.rmtree, tmp, True)
        vcd_path = os.path.join(tmp, "sim.vcd")
        with open(vcd_path, "w") as f:
            f.write(
                "$timescale 1ns $end\n"
                "$scope module tb $end\n"
                "$var wire 1 ! clk $end\n"
                "$var reg 8 \" d [7:0] $end\n"
                "$upscope $end\n"
                "$enddefinitions $end\n"
                "#0\n$dumpvars\n0!\nb0 \"\n$end\n"
                "#5\n1!\n#10\n0!\nb10100101 \"\n#15\n1!\n#20\n0!\n"
            )
        c = Client(env)
        try:
            c.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                     "clientInfo": {"name": "t", "version": "0"}})
            c.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            cases = [
                ({"vcd": "sim.vcd"}, "vcd_info", ["info", "sim.vcd"]),
                ({"vcd": "sim.vcd", "signals": ["tb.d"], "at": "15ns"}, "vcd_value", ["value", "sim.vcd", "tb.d", "@15ns"]),
                ({"vcd": "sim.vcd", "clk": "tb.clk", "signals": ["tb.d"]}, "vcd_sample", ["sample", "sim.vcd", "--clk", "tb.clk", "tb.d"]),
                ({"vcd": "sim.vcd", "signal": "tb.d", "eq": "8'ha5"}, "vcd_find", ["find", "sim.vcd", "tb.d", "--eq", "8'ha5"]),
            ]
            vcdq_exe = os.path.join(PKG, "vcd-tool", "vcdq")
            for args, name, cli in cases:
                args = dict(args, cwd=tmp)
                got = text(c.call(name, args, timeout=30))
                want = run([vcdq_exe] + cli, cwd=tmp, env=env)[1]
                self.assertEqual(got.strip(), want.strip(), name)
        finally:
            c.close()


if __name__ == "__main__":
    unittest.main()
