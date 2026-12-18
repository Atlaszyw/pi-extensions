"""Unit tests for fsdbobj_client and objq against fake_fsdbobj.py (no Verdi, no g++)."""
import json
import os
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fsdbobj_client as C  # noqa: E402
from fsdbq_core import QError  # noqa: E402  (fsdbobj_client put it on the path)

OBJQ = os.path.join(HERE, "objq")


def write_script(path, text):
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)


def write_fake_helper(path):
    """An executable at path that runs fake_fsdbobj.py, for OBJQ_HELPER."""
    write_script(path, '#!/bin/sh\nexec "%s" "%s" "$@"\n'
                 % (sys.executable, os.path.join(HERE, "fake_fsdbobj.py")))

DATA = {
    "info": [["unit", "1ps"], ["begin", "0"], ["end", "160000"], ["top", "tb_top"],
             ["top", "$object_root"]],
    "sig": [["tb_top.clk", "9", "vec", "1"], ["tb_top.r", "30", "real", "-"]],
    "objects": [["my_sb@1", "$unit.my_sb", "25", "5000"], ["my_item@2", "$unit.my_item", "3", "-"]],
    "index": {"my_sb@1": [["my_sb@1", "$unit.my_sb", "match_cnt", "7", "vec", "32"],
                          ["my_sb@1", "$unit.my_sb", "last", "8", "handle", "-"]]},
    "uvm": [["my_sb@1", "$unit.my_sb", "uvm_test_top.env.sb"], ["my_item@2", "$unit.my_item", ""]],
    "vc": {"7": [[0, "0"], [20000, "0...010"], [40000, "0...011"]],
           "8": [[10000, "a\\tb"]]},
    "edges": {"9": [5000, 15000, 25000, 35000]},
}


class TestHelper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.data = os.path.join(self.tmp, "data.json")
        self.helper = os.path.join(self.tmp, "helper")
        write_fake_helper(self.helper)
        self.env = {"OBJQ_HELPER": self.helper, "FAKE_OBJ_DATA": self.data}
        self.old = {k: os.environ.get(k) for k in self.env}
        self.addCleanup(self.restore)
        self.write(DATA)
        self.open = []

    def restore(self):
        for h in self.open:
            h.kill()
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def write(self, d):
        with open(self.data, "w") as f:
            json.dump(d, f)
        os.environ.update(self.env)

    def helper_for(self, fsdb="x.fsdb", sigs=()):
        h = C.Helper(fsdb, sigs)
        self.open.append(h)
        return h

    def test_info(self):
        self.assertEqual(self.helper_for().info(),
                         C.Info("1ps", 0, 160000, ["tb_top", "$object_root"]))

    def test_sig(self):
        h = self.helper_for(sigs=["tb_top.clk", "no.such", "tb_top.r"])
        self.assertEqual(h.sig("tb_top.clk"), C.SigInfo(9, "vec", 1))
        self.assertIsNone(h.sig("no.such"))
        self.assertEqual(h.sig("tb_top.r"), C.SigInfo(30, "real", 0))  # width '-': not a vector

    def test_info_missing_key(self):
        """A reply without unit, begin or end is a helper failure, not an internal error."""
        self.write(dict(DATA, info=[["begin", "0"], ["end", "160000"], ["top", "tb_top"]]))
        with self.assertRaises(C.ObjUnavailable) as cm:
            self.helper_for().info()
        self.assertEqual(cm.exception.short, "fsdbobj info failed")
        self.assertIn("bad reply", cm.exception.text)

    def test_objects_index_uvm(self):
        h = self.helper_for()
        self.assertEqual(h.objects(), [C.ObjRow("my_sb@1", "$unit.my_sb", 25, None),
                                       C.ObjRow("my_item@2", "$unit.my_item", 3, None)])
        self.assertEqual(h.objects("my_sb", born=True),
                         [C.ObjRow("my_sb@1", "$unit.my_sb", 25, 5000)])
        self.assertEqual(h.index(["my_sb@1"]),
                         [C.FieldRow("my_sb@1", "$unit.my_sb", "match_cnt", 7, "vec", 32),
                          C.FieldRow("my_sb@1", "$unit.my_sb", "last", 8, "handle", 0)])
        # an object whose m_name never had a value has no path
        self.assertEqual(h.uvm(), [C.UvmRow("my_sb@1", "$unit.my_sb", "uvm_test_top.env.sb")])

    def test_vc_window_value_in_effect(self):
        self.assertEqual(self.helper_for().vc([7], 25000, 25000), {7: [(20000, "0...010")]})

    def test_vc_keeps_escapes(self):
        self.assertEqual(self.helper_for().vc([8], 0, 20000), {8: [(10000, "a\\tb")]})

    def test_edge(self):
        h = self.helper_for()
        self.assertEqual(h.edge(9, 5000, 2), 25000)
        self.assertEqual(h.edge(9, 25000, -2), 5000)
        with self.assertRaises(C.EdgeShort) as cm:
            h.edge(9, 0, 100)
        self.assertEqual((cm.exception.have, cm.exception.base, cm.exception.n), (4, 0, 100))

    def test_rising(self):
        self.assertEqual(self.helper_for().rising(9, 5000, 25000), [5000, 15000, 25000])

    def test_error_reply(self):
        h = self.helper_for()
        with self.assertRaises(C.ObjUnavailable) as cm:
            h.vc([7], 10, 5)
        self.assertEqual(cm.exception.short, "fsdbobj vc failed")
        self.assertIn("window begin 10 is after its end 5", cm.exception.text)
        self.assertEqual(h.info().end, 160000)  # the server keeps serving

    def test_bad_rows_read_through(self):
        """vc and rising parse each row as it is read: a row that does not parse fails the
        request (after its "." is read, so the next request is answered)."""
        self.write(dict(DATA, raw={"rising": [["5000"], ["x"], ["7000"]],
                                   "vc": [["7", "0", "0"], ["7", "y", "1"]]}))
        h = self.helper_for()
        for call, what in ((lambda: h.rising(9, 0, 1), "rising"), (lambda: h.vc([7], 0, 1), "vc")):
            with self.assertRaises(C.ObjUnavailable) as cm:
                call()
            self.assertEqual(cm.exception.short, "fsdbobj %s failed" % what)
            self.assertIn("bad reply", cm.exception.text)
            self.assertEqual(h.info().end, 160000)

    def test_error_text_last_line(self):
        self.write(dict(DATA, vc={}))
        with self.assertRaises(C.ObjUnavailable) as cm:
            self.helper_for().vc([7], 0, 1)
        self.assertEqual(cm.exception.short, "fsdbobj vc failed")
        self.assertEqual(str(cm.exception).splitlines()[-1], "fsdbobj vc failed: no idcode 7")

    def test_cannot_open(self):
        h = self.helper_for("/nonexist.fsdb")
        with self.assertRaises(C.FsdbOpenError) as cm:
            h.info()
        self.assertIn("cannot open /nonexist.fsdb", str(cm.exception))

    def test_helper_dies(self):
        os.environ["FAKE_OBJ_DATA"] = os.path.join(self.tmp, "missing.json")
        with self.assertRaises(C.ObjUnavailable) as cm:
            self.helper_for().info()
        self.assertEqual(cm.exception.short, "fsdbobj info failed")
        self.assertIn("missing.json", cm.exception.text)

    def test_close_and_kill(self):
        h = self.helper_for()
        h.info()
        h.close()
        self.assertIsNotNone(h.proc.poll())
        h.close()
        h2 = self.helper_for()
        h2.kill()
        self.assertIsNotNone(h2.proc.poll())

    def test_close_kills_a_stuck_helper(self):
        os.environ["FAKE_OBJ_SLEEP"] = "30"
        os.environ["FAKE_OBJ_PID"] = os.path.join(self.tmp, "pid")
        self.addCleanup(os.environ.pop, "FAKE_OBJ_SLEEP")
        h = self.helper_for()
        h.proc.stdin.write(b"objects\t-\t0\n")
        h.proc.stdin.flush()
        while not os.path.exists(os.environ["FAKE_OBJ_PID"]):
            time.sleep(0.01)
        h.close()
        self.assertIsNotNone(h.proc.poll())

    def test_one_process(self):
        log = os.path.join(self.tmp, "log")
        os.environ["FAKE_OBJ_LOG"] = log
        self.addCleanup(os.environ.pop, "FAKE_OBJ_LOG")
        h = self.helper_for()
        h.info()
        h.objects()
        h.close()
        with open(log) as f:
            self.assertEqual(f.read().split(), ["start", "info", "objects"])

    def test_source_has_no_license_code(self):
        with open(os.path.join(HERE, "fsdbobj_client.py")) as f:
            src = f.read()
        for word in ("pynpi", "npisys", "fsdb_tool"):
            self.assertNotIn(word, src)


