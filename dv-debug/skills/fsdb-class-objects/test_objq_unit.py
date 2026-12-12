"""Unit tests for fsdbobj_client against fake_fsdbobj.py (no Verdi, no g++)."""
import json
import os
import shutil
import stat
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fsdbobj_client as C  # noqa: E402

DATA = {
    "info": [["unit", "1ps"], ["begin", "0"], ["end", "160000"], ["top", "tb_top"],
             ["top", "$object_root"]],
    "sig": [["tb_top.clk", "9", "vec", "1"]],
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
        with open(self.helper, "w") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n'
                    % (sys.executable, os.path.join(HERE, "fake_fsdbobj.py")))
        os.chmod(self.helper, os.stat(self.helper).st_mode | stat.S_IXUSR)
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
        h = self.helper_for(sigs=["tb_top.clk", "no.such"])
        self.assertEqual(h.sig("tb_top.clk"), C.SigInfo(9, "vec", 1))
        self.assertIsNone(h.sig("no.such"))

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
        h = C.hashlib.sha1(b"/v").hexdigest()[:12]
        self.assertEqual(C.build_dirs(HERE),
                         [os.path.join(HERE, "build", h), os.path.join("/cache", "objq", h)])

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


if __name__ == "__main__":
    unittest.main()
