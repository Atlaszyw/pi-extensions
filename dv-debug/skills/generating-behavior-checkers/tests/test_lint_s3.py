import json
import unittest

from helpers import Work, run

from test_lint_s1 import ROWS, SECTIONS
from test_lint_s2 import SMAP

CLEAN = '''module chk_arb;
  import chk_pkg::*;
  logic clk, rst_n; logic [1:0] req, gnt;
  initial chk_register("CHK_ARB_001");
  a_CHK_ARB_001: assert property (@(posedge clk) disable iff (!rst_n) req == 2'b11 |-> gnt != 0)
    else chk_fail("CHK_ARB_001", "no grant");
  c_CHK_ARB_001: cover property (@(posedge clk) req == 2'b11) chk_act("CHK_ARB_001");
endmodule
'''
CLEAN2 = CLEAN.replace("ARB", "DISP").replace("chk_arb", "chk_disp")


class LintS3(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        Work.ok(self.w.init())
        rows = ROWS
        for r in rows:
            Work.ok(self.w.add("checkers", 1, Status="draft", **r))
        for s in SECTIONS:
            Work.ok(self.w.add("sections", 1, **s))
        for s in SMAP:
            Work.ok(self.w.add("signal_map", 2, **s))
        for r in rows:
            Work.ok(self.w.set("checkers", 2, {"Chk_ID": r["Chk_ID"]}, Observability="port",
                               Map_Keys="req;gnt", Status="mapped"))
        self.w.write_env()
        self.w.set_probe("ok")
        Work.ok(run("scaffold", f"--dir={self.w.chk}"))
        self.gen = self.w.root / "checkers" / "gen"
        self.put("chk_arb.sv", CLEAN)
        self.put("chk_disp.sv", CLEAN2)
        for cat in ("ONCE", "ORD"):
            self.put(f"chk_{cat.lower()}.sv", CLEAN.replace("ARB", cat).replace("chk_arb", f"chk_{cat.lower()}"))
        for cid, f in (("CHK_ARB_001", "chk_arb.sv"), ("CHK_DISP_001", "chk_disp.sv"),
                       ("CHK_ONCE_001", "chk_once.sv"), ("CHK_ORD_001", "chk_ord.sv")):
            Work.ok(self.w.set("checkers", 3, {"Chk_ID": cid}, Form="module", Artifact=f"checkers/gen/{f}",
                               Status="generated"))
        run("scaffold", f"--dir={self.w.chk}")  # refresh checkers.f with the new files

    def put(self, name, text):
        (self.gen / name).write_text(text, encoding="utf-8")

    def assertHas(self, level, code):
        self.assertIn((level, code), self.w.codes(3))

    def test_clean_stage3(self):
        rc, out = self.w.lint(3)
        s3 = [f for f in out["findings"] if f["code"].startswith("s3/")]
        self.assertEqual(s3, [], out["findings"])
        self.assertEqual(rc, 0, out["findings"])

    def test_no_artifact(self):
        (self.gen / "chk_disp.sv").unlink()
        self.assertHas("ERROR", "s3/no-artifact")
        Work.ok(self.w.set("checkers", 3, {"Chk_ID": "CHK_DISP_001"}, Artifact=""))
        self.assertHas("ERROR", "s3/no-artifact")

    def test_label_missing(self):
        self.put("chk_arb.sv", CLEAN.replace("c_CHK_ARB_001", "x_other"))
        self.assertHas("ERROR", "s3/label-missing")

    def test_raw_report_rejected(self):
        self.put("chk_arb.sv", CLEAN.replace('chk_fail("CHK_ARB_001", "no grant")',
                                             '$error("[CHK:CHK_ARB_001] @%0t bad", $time)'))
        self.assertHas("ERROR", "s3/raw-report")

    def test_raw_report_variants(self):
        for bad in ('$fatal(1, "[CHK:CHK_ARB_001] x");', '`uvm_info("C", "[CHK:CHK_ARB_001] x", UVM_LOW)',
                    '$display("[CHK_STAT:CHK_ARB_001] act=0 fail=0");'):
            self.put("chk_arb.sv", CLEAN.replace("endmodule", f"  initial {bad}\nendmodule"))
            self.assertHas("ERROR", "s3/raw-report")
        self.put("chk_arb.sv", CLEAN)
        self.put("chk_uvm_pkg.sv", 'package chk_uvm_pkg;\n  function void f(); $display("[CHK:X] y"); endfunction\nendpackage\n')
        self.assertHas("ERROR", "s3/raw-report")

    def test_slang_skips_uvm_pkg_with_warning(self):
        self.put("chk_uvm_pkg.sv", "package chk_uvm_pkg;\n  import not_there::*;\nendpackage\n")
        run("scaffold", f"--dir={self.w.chk}")
        codes = self.w.codes(3)
        self.assertIn(("WARN", "s3/slang-skip-uvm-pkg"), codes)
        self.assertNotIn(("ERROR", "s3/slang"), codes)

    PKG_USER = CLEAN.replace("logic clk,", "ext_pkg::t_two x2; logic clk,")
    COMPILE_PKG = ("/home/main/Projects/slang/build/bin/slang --top tb_top rtl/mini_hub.sv extra/ext_pkg.sv "
                   "tb/tb_top.sv {CHK_F}")

    def _pkg_outside_rtl(self):
        (self.w.root / "extra").mkdir()
        (self.w.root / "extra" / "ext_pkg.sv").write_text("package ext_pkg;\n  typedef logic [1:0] t_two;\nendpackage\n")
        self.put("chk_arb.sv", self.PKG_USER)

    def test_precheck_default_takes_compile_files_before_chk_f(self):
        self._pkg_outside_rtl()
        self.assertHas("ERROR", "s3/slang")  # compile line does not list the package: slang cannot resolve it
        self.w.write_env(build__compile=self.COMPILE_PKG)
        self.assertNotIn(("ERROR", "s3/slang"), self.w.codes(3))

    def test_precheck_explicit_list(self):
        self._pkg_outside_rtl()
        self.w.write_env(build__precheck=["extra/ext_pkg.sv"])
        self.assertNotIn(("ERROR", "s3/slang"), self.w.codes(3))
        self.w.write_env(build__precheck=["extra/missing.sv"])  # explicit list replaces the compile-line default
        self.assertHas("ERROR", "s3/slang")

    def test_uvm_report_slang_ok(self):
        self.w.write_env(env__report="uvm")
        Work.ok(run("scaffold", f"--dir={self.w.chk}"))
        self.assertNotIn(("ERROR", "s3/slang"), self.w.codes(3))

    def test_forbidden_sva_shorthands(self):
        for sh in ("##[+]", "##[*]", "##[ + ]"):
            self.put("chk_arb.sv", CLEAN.replace("|-> gnt != 0", f"|-> {sh} gnt != 0"))
            self.assertHas("ERROR", "s3/forbidden-sva")

    def test_forbidden_sva(self):
        self.put("chk_arb.sv", CLEAN.replace("|-> gnt != 0", "|-> s_eventually gnt != 0"))
        self.assertHas("ERROR", "s3/forbidden-sva")
        self.put("chk_arb.sv", CLEAN.replace("|-> gnt != 0", "|-> ##[1:$] gnt != 0"))
        self.assertHas("ERROR", "s3/forbidden-sva")

    def test_pending_active(self):
        Work.ok(self.w.set("checkers", 3, {"Chk_ID": "CHK_DISP_001"}, Status="pending"))
        self.assertHas("ERROR", "s3/pending-active")
        self.put("chk_disp.sv", "// TODO(pending:CHK_DISP_001)\n")
        self.assertNotIn(("ERROR", "s3/pending-active"), self.w.codes(3))
        self.assertNotIn(("ERROR", "s3/label-missing"), self.w.codes(3))

    def test_out_of_scope_edit_in_fix_mode(self):
        import sys
        meta = self.w.meta()
        from helpers import TOOL
        sys.path.insert(0, str(TOOL.parent))
        from chklib import store
        meta["gen_hashes"] = {n: store.file_sha(str(self.gen / n)) for n in ("chk_arb.sv", "chk_disp.sv")}
        meta["fix_scope"] = "CHK_ARB_001"
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(meta), encoding="utf-8")
        self.put("chk_arb.sv", CLEAN + "// edit in scope\n")
        self.assertNotIn(("ERROR", "s3/out-of-scope-edit"), self.w.codes(3))
        self.put("chk_disp.sv", CLEAN2 + "// edit out of scope\n")
        self.assertHas("ERROR", "s3/out-of-scope-edit")

    def _scope(self, scope):
        import sys
        from helpers import TOOL
        sys.path.insert(0, str(TOOL.parent))
        from chklib import store
        meta = self.w.meta()
        meta["gen_hashes"] = {n: store.file_sha(str(self.gen / n)) for n in sorted(p.name for p in self.gen.iterdir())}
        meta["fix_scope"] = scope
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(meta), encoding="utf-8")

    def test_fix_scope_list_allows_every_id_but_not_a_third(self):
        self._scope(["CHK_ARB_001", "CHK_DISP_001"])
        self.put("chk_arb.sv", CLEAN + "// a\n")
        self.put("chk_disp.sv", CLEAN2 + "// b\n")
        self.assertNotIn(("ERROR", "s3/out-of-scope-edit"), self.w.codes(3))
        self.put("chk_once.sv", CLEAN.replace("ARB", "ONCE").replace("chk_arb", "chk_once") + "// c\n")
        self.assertHas("ERROR", "s3/out-of-scope-edit")

    def test_fix_scope_allows_scaffold_files(self):
        self._scope(["CHK_ARB_001"])
        for n in ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv", "checkers.f"):
            with open(self.gen / n, "a", encoding="utf-8") as f:
                f.write("\n// scaffold rewrite\n")
        self.assertNotIn(("ERROR", "s3/out-of-scope-edit"), self.w.codes(3))

    def test_slang_error(self):
        self.put("chk_arb.sv", CLEAN.replace("endmodule", "  nonsense_type zzz;\nendmodule"))
        self.assertHas("ERROR", "s3/slang")

    def test_slang_missing_is_warning(self):
        import os
        os.environ["CHKGEN_SLANG"] = "/nonexistent/slang"
        self.addCleanup(os.environ.pop, "CHKGEN_SLANG")
        self.assertHas("WARN", "s3/slang-missing")


class FindSlang(unittest.TestCase):
    def test_find_slang_prefers_env_then_path(self):
        import os
        import shutil
        import stat
        import sys
        import tempfile
        from helpers import TOOL
        sys.path.insert(0, str(TOOL.parent))
        from chklib import lint
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        fake = os.path.join(d, "slang")
        with open(fake, "w") as fh:
            fh.write("#!/bin/sh\n")
        os.chmod(fake, stat.S_IRWXU)
        old = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(old)))
        os.environ["CHKGEN_SLANG"] = "/opt/x/slang"
        self.assertEqual(lint.find_slang(), "/opt/x/slang")
        del os.environ["CHKGEN_SLANG"]
        os.environ["PATH"] = d
        self.assertEqual(lint.find_slang(), fake)


if __name__ == "__main__":
    unittest.main()