class TestEnsure(unittest.TestCase):
    def test_helper_env_wins(self):
        os.environ["OBJQ_HELPER"] = "/some/helper"
        self.addCleanup(os.environ.pop, "OBJQ_HELPER")
        self.assertEqual(C.ensure_fsdbobj(), "/some/helper")

    def test_build_dirs(self):
        env = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(env)))
        os.environ["OBJQ_BUILDDIR"] = "rel/b"
        self.assertEqual(C.build_dirs(HERE), [os.path.join(os.getcwd(), "rel/b")])
        del os.environ["OBJQ_BUILDDIR"]
        os.environ["VERDI_HOME"] = "/v"
        os.environ["XDG_CACHE_HOME"] = "/cache"
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        for n in ("fsdbobj.cpp", "build_fsdbobj.sh"):
            shutil.copy(os.path.join(HERE, n), d)
        dirs = C.build_dirs(d)
        h = os.path.basename(dirs[0])
        self.assertEqual(dirs, [os.path.join(d, "build", h), os.path.join("/cache", "objq", h)])
        self.assertRegex(h, "^[0-9a-f]{12}$")

        def key_with(name, text):
            """The build key with file name of d holding text (then put back)."""
            path = os.path.join(d, name)
            with open(path, "rb") as f:
                old = f.read()
            with open(path, "wb") as f:
                f.write(text)
            try:
                return os.path.basename(C.build_dirs(d)[0])
            finally:
                with open(path, "wb") as f:
                    f.write(old)

        # the key is VERDI_HOME and the content of both sources: a binary built from other
        # sources (an older objq, a copy that kept old mtimes) is never taken
        with open(os.path.join(HERE, "fsdbobj.cpp"), "rb") as f:
            cpp = f.read()
        self.assertNotEqual(key_with("fsdbobj.cpp", cpp + b"// changed\n"), h)
        self.assertNotEqual(key_with("build_fsdbobj.sh", b"# another build\n"), h)
        self.assertEqual(key_with("fsdbobj.cpp", cpp), h)  # same bytes, new mtime: same key
        os.environ["VERDI_HOME"] = "/v2"
        self.assertNotEqual(os.path.basename(C.build_dirs(d)[0]), h)

    def test_failed_build_message(self):
        d = tempfile.mkdtemp()
        env = dict(os.environ)

        def restore():
            os.environ.clear()
            os.environ.update(env)
            shutil.rmtree(d)
        self.addCleanup(restore)
        os.environ.pop("OBJQ_HELPER", None)
        os.environ["OBJQ_BUILDDIR"] = d
        os.environ["OBJQ_CXX"] = "false"
        os.environ["VERDI_HOME"] = d
        with self.assertRaises(C.ObjUnavailable) as cm:
            C.ensure_fsdbobj()
        self.assertEqual(
            str(cm.exception).splitlines()[-1],
            "fsdbobj build failed: it needs g++ and Verdi's FsdbReader (VERDI_HOME); "
            "set OBJQ_BUILDDIR=<writable dir> to build it elsewhere")
        self.assertEqual(cm.exception.short, "fsdbobj build failed")


def bits(n, w):
    return format(n, "0%db" % w)


