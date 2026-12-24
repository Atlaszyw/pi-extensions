#!/usr/bin/env python3
import json
import os
import shutil
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = os.path.dirname(HERE)
SERVER = os.path.join(PKG, "mcp", "dv-tools-mcp")


class TestSetupOpencode(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="setupopencode.")
        self.addCleanup(shutil.rmtree, self.home, True)
        self.config_home = os.path.join(self.home, ".config")
        self.env = dict(
            os.environ,
            HOME=self.home,
            XDG_CONFIG_HOME=self.config_home,
        )
        self.env.pop("DV_TOOLS_BIN_LINKS", None)
        self.env.pop("DV_TOOLS_PYTHON", None)

    def run_setup(self):
        p = subprocess.run(
            ["bash", os.path.join(HERE, "setup-opencode.sh")],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
        )
        return p

    def config_path(self, name="opencode.json"):
        return os.path.join(self.config_home, "opencode", name)

    def write_config(self, content, name="opencode.json"):
        path = self.config_path(name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            fh.write(content)
        return path

    def read_config(self, name="opencode.json"):
        with open(self.config_path(name)) as fh:
            return fh.read()

    def test_registers_and_links(self):
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        out = p.stdout + p.stderr
        config = json.loads(self.read_config())
        self.assertEqual(config["$schema"], "https://opencode.ai/config.json")
        self.assertEqual(
            config["mcp"]["servers"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )
        self.assertIn("registered MCP server dv-tools -> %s" % SERVER, out)
        for name in ("fsdbq", "covq", "objq", "fsdbrc", "rtlq", "vcdq"):
            link = os.path.join(self.home, ".local", "bin", name)
            self.assertEqual(
                os.path.realpath(link),
                os.path.realpath(os.path.join(PKG, "bin", name)),
                name,
            )
        self.assertIn("linked:", out)

    def test_makes_mcp_server_executable(self):
        os.chmod(SERVER, 0o644)
        self.addCleanup(os.chmod, SERVER, 0o755)
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertTrue(os.access(SERVER, os.X_OK))
        self.assertIn("made mcp/dv-tools-mcp executable", p.stdout)

    def test_runs_again_without_changes(self):
        self.assertEqual(self.run_setup().returncode, 0)
        before = self.read_config()
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        out = p.stdout + p.stderr
        self.assertEqual(self.read_config(), before)
        self.assertIn("already registered", out)
        self.assertNotIn("registered MCP server", out)
        self.assertNotIn("linked:", out)

    def test_repairs_registration_of_another_checkout(self):
        self.write_config(
            json.dumps(
                {
                    "mcp": {
                        "servers": {
                            "dv-tools": {
                                "type": "local",
                                "command": ["/gone/worktree/dv-tools/mcp/dv-tools-mcp"],
                            }
                        }
                    }
                }
            )
        )
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        out = p.stdout + p.stderr
        config = json.loads(self.read_config())
        self.assertEqual(
            config["mcp"]["servers"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )
        self.assertIn("re-registered MCP server dv-tools -> %s" % SERVER, out)
        self.assertIn("was: /gone/worktree/dv-tools", out)

    def test_repairs_legacy_registration_and_keeps_its_layout(self):
        self.write_config(
            json.dumps(
                {
                    "mcp": {
                        "other": {"type": "local", "command": ["echo"]},
                        "dv-tools": {
                            "type": "local",
                            "command": ["/gone/worktree/dv-tools/mcp/dv-tools-mcp"],
                        },
                    }
                }
            )
        )
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        config = json.loads(self.read_config())
        self.assertNotIn("servers", config["mcp"])
        self.assertEqual(
            config["mcp"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )

    def test_adds_to_existing_v1_style_mcp_entry(self):
        self.write_config(
            json.dumps(
                {
                    "mcp": {
                        "other": {"type": "local", "command": ["echo"]},
                    }
                }
            )
        )
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        config = json.loads(self.read_config())
        self.assertNotIn("servers", config["mcp"])
        self.assertEqual(
            config["mcp"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )

    def test_adds_under_servers_when_mcp_has_only_timeout(self):
        self.write_config(
            json.dumps(
                {
                    "mcp": {
                        "timeout": {"startup": 45000},
                    }
                }
            )
        )
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        config = json.loads(self.read_config())
        self.assertEqual(config["mcp"]["timeout"], {"startup": 45000})
        self.assertEqual(
            config["mcp"]["servers"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )

    def test_updates_existing_jsonc_config_and_keeps_comments(self):
        self.write_config(
            '{\n'
            '  // user comment\n'
            '  "model": "foo/bar",\n'
            '  "mcp": {\n'
            '    "servers": {\n'
            '      "other": {\n'
            '        "type": "local",\n'
            '        "command": ["echo"],\n'
            '      },\n'
            '    },\n'
            '  },\n'
            '}\n',
            name="opencode.jsonc",
        )
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        text = self.read_config("opencode.jsonc")
        self.assertIn("// user comment", text)
        self.assertIn('"model": "foo/bar"', text)
        self.assertIn('"dv-tools"', text)
        self.assertFalse(os.path.exists(self.config_path("opencode.json")))

    def test_repairs_unparseable_config_is_not_overwritten(self):
        bad = '{"mcp": "broken"'
        self.write_config(bad)
        p = self.run_setup()
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(self.read_config(), bad)

    def test_respects_xdg_config_home(self):
        xdg = os.path.join(self.home, "custom-config")
        self.env["XDG_CONFIG_HOME"] = xdg
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        path = os.path.join(xdg, "opencode", "opencode.json")
        with open(path) as fh:
            config = json.load(fh)
        self.assertEqual(
            config["mcp"]["servers"]["dv-tools"],
            {"type": "local", "command": [SERVER]},
        )

    def test_replaces_links_into_a_removed_checkout(self):
        d = os.path.join(self.home, ".local", "bin")
        os.makedirs(d)
        os.symlink("/gone/worktree/dv-tools/bin/rtlq", os.path.join(d, "rtlq"))
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(
            os.path.realpath(os.path.join(d, "rtlq")),
            os.path.realpath(os.path.join(PKG, "bin", "rtlq")),
        )
        self.assertIn("relinked:", p.stdout)

    def test_leaves_a_foreign_command_alone(self):
        d = os.path.join(self.home, ".local", "bin")
        os.makedirs(d)
        with open(os.path.join(d, "fsdbq"), "w") as fh:
            fh.write("#!/bin/sh\necho mine\n")
        p = self.run_setup()
        self.assertEqual(p.returncode, 0, p.stderr)
        with open(os.path.join(d, "fsdbq")) as fh:
            self.assertEqual(fh.read(), "#!/bin/sh\necho mine\n")
        self.assertIn("left alone", p.stdout + p.stderr)


if __name__ == "__main__":
    unittest.main()
