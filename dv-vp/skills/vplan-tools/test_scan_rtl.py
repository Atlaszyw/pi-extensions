#!/usr/bin/env python3
"""scan-rtl tests: python3 -m unittest -v test_scan_rtl (run in this directory).
The slang engine tests need the slang executable (else they are skipped)."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from vplanlib import dvtools_path  # noqa: E402
sys.path.insert(0, dvtools_path.find("fsdb-tool/slang_db.py") or HERE)
import slang_db  # noqa: E402

D = "testdata/scan/design.sv"
GOLDEN = os.path.join(HERE, "testdata", "scan", "grep.golden")
HAVE_SLANG = bool(slang_db.find_slang())


def scan(*args, **kw):
    env = dict(os.environ)
    env.update(kw.get("env") or {})
    p = subprocess.run([sys.executable, os.path.join(HERE, "vplan.py"), "scan-rtl"] + list(args), cwd=HERE,
                       env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    return p.returncode, p.stdout, p.stderr


class ScanCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cache = tempfile.mkdtemp(prefix="scan_rtl_test.")
        os.environ["FSDBQ_CACHE"] = cls.cache

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.cache, True)

    def hits(self, *args):
        rc, out, err = scan(*args)
        self.assertEqual(rc, 0, err)
        return [ln.split("\t") for ln in out.splitlines()]


class TestGrep(ScanCase):
    def test_grep_engine_unchanged(self):
        rc, out, err = scan("--engine=grep", D)
        self.assertEqual(out, open(GOLDEN).read())

    def test_grep_survey_clock_names(self):
        rc, out, err = scan("--survey", "--engine=grep", D)
        exact = out.split("EXACT targets", 1)[1].split("PARTIAL", 1)[0]
        self.assertIn("clk_a", exact)
        self.assertIn("clk_b", exact)
        self.assertNotIn("posedge", exact)

    def test_slang_failure_falls_back(self):
        rc, out, err = scan(D, env={"FSDBQ_SLANG": "/nonexistent/slang"})
        self.assertEqual(rc, 0)
        self.assertIn("slang", err)
        self.assertEqual(out, open(GOLDEN).read())

    def test_no_dv_tools_falls_back(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        alone = os.path.join(tmp, "vplan-tools")
        shutil.copytree(HERE, alone, ignore=shutil.ignore_patterns("__pycache__", "rtlq"))
        p = subprocess.run([sys.executable, os.path.join(alone, "vplan.py"), "scan-rtl", "--kinds=fsm",
                            os.path.join(HERE, D)], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True, env=dict(os.environ, DV_TOOLS="", HOME=tmp))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("dv-tools not found", p.stderr)

    def test_engine_slang_required(self):
        rc, out, err = scan("--engine=slang", D, env={"FSDBQ_SLANG": "/nonexistent/slang"})
        self.assertEqual(rc, 3)
        self.assertIn("slang", err)


@unittest.skipUnless(HAVE_SLANG, "slang not installed")
class TestSlang(ScanCase):
    def test_default_engine_is_slang(self):
        self.assertTrue(all("[slang]" in h[2] for h in self.hits("--kinds=fsm", D)))

    def test_slang_fsm_hits_are_exact(self):
        hits = self.hits("--engine=slang", "--kinds=fsm", D)
        lines = sorted(int(h[0].rsplit(":", 1)[1]) for h in hits)
        self.assertEqual(lines, [18, 41, 42, 43, 44])   # st_q's declaration and its 4 transitions
        self.assertTrue(all(h[0].startswith(D + ":") and h[1] == "fsm" for h in hits))
        decl = [h for h in hits if h[0].endswith(":18")][0]
        self.assertIn("S_IDLE,S_RUN,S_END", decl[2])

    def test_slang_cdc_and_waivers(self):
        hits = self.hits("--engine=slang", "--kinds=cdc", D)
        text = "\n".join("\t".join(h) for h in hits)
        self.assertIn("top.a_cnt", text)
        self.assertIn("cdc: false_path", text)       # the waiver comment, by grep
        self.assertNotIn(D + ":25\t", text)           # '// clock domain A' is not a waiver
        sync = [h for h in hits if h[0] == D + ":57"]
        self.assertIn("2-flop", sync[0][2])

    def test_uninit_exact(self):
        text = "\n".join("\t".join(h) for h in self.hits("--engine=slang", "--kinds=uninit-q", D))
        for reg in ("top.r_nr", "top.d_q", "top.go_meta"):
            self.assertIn(reg, text)
        for reg in ("top.b_s1", "top.st_q", "top.a_cnt"):
            self.assertNotIn(reg + " ", text)

    def test_param_hits(self):
        text = "\n".join("\t".join(h) for h in self.hits("--engine=slang", "--kinds=param", D))
        self.assertIn("parameter DEPTH = 8 (top.u_fifo)", text)
        self.assertIn("localparam AW = 3 (top.u_fifo)", text)

    def test_grep_kinds_unchanged_under_slang(self):
        g = [h for h in self.hits("--engine=grep", "--kinds=error,timing,fallback", D)]
        s = [h for h in self.hits("--engine=slang", "--kinds=error,timing,fallback", D)]
        self.assertEqual(g, s)

    def test_survey_exact(self):
        rc, out, err = scan("--survey", D)
        exact = out.split("EXACT targets", 1)[1].split("PARTIAL", 1)[0]
        self.assertIn("top.clk_a", exact)
        self.assertIn("top.clk_b", exact)
        self.assertIn("parameters (overridable)", exact)
        self.assertIn("top.u_fifo.DEPTH = 8", exact)
        self.assertIn("fifo", exact)

    def test_directory_and_filelist_sources(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        f = os.path.join(tmp, "files.f")
        with open(f, "w") as fh:
            fh.write(os.path.join(HERE, D) + "\n")
        self.assertTrue(self.hits("--engine=slang", "--kinds=fsm", "-f", f))
        self.assertTrue(self.hits("--engine=slang", "--kinds=fsm", "testdata/scan"))

    def test_statements_slang_could_not_fully_compile_are_kept(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        shutil.copy(os.path.join(HERE, "testdata", "scan", "err.sv.txt"), os.path.join(tmp, "err.sv"))
        rc, out, err = scan("--engine=slang", "--kinds=uninit-q", os.path.join(tmp, "err.sv"))
        self.assertEqual(rc, 0, err)
        self.assertIn("err.busy_q not-reset", out)    # in a process that also uses a missing package's name
        self.assertIn("slang reported", err)

    def test_symlinked_directories_are_followed(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        real = os.path.join(tmp, "real")
        os.makedirs(real)
        shutil.copy(os.path.join(HERE, D), os.path.join(real, "design.sv"))
        os.makedirs(os.path.join(tmp, "rtl"))
        os.symlink(real, os.path.join(tmp, "rtl", "ip"))
        for engine in ("slang", "grep"):
            self.assertTrue(self.hits("--engine=" + engine, "--kinds=fsm", os.path.join(tmp, "rtl")), engine)


if __name__ == "__main__":
    unittest.main()