# uvm.fsdb in miniature (my_sb@1 points at my_item@2 from 20000ps; my_item@3 is born at
# 20000ps), plus plain.fsdb's two packages that both hold item@1, a string with escapes, and
# RTL signals: clocks tb_top.clk (rising at 5, 15, 25, 35ns) and tb_top.clk2 (10, 30ns), an
# 8-bit tb_top.bus
OBJ_DATA = {
    "info": [["unit", "1ps"], ["begin", "0"], ["end", "40000"], ["top", "tb_top"],
             ["top", "$object_root"]],
    "sig": [["tb_top.clk", "9", "vec", "1"], ["tb_top.clk2", "21", "vec", "1"],
            ["tb_top.bus", "20", "vec", "8"], ["tb_top.r", "30", "real", "-"],
            ["tb_top.s", "31", "string", "-"]],
    "objects": [["my_sb@1", "$unit.my_sb", "25", "0"],
                ["my_item@2", "$unit.my_item", "26", "10000"],
                ["my_item@3", "$unit.my_item", "26", "20000"],
                ["pkt@1", "$unit.pkt", "1", "0"],
                ["item@1", "pa.item", "1", "0"],
                ["item@1", "pb.item", "1", "5000"],
                ["uvm_domain@2", "uvm_pkg.uvm_domain", "1", "0"]],
    "index": {
        "my_sb@1": [["my_sb@1", "$unit.my_sb", "match_cnt", "7", "vec", "32"],
                    ["my_sb@1", "$unit.my_sb", "last", "8", "handle", "-"],
                    ["my_sb@1", "$unit.my_sb", "m_domain", "15", "handle", "-"],
                    ["my_sb@1", "$unit.my_sb", "super.m_name", "10", "string", "-"],
                    ["my_sb@1", "$unit.my_sb", "super.super.m_name", "16", "string", "-"]],
        "my_item@2": [["my_item@2", "$unit.my_item", "addr", "11", "vec", "8"]],
        "my_item@3": [["my_item@3", "$unit.my_item", "addr", "17", "vec", "8"]],
        "pkt@1": [["pkt@1", "$unit.pkt", "name", "12", "string", "-"],
                  ["pkt@1", "$unit.pkt", "ratio", "18", "real", "-"]],
        "item@1": [["item@1", "pa.item", "v", "13", "vec", "32"],
                   ["item@1", "pb.item", "v", "14", "vec", "32"]],
        "uvm_domain@2": [["uvm_domain@2", "uvm_pkg.uvm_domain", "m_leaf_name", "19", "string", "-"]],
    },
    "uvm": [["my_sb@1", "$unit.my_sb", "uvm_test_top.env.sb"]],
    "vc": {"7": [[0, bits(0, 32)], [10000, bits(1, 32)], [20000, bits(2, 32)],
                 [30000, bits(3, 32)], [40000, bits(4, 32)]],
           "8": [[0, "null"], [20000, "$unit::my_item@2"]],
           "10": [[0, "uvm_test_top.env.sb"]],
           "16": [[0, "old"]],
           "11": [[10000, bits(0x10, 8)], [15000, bits(0x10, 8)], [30000, "zzzzzzzz"]],
           "17": [[20000, bits(0x20, 8)]],
           "12": [[0, "a\\tb\\nc\\\\d"]],
           "18": [[0, "0.25"]],
           "13": [[0, bits(1, 32)]],
           "14": [[5000, bits(2, 32)]],
           "15": [[0, "uvm_pkg.uvm_domain@2"]],
           "19": [[0, "uvm"]]},
    "edges": {"9": [5000, 15000, 25000, 35000], "21": [10000, 30000]},
}


def _have_slang():
    sys.path.insert(0, os.path.join(HERE, "..", "fsdb-tool"))
    import slang_db
    return slang_db.find_slang() is not None


