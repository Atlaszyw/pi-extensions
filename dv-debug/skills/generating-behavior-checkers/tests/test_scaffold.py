import os
import sys
import subprocess
import unittest

from helpers import Work, run

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from chklib.lint import find_slang  # noqa: E402
SLANG = find_slang()


class Scaffold(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        Work.ok(self.w.init())
        self.w.write_env()
        self.gen = self.w.root / "checkers" / "gen"

    def scaffold(self):
        return Work.ok(run("scaffold", f"--dir={self.w.chk}"))

    def test_scaffold_writes_four_files_and_filelist_order(self):
        self.gen.mkdir(parents=True)
        for n in ("chk_zeta.sv", "chk_alpha.sv", "chk_uvm_pkg.sv"):
            (self.gen / n).write_text("// x\n")
        self.scaffold()
        for n in ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv", "checkers.f"):
            self.assertTrue((self.gen / n).is_file(), n)
        lines = (self.gen / "checkers.f").read_text().split()
        g = "checkers/gen/"
        self.assertEqual(lines, [g + n for n in ("chk_pkg.sv", "chk_uvm_pkg.sv", "chk_alpha.sv", "chk_zeta.sv",
                                                 "chk_report.sv", "chk_dump.sv")])
        self.assertIn("import chk_uvm_pkg::*;", (self.gen / "chk_report.sv").read_text())
        self.assertTrue((self.w.root / "checkers" / "user").is_dir())

    def test_scaffold_without_uvm_pkg(self):
        self.scaffold()
        self.assertNotIn("chk_uvm_pkg", (self.gen / "chk_report.sv").read_text())
        self.assertEqual((self.gen / "checkers.f").read_text().split(),
                         ["checkers/gen/" + n for n in ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv")])
        self.assertIn("tb_top", (self.gen / "chk_dump.sv").read_text())

    def test_fsdb_define_default_and_opt_out(self):
        self.w.write_env(build__fsdb=None)  # key absent: default true
        self.scaffold()
        self.assertEqual((self.gen / "checkers.f").read_text().split()[0], "+define+CHK_FSDB")
        self.w.write_env()  # fixture sets fsdb = false
        self.scaffold()
        self.assertNotIn("+define+CHK_FSDB", (self.gen / "checkers.f").read_text())

    def test_scaffold_pkg_compiles_with_slang(self):
        self.scaffold()
        p = subprocess.run([SLANG, *[f"checkers/gen/{n}" for n in ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv")]],
                           cwd=self.w.root, capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)

    def test_scaffold_uvm_define_follows_report(self):
        self.scaffold()
        self.assertNotIn("`define CHK_UVM", (self.gen / "chk_pkg.sv").read_text())
        self.w.write_env(env__report="uvm")
        self.scaffold()
        self.assertIn("`define CHK_UVM", (self.gen / "chk_pkg.sv").read_text())

    def test_sv_api_and_plusargs(self):
        self.scaffold()
        pkg = (self.gen / "chk_pkg.sv").read_text()
        for s in ("chk_register", "chk_on", "chk_max", "chk_act", "chk_fail", "chk_stat_all",
                  "[CHK:%s] @%0t", "[CHK_STAT:%s] act=%0d fail=%0d", "CHK_OFF", "[CHK_OFF:%s]", "$realtime"):
            self.assertIn(s, pkg)
        dump = (self.gen / "chk_dump.sv").read_text()
        for s in ("`ifdef CHK_FSDB", "`ifndef VERILATOR", 'CHK_DUMP=%s', '"chk.fsdb"',
                  '$fsdbDumpvars(0, tb_top, "+mda")'):
            self.assertIn(s, dump)


if __name__ == "__main__":
    unittest.main()
