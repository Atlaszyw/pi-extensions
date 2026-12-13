#!/usr/bin/env python3
"""setup-claude.sh with a stand-in `claude` and a temporary HOME. python3 -m unittest -v test_setup_claude"""
import os
import shutil
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
FAKE = """#!/bin/sh
echo "$@" >> "$HOME/claude.log"
if [ "$1 $2" = "mcp get" ]; then grep -q "^mcp add" "$HOME/claude.log"; exit $?; fi
"""


class TestSetupClaude(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="setupclaude.")
        self.addCleanup(shutil.rmtree, self.home, True)
        fake_bin = os.path.join(self.home, "fakebin")
        os.makedirs(fake_bin)
        with open(os.path.join(fake_bin, "claude"), "w") as fh:
            fh.write(FAKE)
        os.chmod(os.path.join(fake_bin, "claude"), 0o755)
        self.env = dict(os.environ, HOME=self.home, PATH=fake_bin + os.pathsep + os.environ["PATH"])

    def run_setup(self):
        p = subprocess.run(["bash", os.path.join(HERE, "setup-claude.sh")], env=self.env,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout + p.stderr

    def log(self):
        with open(os.path.join(self.home, "claude.log")) as fh:
            return fh.read().splitlines()

    def test_registers_and_links(self):
        out = self.run_setup()
        adds = [ln for ln in self.log() if ln.startswith("mcp add")]
        self.assertEqual(adds, ["mcp add --scope user dv-tools -- %s" % os.path.join(PKG, "mcp", "dv-tools-mcp")])
        for name in ("fsdbq", "covq", "objq", "fsdbrc", "rtlq"):
            link = os.path.join(self.home, ".local", "bin", name)
            self.assertEqual(os.path.realpath(link), os.path.realpath(os.path.join(PKG, "bin", name)), name)
        self.assertIn("linked:", out)

    def test_runs_again_without_changes(self):
        self.run_setup()
        out = self.run_setup()
        self.assertEqual(len([ln for ln in self.log() if ln.startswith("mcp add")]), 1)
        self.assertIn("already registered", out)
        self.assertNotIn("linked:", out)

    def test_leaves_a_foreign_command_alone(self):
        d = os.path.join(self.home, ".local", "bin")
        os.makedirs(d)
        with open(os.path.join(d, "fsdbq"), "w") as fh:
            fh.write("#!/bin/sh\necho mine\n")
        out = self.run_setup()
        with open(os.path.join(d, "fsdbq")) as fh:
            self.assertEqual(fh.read(), "#!/bin/sh\necho mine\n")
        self.assertIn("left alone", out)


if __name__ == "__main__":
    unittest.main()