class TestCommands(unittest.TestCase):
    """The objq wrapper end to end, with fake_fsdbobj.py as the helper."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp)
        self.data = os.path.join(self.tmp, "data.json")
        helper = os.path.join(self.tmp, "helper")
        write_fake_helper(helper)
        open(os.path.join(self.tmp, "F"), "w").close()  # objq checks the FSDB exists
        self.write(OBJ_DATA)
        # objq.py runs under the Python running the tests (THU: 3.6)
        self.env = dict(os.environ, OBJQ_HELPER=helper, FAKE_OBJ_DATA=self.data,
                        OBJQ_PYTHON=sys.executable)
        for k in ("FAKE_OBJ_LOG", "FAKE_OBJ_SLEEP", "FAKE_OBJ_PID", "OBJQ_DEBUG"):
            self.env.pop(k, None)

    def write(self, d):
        with open(self.data, "w") as f:
            json.dump(d, f)

    def objq(self, *args, **env):
        """(exit code, stdout lines, stderr lines) of `objq ARGS` run in the temp dir."""
        p = subprocess.Popen([OBJQ] + list(args), cwd=self.tmp, env=dict(self.env, **env),
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate()
        return (p.returncode, out.decode("utf-8").splitlines(),
                err.decode("utf-8").splitlines())

    def assertRow(self, row, *args, **env):
        rc, out, err = self.objq(*args, **env)
        self.assertEqual(rc, 0, err)
        self.assertIn(row, out)
        return out

    def test_value(self):
        out = self.assertRow("my_sb@1.match_cnt\t32'h00000002",
                             "value", "F", "my_sb@1.match_cnt", "@25000ps")
        self.assertEqual(out, ["# at 25000ps", "signal\tvalue", "my_sb@1.match_cnt\t32'h00000002"])

    def test_value_names(self):
        self.assertRow("$unit::my_sb@1.match_cnt\t32'h00000002",
                       "value", "F", "$unit::my_sb@1.match_cnt", "@25000ps")
        self.assertRow("uvm_test_top.env.sb.match_cnt\t32'h00000002",
                       "value", "F", "uvm_test_top.env.sb.match_cnt", "@25000ps")
        # super. may be left out; the fewest super. prefixes win
        self.assertRow("my_sb@1.m_name\tuvm_test_top.env.sb", "value", "F", "my_sb@1.m_name", "@25000ps")
        self.assertRow("pa::item@1.v\t32'h00000001", "value", "F", "pa::item@1.v", "@0")
        self.assertRow("pkt@1.ratio\t0.25", "value", "F", "pkt@1.ratio", "@0")
        self.assertRow("my_sb@1.match_cnt\t32'b00000000000000000000000000000010",
                       "value", "F", "my_sb@1.match_cnt", "@25000ps", "--bin")

    def _class_design(self):
        """simv.daidir beside F whose vcs_rebuild compiles a class source."""
        src = os.path.join(self.tmp, "src.sv")
        with open(src, "w") as f:
            f.write("class my_sb;\n  int match_cnt;\n  int q[$];\n  function void write(int v);\n"
                    "    match_cnt++;\n    q.push_back(v);\n  endfunction\nendclass\nmodule top;\nendmodule\n")
        os.makedirs(os.path.join(self.tmp, "simv.daidir"))
        with open(os.path.join(self.tmp, "simv.daidir", "vcs_rebuild"), "w") as f:
            f.write("vcs 'src.sv' -o simv\n")
        return dict(FSDBQ_CACHE=os.path.join(self.tmp, "cache"))

    @unittest.skipIf(not _have_slang(), "slang not found")
    def test_writers(self):
        env = self._class_design()
        out = self.assertRow("$unit.my_sb\twrite\tsrc.sv:5\tmatch_cnt++;", "writers", "F", "my_sb@1.match_cnt", **env)
        self.assertEqual(out[0], "class\tmethod\tfile:line\tstatement")
        # a queue is not in the FSDB, but the class declares it
        self.assertRow("$unit.my_sb\twrite\tsrc.sv:6\tq.push_back(v);", "writers", "F", "my_sb@1.q", **env)
        self.assertEqual(self.objq("writers", "F", "my_sb@1.nope", **env)[0], 2)
        self.assertEqual(self.objq("writers", "F", "my_sb@1.match_cnt", "--kdb", "/nonexistent", **env)[0], 3)

    def test_dumpoff_note(self):
        d = json.loads(json.dumps(OBJ_DATA))
        d["info"].append(["dumpoff", "20000", "40000"])
        self.write(d)
        self.assertRow("# note: dump off 20000ps..40000ps: values are not recorded there",
                       "value", "F", "my_sb@1.match_cnt", "@25000ps")
        out = self.assertRow("# note: dump off 20000ps..40000ps: values are not recorded there",
                             "changes", "F", "my_sb@1.match_cnt", "-b", "15ns", "-e", "25ns")
        self.assertEqual(out[0], "# note: dump off 20000ps..40000ps: values are not recorded there")
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt", "@5000ps")
        self.assertFalse([x for x in out if x.startswith("# note: dump off")])
        rc, out, err = self.objq("changes", "F", "my_sb@1.match_cnt", "-b", "0", "-e", "10ns")
        self.assertFalse([x for x in out if x.startswith("# note: dump off")])

    def test_enum_names(self):
        d = json.loads(json.dumps(OBJ_DATA))
        d["index"]["my_sb@1"].append(["my_sb@1", "$unit.my_sb", "state", "20", "vec", "2"])
        d["vc"]["20"] = [[0, "00"], [10000, "01"], [30000, "10"]]
        d["enums"] = {"20": [["00", "IDLE"], ["01", "RUN"], ["10", "DONE"]]}
        self.write(d)
        self.assertRow("my_sb@1.state\t2'h1(RUN)", "value", "F", "my_sb@1.state", "@10000ps")
        self.assertRow("state\t2\t2'h1(RUN)", "fields", "F", "my_sb@1", "@10000ps")
        self.assertRow("10000ps\t2'h1(RUN)", "changes", "F", "my_sb@1.state", "-e", "40ns")
        self.assertRow("10000ps\t2'h1(RUN)", "find", "F", "my_sb@1.state", "--eq", "RUN")
        self.assertRow("1\t15000ps\t2'h1(RUN)", "sample", "F", "--clk", "tb_top.clk",
                       "my_sb@1.state", "-e", "40ns")
        self.assertRow("my_sb@1.state\t2'b01(RUN)", "value", "F", "my_sb@1.state", "@10000ps", "--bin")
        # x/z values have no literal
        d["vc"]["20"] = [[0, "00"], [30000, "1x"]]
        self.write(d)
        rc, out, err = self.objq("value", "F", "my_sb@1.state", "@30000ps")
        self.assertEqual(out[-1], "my_sb@1.state\t2'hx")

    def test_value_handles(self):
        self.assertRow("my_sb@1.last\tmy_item@2", "value", "F", "my_sb@1.last", "@25000ps")
        self.assertRow("my_sb@1.last\tnull", "value", "F", "my_sb@1.last", "@5000ps")
        self.assertRow("my_sb@1.m_domain\tuvm_domain@2", "value", "F", "my_sb@1.m_domain", "@0")

    def test_value_deref(self):
        self.assertRow("my_sb@1.last.addr (=my_item@2.addr)\t8'h10",
                       "value", "F", "my_sb@1.last.addr", "@25000ps")
        self.assertRow("my_sb@1.last.addr (=null)\t-", "value", "F", "my_sb@1.last.addr", "@5000ps")
        self.assertRow("my_sb@1.m_domain.m_leaf_name (=uvm_domain@2.m_leaf_name)\tuvm",
                       "value", "F", "my_sb@1.m_domain.m_leaf_name", "@0")

    def test_value_before_birth(self):
        self.assertRow("my_item@3.addr\t-", "value", "F", "my_item@3.addr", "@10000ps")

    def test_value_string_escapes_stay_on_one_line(self):  # Review Focus 3
        # the string a<TAB>b<LF>c\d, as fsdbobj escapes it
        out = self.assertRow("pkt@1.name\ta\\tb\\nc\\\\d", "value", "F", "pkt@1.name", "@0")
        self.assertEqual(out[-2:], ["signal\tvalue", "pkt@1.name\ta\\tb\\nc\\\\d"])

    def test_value_rtl_name(self):
        rc, out, err = self.objq("value", "F", "tb_top.clk", "@0")
        self.assertEqual((rc, out), (1, []))
        self.assertIn("objq value: error: objq reads class object fields only: tb_top.clk", err)
        tries = [ln for ln in err if ln.startswith("try: ")]
        self.assertEqual(len(tries), 1, err)
        self.assertIn("fsdbq value F tb_top.clk @0", tries[0])

    def test_fields_rtl_name(self):
        rc, out, err = self.objq("fields", "F", "tb_top.clk", "@0")
        self.assertEqual((rc, out), (1, []))
        self.assertEqual(err, ["objq fields: error: objq reads class object fields only: tb_top.clk"])

    def test_writers_rtl_name(self):
        rc, out, err = self.objq("writers", "F", "tb_top.clk")
        self.assertEqual((rc, out), (1, []))
        self.assertEqual(err, ["objq writers: error: objq reads class object fields only: tb_top.clk"])

    def test_value_rtl_and_object_names(self):
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt", "tb_top.clk", "tb_top.rst", "@0")
        self.assertEqual((rc, out), (1, []))
        self.assertEqual(err, ["objq value: error: read RTL signals with fsdbq and class object fields"
                               " with objq: tb_top.clk"])
        rc, out, err = self.objq("value", "F", "tb_top.clk", "tb_top.rst", "@0")
        self.assertEqual(rc, 1)
        self.assertTrue(err[-1].startswith("try: ") and err[-1].endswith(" value F tb_top.clk tb_top.rst @0"),
                        err)

    def test_value_not_found(self):
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnnt", "@0")
        self.assertEqual((rc, out), (2, []))
        self.assertEqual(err[0], "objq value: error: field not found: my_sb@1.match_cnnt")
        self.assertIn("my_sb@1.match_cnt", err[1].split()[3:])
        rc, out, err = self.objq("value", "F", "my_sb@9.match_cnt", "@0")
        self.assertEqual(rc, 2)
        self.assertEqual(err[0], "objq value: error: object not found: my_sb@9")
        self.assertIn("my_sb@1", err[1].split()[3:])
        rc, out, err = self.objq("value", "F", "uvm_test_top.env.sbb.match_cnt", "@0")
        self.assertEqual(rc, 2)
        self.assertEqual(err[:2], ["objq value: error: object not found: uvm_test_top.env.sbb",
                                   "did you mean: uvm_test_top.env.sb"])
        rc, out, err = self.objq("value", "F", "my_sb@1.last.adr", "@25000ps")
        self.assertEqual(rc, 2)
        self.assertEqual(err[:2], ["objq value: error: field not found: my_sb@1.last.adr",
                                   "did you mean: my_sb@1.last.addr"])

    def test_value_of_an_object(self):
        rc, out, err = self.objq("value", "F", "my_sb@1", "@0")
        self.assertEqual(rc, 1)
        self.assertEqual(err[0], "objq value: error: my_sb@1 is an object: name one of its fields"
                                 " (objq fields lists them)")

    def test_value_ambiguous(self):
        rc, out, err = self.objq("value", "F", "item@1.v", "@0")
        self.assertEqual(rc, 2)
        self.assertEqual(err[:2], ["objq value: error: ambiguous object item@1: pa::item@1 pb::item@1",
                                   "did you mean: pa::item@1 pb::item@1"])

    def test_value_needs_at(self):
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt")
        self.assertEqual(rc, 1)
        self.assertEqual(err[0], "objq value: error: value needs @T")

    def test_no_class_objects(self):  # Review Focus 5
        self.write(dict(OBJ_DATA, objects=[], index={}, uvm=[]))
        rc, out, err = self.objq("value", "F", "my_sb@1.x", "@0")
        self.assertEqual((rc, out), (2, []))
        self.assertEqual(err[0], "objq value: error: object not found: my_sb@1 (no class objects)")
        self.assertEqual(self.objq("list", "F")[:2],
                         (0, ["# note: no class objects in the FSDB: dump them with"
                              " $fsdbDumpClassObjectByFile or UVM COMPWAVE",
                              "object\tclass\tuvm_path\tborn\tfields", "(none)"]))
        rc, out, err = self.objq("fields", "F", "my_sb@1", "@0")
        self.assertEqual(err[0], "objq fields: error: object not found: my_sb@1 (no class objects)")

    def test_list(self):
        out = self.assertRow("my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb\t0ps\t25", "list", "F")
        self.assertEqual(out[0], "object\tclass\tuvm_path\tborn\tfields")
        self.assertIn("pa::item@1\tpa.item\t-\t0ps\t1", out)
        self.assertIn("pb::item@1\tpb.item\t-\t5000ps\t1", out)
        rc, out, err = self.objq("list", "F", "--class", "my_item")
        self.assertEqual(out, ["object\tclass\tuvm_path\tborn\tfields",
                               "my_item@2\t$unit.my_item\t-\t10000ps\t26",
                               "my_item@3\t$unit.my_item\t-\t20000ps\t26"])
        rc, out, err = self.objq("list", "F", "--grep", "env.sb")
        self.assertEqual(out[1:], ["my_sb@1\t$unit.my_sb\tuvm_test_top.env.sb\t0ps\t25"])
        rc, out, err = self.objq("list", "F", "--class", "my_item", "-b", "15ns", "-e", "25ns")
        self.assertEqual(out[1:], ["my_item@3\t$unit.my_item\t-\t20000ps\t26"])
        rc, out, err = self.objq("list", "F", "--class", "my_item", "-e", "5ns")
        self.assertEqual(out, ["# note: 7 class objects in the FSDB, none matched",
                               "object\tclass\tuvm_path\tborn\tfields",
                               "(none in 0ps..5000ps)"])
        rc, out, err = self.objq("list", "F", "--class", "no_such_class")
        self.assertEqual(out[:2], ["# note: 7 class objects in the FSDB, none matched",
                                   "object\tclass\tuvm_path\tborn\tfields"])
        self.assertEqual(out[2:], ["(none)"])

    def test_fields(self):
        out = self.assertRow("last\thandle\tmy_item@2", "fields", "F", "my_sb@1", "@25000ps")
        # own fields first, then by the number of super. prefixes
        self.assertEqual(out, ["# at 25000ps", "field\twidth\tvalue",
                               "match_cnt\t32\t32'h00000002", "last\thandle\tmy_item@2",
                               "m_domain\thandle\tuvm_domain@2",
                               "super.m_name\tstring\tuvm_test_top.env.sb",
                               "super.super.m_name\tstring\told"])
        self.assertRow("super.m_name\tstring\tuvm_test_top.env.sb",
                       "fields", "F", "uvm_test_top.env.sb", "@25000ps")
        rc, out, err = self.objq("fields", "F", "my_sb@2", "@0")
        self.assertEqual((rc, err[0]), (2, "objq fields: error: object not found: my_sb@2"))
        self.assertTrue(err[1].startswith("did you mean: my_sb@1 "), err)

    def test_info(self):
        rc, out, err = self.objq("info", "F")
        self.assertEqual(out, ["file\tF", "unit\t1ps", "begin\t0ps", "end\t40000ps", "top\ttb_top"])

    def test_one_helper_per_command(self):
        log = os.path.join(self.tmp, "log")
        self.assertRow("my_sb@1.last\tmy_item@2", "value", "F", "my_sb@1.match_cnt", "my_sb@1.last",
                       "@25000ps", FAKE_OBJ_LOG=log)
        with open(log) as f:
            self.assertEqual(f.read().split(), ["start", "info", "objects", "index", "enums", "vc"])

    def test_changes(self):
        out = self.assertRow("40000ps\t32'h00000004", "changes", "F", "my_sb@1.match_cnt", "-b", "0", "-e", "40ns")
        self.assertEqual(out, ["time\tvalue", "0ps\t32'h00000000", "10000ps\t32'h00000001",
                               "20000ps\t32'h00000002", "30000ps\t32'h00000003", "40000ps\t32'h00000004"])
        # the value in effect at -b comes first, at -b
        out = self.assertRow("25000ps\t32'h00000002", "changes", "F", "my_sb@1.match_cnt", "-b", "25ns")
        self.assertEqual(out[1:], ["25000ps\t32'h00000002", "30000ps\t32'h00000003", "40000ps\t32'h00000004"])
        # a write of the same value (15000ps) is no change
        out = self.assertRow("10000ps\t8'h10", "changes", "F", "my_item@2.addr")
        self.assertEqual(out[1:], ["10000ps\t8'h10", "30000ps\t8'hzz"])
        self.assertRow("0ps\tnull", "changes", "F", "my_sb@1.last")
        self.assertRow("20000ps\tmy_item@2", "changes", "F", "my_sb@1.last")

    def test_changes_born_late(self):
        # an object born after -b starts at its first value; born after -e: no row
        rc, out, err = self.objq("changes", "F", "my_item@3.addr", "-b", "5ns", "-e", "30ns")
        self.assertEqual(out, ["time\tvalue", "20000ps\t8'h20"])
        rc, out, err = self.objq("changes", "F", "my_item@3.addr", "-e", "15ns")
        self.assertEqual((rc, out), (0, ["time\tvalue", "(none in 0ps..15000ps)"]))

    def test_changes_several(self):
        rc, out, err = self.objq("changes", "F", "my_sb@1.match_cnt", "my_item@3.addr", "-b", "15ns", "-e", "25ns")
        self.assertEqual(out, ["time\tsignal\tvalue", "15000ps\tmy_sb@1.match_cnt\t32'h00000001",
                               "20000ps\tmy_sb@1.match_cnt\t32'h00000002", "20000ps\tmy_item@3.addr\t8'h20"])

    def test_changes_rel(self):
        rc, out, err = self.objq("changes", "F", "my_sb@1.match_cnt", "@25000ps", "-b", "-10ns", "-e", "+10ns")
        self.assertEqual(out, ["# at 25000ps", "time\trel\tvalue", "15000ps\t-10000ps\t32'h00000001",
                               "20000ps\t-5000ps\t32'h00000002", "30000ps\t+5000ps\t32'h00000003"])
        # -1cyc / +1cyc from 25000ps: 15000ps..35000ps
        rc, out, err = self.objq("changes", "F", "my_sb@1.match_cnt", "@25000ps", "-b", "-1cyc", "-e", "+1cyc",
                                 "--clk", "tb_top.clk")
        self.assertEqual(out, ["# at 25000ps clk tb_top.clk", "time\trel\tvalue", "15000ps\t-1cyc\t32'h00000001",
                               "20000ps\t-1cyc\t32'h00000002", "30000ps\t0cyc\t32'h00000003"])

    def test_changes_deref(self):
        rc, out, err = self.objq("changes", "F", "my_sb@1.last.addr")
        self.assertEqual((rc, out), (1, []))
        self.assertIn("only in value", err[0])

    def test_changes_rtl_name(self):
        rc, out, err = self.objq("changes", "F", "tb_top.clk", "-b", "0")
        self.assertEqual(rc, 1)
        self.assertTrue(err[-1].startswith("try: ") and err[-1].endswith(" changes F tb_top.clk -b 0"), err)

    def test_find(self):
        out = self.assertRow("30000ps\t32'h00000003", "find", "F", "my_sb@1.match_cnt", "--eq", "3")
        self.assertEqual(out, ["time\tvalue", "30000ps\t32'h00000003"])
        # the value in effect at -b counts, at -b
        self.assertRow("35000ps\t32'h00000003", "find", "F", "my_sb@1.match_cnt", "--eq", "'h3", "-b", "35ns")
        rc, out, err = self.objq("find", "F", "my_sb@1.match_cnt", "--eq", "'h2", "-b", "35ns")
        self.assertEqual(out, ["time\tvalue", "(none in 35000ps..40000ps)"])
        self.assertRow("20000ps\tmy_item@2", "find", "F", "my_sb@1.last", "--eq", "my_item@2")
        self.assertRow("30000ps\t8'hzz", "find", "F", "my_item@2.addr", "--x")
        # a string field compares as text: 10 is no ambiguous number there
        rc, out, err = self.objq("find", "F", "pkt@1.name", "--eq", "10")
        self.assertEqual((rc, out), (0, ["time\tvalue", "(none in 0ps..40000ps)"]), err)

    def test_find_all_and_born_late(self):
        out = self.assertRow("20000ps\t8'h20", "find", "F", "my_item@3.addr", "--eq", "'h20", "--all")
        self.assertEqual(out[1:], ["20000ps\t8'h20"])
        # the time before birth holds no 0
        rc, out, err = self.objq("find", "F", "my_item@3.addr", "--eq", "0")
        self.assertEqual(out, ["time\tvalue", "(none in 0ps..40000ps)"])

    def test_find_needs_one_test(self):
        rc, out, err = self.objq("find", "F", "my_sb@1.match_cnt")
        self.assertEqual((rc, err[0]), (1, "objq find: error: give exactly one of --eq V or --x"))

    def test_sample(self):
        out = self.assertRow("2\t25000ps\t32'h00000002",
                             "sample", "F", "--clk", "tb_top.clk", "my_sb@1.match_cnt", "-e", "40ns")
        self.assertEqual(out, ["edge\ttime\tmy_sb@1.match_cnt", "0\t5000ps\t32'h00000000",
                               "1\t15000ps\t32'h00000001", "2\t25000ps\t32'h00000002",
                               "3\t35000ps\t32'h00000003"])
        self.assertRow("3\t35000ps\t32'h00000003", "sample", "F", "--clk", "tb_top.clk",
                       "--when", "my_sb@1.match_cnt == 3", "my_sb@1.match_cnt")

    def test_sample_post_and_born_late(self):
        # tb_top.clk2 rises at 10000ps, when match_cnt changes: before it 0, --post 1
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk2", "my_sb@1.match_cnt", "my_item@3.addr")
        self.assertEqual(out, ["edge\ttime\tmy_sb@1.match_cnt\tmy_item@3.addr",
                               "0\t10000ps\t32'h00000000\t-", "1\t30000ps\t32'h00000002\t8'h20"])
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk2", "my_sb@1.match_cnt", "--post")
        self.assertEqual(out[1:], ["0\t10000ps\t32'h00000001", "1\t30000ps\t32'h00000003"])

    def test_sample_rel(self):
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk", "my_sb@1.match_cnt", "@25000ps",
                                 "-b", "-1cyc", "-e", "+1cyc")
        self.assertEqual(out, ["# at 25000ps clk tb_top.clk", "edge\ttime\trel\tmy_sb@1.match_cnt",
                               "0\t15000ps\t-1cyc\t32'h00000001", "1\t25000ps\t0cyc\t32'h00000002",
                               "2\t35000ps\t+1cyc\t32'h00000003"])

    def test_sample_window_edges(self):
        # -b on an edge where the field changes (clk2 rises at 10000ps, match_cnt 0 -> 1 then):
        # the value just before the edge is read too
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk2", "my_sb@1.match_cnt", "-b", "10ns")
        self.assertEqual(out, ["edge\ttime\tmy_sb@1.match_cnt", "0\t10000ps\t32'h00000000",
                               "1\t30000ps\t32'h00000002"], err)
        # @T outside an absolute -b/-e: rel cyc reads the edges from @T, the rows are the
        # window's edges only, numbered from 0
        note = "# note: @T sets only the rel column; the window is -b/-e"
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk", "my_sb@1.match_cnt", "@5000ps",
                                 "-b", "20ns", "-e", "30ns")
        self.assertEqual(out, [note, "# at 5000ps clk tb_top.clk", "edge\ttime\trel\tmy_sb@1.match_cnt",
                               "0\t25000ps\t+2cyc\t32'h00000002"], err)
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk", "my_sb@1.match_cnt", "@35000ps",
                                 "-b", "10ns", "-e", "20ns")
        self.assertEqual(out, [note, "# at 35000ps clk tb_top.clk", "edge\ttime\trel\tmy_sb@1.match_cnt",
                               "0\t15000ps\t-2cyc\t32'h00000001"], err)

    def test_sample_when_one_vc(self):
        log = os.path.join(self.tmp, "log")
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk", "--when", "my_item@3.addr == 8'h20",
                                 "my_sb@1.match_cnt", FAKE_OBJ_LOG=log)
        self.assertEqual(out, ["edge\ttime\tmy_sb@1.match_cnt", "2\t25000ps\t32'h00000002",
                               "3\t35000ps\t32'h00000003"], err)
        with open(log) as f:
            reqs = f.read().split()
        self.assertEqual((reqs.count("start"), reqs.count("vc")), (1, 1), reqs)

    def test_sample_when_rtl_name(self):
        # --when names are read like the others; --clk is RTL by design
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.clk", "--when", "tb_top.rst == 1",
                                 "my_sb@1.match_cnt")
        self.assertEqual((rc, err), (1, ["objq sample: error: read RTL signals with fsdbq and class object"
                                         " fields with objq: tb_top.rst"]))

    def test_value_cyc(self):
        out = self.assertRow("my_sb@1.match_cnt\t32'h00000002",
                             "value", "F", "my_sb@1.match_cnt", "@5000ps+2cyc", "--clk", "tb_top.clk")
        self.assertIn("# at 25000ps clk tb_top.clk", out)
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt", "@5000ps+9cyc", "--clk", "tb_top.clk")
        self.assertEqual((rc, err[0]), (1, "objq value: error: @5000ps+9cyc: only 3 rising edges after 5000ps"))

    def test_list_cyc(self):
        rc, out, err = self.objq("list", "F", "--class", "my_item", "-b", "5000ps+1cyc", "--clk", "tb_top.clk")
        self.assertEqual(out[1:], ["my_item@3\t$unit.my_item\t-\t20000ps\t26"], err)

    def test_clk_checks(self):  # Review Focus 4
        rc, out, err = self.objq("sample", "F", "--clk", "my_sb@1.match_cnt", "my_sb@1.match_cnt")
        self.assertEqual((rc, out, err[0]), (1, [], "objq sample: error: --clk must be an RTL clock,"
                                                     " not a class object field: my_sb@1.match_cnt"))
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.bus", "my_sb@1.match_cnt")
        self.assertEqual((rc, out, err[0]), (1, [], "objq sample: error: --clk must be a 1-bit signal:"
                                                     " tb_top.bus is 8 bits"))
        rc, out, err = self.objq("sample", "F", "--clk", "no.clk", "my_sb@1.match_cnt")
        self.assertEqual((rc, out, err[0]), (2, [], "objq sample: error: signal not found: no.clk"))
        # a real or string RTL variable has no width ('-'): exit 1, not a helper failure
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt", "@0", "--clk", "tb_top.r")
        self.assertEqual((rc, out, err), (1, [], ["objq value: error: --clk must be a 1-bit signal:"
                                                  " tb_top.r is a real variable"]))
        rc, out, err = self.objq("sample", "F", "--clk", "tb_top.s", "my_sb@1.match_cnt")
        self.assertEqual((rc, out, err), (1, [], ["objq sample: error: --clk must be a 1-bit signal:"
                                                  " tb_top.s is a string variable"]))
        rc, out, err = self.objq("value", "F", "my_sb@1.match_cnt", "@0", "--clk", "no.clk")
        self.assertEqual((rc, err[0]), (2, "objq value: error: signal not found: no.clk"))

    def start(self, cmd, env):
        """Popen of cmd in its own session (cleaned up with the session)."""
        p = subprocess.Popen(cmd, cwd=self.tmp, env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)

        def cleanup():
            if p.poll() is None:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except OSError:
                    pass
            if not p.stdout.closed:  # no communicate() yet, or it timed out
                p.communicate()
        self.addCleanup(cleanup)
        return p

    def pid_from(self, path):
        """The pid written to path, once it is there; the process is killed at cleanup."""
        end = time.time() + 10
        text = ""
        while not text.endswith("\n") and time.time() < end:
            time.sleep(0.01)
            if os.path.exists(path):
                with open(path) as f:
                    text = f.read()
        pid = int(text)

        def kill():
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        self.addCleanup(kill)
        return pid

    def assertGone(self, pid):
        """pid ends (and is reaped) within 1 s."""
        end = time.time() + 1
        while time.time() < end:
            try:
                os.kill(pid, 0)
            except OSError:
                return
            time.sleep(0.01)
        self.fail("process %d still there" % pid)

    def slow_list(self, cmd, signal_it, rc):
        """Run cmd (objq list F, maybe under timeout) against a helper that sleeps 30 s
        on its first objects request; once it sleeps, signal_it(Popen). cmd ends with rc
        within 2 s, prints nothing, and the helper is gone."""
        pidf = os.path.join(self.tmp, "pid")
        if os.path.exists(pidf):
            os.unlink(pidf)
        p = self.start(cmd, dict(self.env, FAKE_OBJ_SLEEP="30", FAKE_OBJ_PID=pidf))
        pid = self.pid_from(pidf)
        t0 = time.time()
        signal_it(p)
        out, err = p.communicate(timeout=10)
        self.assertLess(time.time() - t0, 2)
        self.assertEqual((p.returncode, out), (rc, b""), err)
        self.assertGone(pid)

    def test_sigterm_ends_the_helper(self):  # Review Focus 1
        self.slow_list([OBJQ, "list", "F"], lambda p: p.send_signal(signal.SIGTERM), 143)

    def test_signal_to_the_process_group(self):
        # the wrapper forwards the signal it also gets: objq.py sees a second one
        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            self.slow_list([OBJQ, "list", "F"], lambda p: os.killpg(p.pid, sig), 143)

    def test_timeout(self):
        # timeout(1) signals the command, then its whole process group; 124: timed out
        t0 = time.time()
        self.slow_list(["timeout", "1", OBJQ, "list", "F"], lambda p: None, 124)
        self.assertLess(time.time() - t0, 3)

    def test_signal_during_build(self):
        """A compiler still running when objq is cancelled is killed, its output removed."""
        cxx = os.path.join(self.tmp, "cxx")
        cpid = os.path.join(self.tmp, "cxx.pid")
        write_script(cxx, '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && : > "$2"; shift; done\n'
                          'echo $$ > %s\nexec sleep 30\n' % cpid)
        bd = os.path.join(self.tmp, "bd")
        env = dict(self.env, OBJQ_BUILDDIR=bd, OBJQ_CXX=cxx, VERDI_HOME=self.tmp)
        del env["OBJQ_HELPER"]
        p = self.start([OBJQ, "info", "F"], env)
        pid = self.pid_from(cpid)
        self.assertTrue(os.path.exists(os.path.join(bd, "fsdbobj.tmp")))
        t0 = time.time()
        os.killpg(p.pid, signal.SIGTERM)
        out, err = p.communicate(timeout=10)
        self.assertLess(time.time() - t0, 2)
        self.assertEqual((p.returncode, out, err), (143, b"", b""))
        self.assertGone(pid)
        self.assertEqual(os.listdir(bd), [".lock"])

    def test_cannot_open(self):
        bad = os.path.join(self.tmp, "bad")
        write_script(bad, '#!/bin/sh\necho "fsdbobj: cannot open $2" >&2\nexit 1\n')
        rc, out, err = self.objq("info", "F", OBJQ_HELPER=bad)
        self.assertEqual((rc, out), (4, []))
        cwd = os.path.realpath(self.tmp)
        self.assertEqual(err, ["objq info: error: cannot open FSDB: %s" % os.path.join(cwd, "F")])
        rc, out, err = self.objq("info", "nosuch.fsdb")
        self.assertEqual((rc, err[0]), (1, "objq info: error: no such FSDB: %s"
                                         % os.path.join(cwd, "nosuch.fsdb")))

    def test_helper_fails(self):
        bad = os.path.join(self.tmp, "bad")
        write_script(bad, '#!/bin/sh\necho "fsdbobj: crashed" >&2\nexit 3\n')
        rc, out, err = self.objq("list", "F", OBJQ_HELPER=bad)
        self.assertEqual((rc, out, err), (3, [], ["objq list: error: fsdbobj info failed (rc 3)"]))
        rc, out, err = self.objq("list", "F", OBJQ_HELPER=bad, OBJQ_DEBUG="1")
        self.assertEqual((rc, err), (3, ["fsdbobj: crashed", "fsdbobj info failed (rc 3)",
                                         "objq list: error: fsdbobj info failed (rc 3)"]))

    def test_usage_errors(self):
        rc, out, err = self.objq("list", "F", "@0")
        self.assertEqual((rc, err[0]), (1, "objq list: error: unexpected argument @0"))
        rc, out, err = self.objq("list", "F", "--at", "0")
        self.assertEqual((rc, err[0]), (1, "objq list: error: --at belongs to fields, value, changes,"
                                           " find, sample"))
        rc, out, err = self.objq("objs", "F")
        self.assertEqual((rc, err[0]), (1, "objq: error: unknown command objs"))

    def test_help(self):
        rc, out, err = self.objq()
        self.assertEqual(rc, 1)
        self.assertTrue(out[0].startswith("usage: objq"), out)
        rc, out, err = self.objq("value", "-h")
        self.assertEqual(rc, 0)
        self.assertIn("  objq value F my_sb@1.match_cnt uvm_test_top.env.sb.m_name @25000ps", out)

    def test_python_choice(self):
        """python3 from PATH only when it is 3.6 or newer, else the newest python3.N
        under $VERDI_HOME/platform/linux64/Python/bin; none: exit 4."""
        bin_dir = os.path.join(self.tmp, "bin")
        pydir = os.path.join(self.tmp, "verdi", "platform", "linux64", "Python", "bin")
        os.makedirs(bin_dir)
        os.makedirs(pydir)
        marker = os.path.join(self.tmp, "ran")
        for name, text in (("python3", "#!/bin/sh\nexit 1\n"),  # too old: the version check fails
                           ("python3.10", None), ("python3.6", None), ("python3.9-config", None)):
            d = bin_dir if name == "python3" else pydir
            write_script(os.path.join(d, name), text or '#!/bin/sh\necho %s >> %s\nexec "%s" "$@"\n'
                         % (name, marker, sys.executable))
        env = dict(self.env, PATH=bin_dir + os.pathsep + os.environ["PATH"], HOME=self.tmp,
                   VERDI_HOME=os.path.join(self.tmp, "verdi"))
        del env["OBJQ_PYTHON"]
        p = subprocess.Popen([OBJQ, "info", "F"], cwd=self.tmp, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate()
        self.assertEqual(p.returncode, 0, err)
        with open(marker) as f:
            self.assertEqual(f.read(), "python3.10\n")
        env["VERDI_HOME"] = self.tmp  # no Python there
        p = subprocess.Popen([OBJQ, "info", "F"], cwd=self.tmp, env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate()
        self.assertEqual((p.returncode, out), (4, b""))
        self.assertIn(b"set OBJQ_PYTHON", err)

    def test_source_has_no_license_code(self):
        for name in ("objq.py", "objq"):
            with open(os.path.join(HERE, name)) as f:
                src = f.read()
            for word in ("pynpi", "npisys", "SNPSLMD_LICENSE_FILE", "LM_LICENSE_FILE", "fsdb_tool"):
                self.assertNotIn(word, src, name)


class TestParser(unittest.TestCase):
    def setUp(self):
        import objq
        self.Q = objq

    def test_examples_parse(self):
        for cmd, examples in self.Q.EXAMPLES.items():
            self.assertTrue(1 <= len(examples) <= 2, cmd)
            for ex in examples:
                self.assertTrue(ex.startswith("objq %s F" % cmd), ex)
                self.assertEqual(self.Q.parse_argv(shlex.split(ex)[1:]).cmd, cmd)
        self.assertEqual(set(self.Q.EXAMPLES), set(self.Q.USAGE))
        self.assertEqual(set(self.Q.COLS), set(self.Q.USAGE))

    def test_options(self):
        P = self.Q.parse_argv
        a = P(["list", "F", "--class", "my_item", "--grep", "sb", "-b", "1ns", "-e", "2ns",
               "--clk", "tb_top.clk", "--max", "5", "--bin"])
        self.assertEqual((a.fsdb, a.cls, a.grep, a.b, a.e, a.clk, a.max, a.radix),
                         ("F", "my_item", "sb", "1ns", "2ns", "tb_top.clk", 5, "bin"))
        a = P(["fields", "F", "my_sb@1", "@25000ps"])
        self.assertEqual((a.obj, a.at, a.max, a.radix), ("my_sb@1", "@25000ps", 200, "hex"))
        a = P(["value", "F", "a@1.x", "b@1.y", "--at", "5ns", "--clk", "c"])
        self.assertEqual((a.sigs, a.at, a.clk), (["a@1.x", "b@1.y"], "5ns", "c"))
        a = P(["changes", "F", "a@1.x", "@5ns", "-b", "-2cyc", "-e", "+2cyc", "--rel", "cyc"])
        self.assertEqual((a.sigs, a.at, a.b, a.e, a.rel), (["a@1.x"], "@5ns", "-2cyc", "+2cyc", "cyc"))
        a = P(["find", "F", "a@1.x", "--eq", "3", "--all"])
        self.assertEqual((a.sig, a.eq, a.x, a.all), ("a@1.x", "3", False, True))
        a = P(["sample", "F", "--clk", "c", "a@1.x", "--when", "a@1.x == 1", "--post"])
        self.assertEqual((a.sigs, a.clk, a.when, a.post), (["a@1.x"], "c", "a@1.x == 1", True))
        for argv in (["sample", "F", "a@1.x"], ["info", "F", "--max", "3"]):
            with self.assertRaises(QError) as cm:
                P(argv)
            self.assertEqual(cm.exception.code, 1, argv)


if __name__ == "__main__":
    unittest.main()
