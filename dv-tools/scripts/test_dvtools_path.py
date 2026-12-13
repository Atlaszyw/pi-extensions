#!/usr/bin/env python3
"""dvtools_path: how flow scripts outside dv-tools find it. python3 -m unittest -v test_dvtools_path"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
REPO = os.path.dirname(PKG)
sys.path.insert(0, HERE)
import dvtools_path as D  # noqa: E402

COPIES = ("dv-vp/skills/vplan-tools/vplanlib/dvtools_path.py",)


def fake_dvtools(root):
    d = os.path.join(root, "dv-tools", "fsdb-tool")
    os.makedirs(d)
    for f in ("slang_db.py", "rtlq.py"):
        open(os.path.join(d, f), "w").close()
    return d


class TestFind(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="dvtp."))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.env = dict(os.environ)
        self.addCleanup(self._restore)
        os.environ.pop("DV_TOOLS", None)
        os.environ["HOME"] = os.path.join(self.tmp, "home")

    def _restore(self):
        os.environ.clear()
        os.environ.update(self.env)

    def test_sibling_beats_DV_TOOLS(self):
        mine = fake_dvtools(os.path.join(self.tmp, "wt"))
        other = fake_dvtools(os.path.join(self.tmp, "main"))
        script = os.path.join(self.tmp, "wt", "dv-vp", "skills", "x", "lib", "s.py")
        os.makedirs(os.path.dirname(script))
        os.environ["DV_TOOLS"] = os.path.dirname(other)
        self.assertEqual(D.find("fsdb-tool/rtlq.py", here=script), mine)

    def test_DV_TOOLS_then_flat_install(self):
        script = os.path.join(self.tmp, "alone", "s.py")
        os.makedirs(os.path.dirname(script))
        self.assertIsNone(D.find("fsdb-tool/rtlq.py", here=script))
        flat = os.path.join(self.tmp, "home", "Tools", "fsdb_tool")
        os.makedirs(flat)
        open(os.path.join(flat, "rtlq.py"), "w").close()
        self.assertEqual(D.find("fsdb-tool/rtlq.py", here=script), flat)
        env = fake_dvtools(os.path.join(self.tmp, "env"))
        os.environ["DV_TOOLS"] = os.path.dirname(env)
        self.assertEqual(D.find("fsdb-tool/rtlq.py", here=script), env)

    def test_found_through_a_symlinked_skill(self):
        link = os.path.join(self.tmp, "claude", "skills", "vplan-tools")
        os.makedirs(os.path.dirname(link))
        os.symlink(os.path.join(REPO, "dv-vp", "skills", "vplan-tools"), link)
        code = "import sys; sys.path.insert(0, %r); import dvtools_path as D; print(D.find('fsdb-tool/rtlq.py'))" % (
            os.path.join(link, "vplanlib"))
        out = subprocess.run([sys.executable, "-c", code], stdout=subprocess.PIPE, universal_newlines=True,
                             env=dict(os.environ, DV_TOOLS="")).stdout.strip()
        self.assertEqual(out, os.path.join(PKG, "fsdb-tool"))

    def test_not_found_says_why(self):
        self.assertIn("dv-tools not found", D.why())
        self.assertIn("DV_TOOLS", D.why())


class TestCopies(unittest.TestCase):
    def test_copies_identical(self):
        """Packages outside dv-tools carry a copy of dvtools_path.py; edit dv-tools/scripts/dvtools_path.py."""
        with open(os.path.join(HERE, "dvtools_path.py"), "rb") as fh:
            want = fh.read()
        for c in COPIES:
            path = os.path.join(REPO, c)
            if not os.path.isdir(os.path.join(REPO, c.split("/")[0])):
                continue
            with open(path, "rb") as fh:
                self.assertEqual(fh.read(), want, "%s differs from dv-tools/scripts/dvtools_path.py" % c)


if __name__ == "__main__":
    unittest.main()
