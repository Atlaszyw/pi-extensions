"""Shared fixtures for chkgen tests. Tests drive the CLI exactly as callers do."""
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "chkgen.py"
FIXTURES = HERE.parent / "fixtures"
RULE_RE = r"\b[RDOV]\d+\b"


def run(*args):
    return subprocess.run([sys.executable, str(TOOL), *map(str, args)], capture_output=True, text=True)


def _toml(v):
    if isinstance(v, str):
        return json.dumps(v)
    if isinstance(v, (list, tuple)):
        return "[" + ", ".join(_toml(x) for x in v) + "]"
    return str(v)


class Work:
    """A temp copy of fixtures/mini_hub; after init, chk/ holds the work directory."""

    def __init__(self, fixture="mini_hub"):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name) / fixture
        shutil.copytree(FIXTURES / fixture, self.root)
        self.chk = self.root / "chk"

    def cleanup(self):
        self._tmp.cleanup()

    def init(self, *extra, docs=None, rule_re=RULE_RE):
        docs = docs or [f"{self.root / 'SPEC.md'}:spec", f"{self.root / 'RULINGS.md'}:ruling"]
        return run("init", *[f"--doc={d}" for d in docs], f"--rtl={self.root / 'rtl'}", f"--env={self.root}",
                   f"--out={self.chk}", f"--rule-id-regex={rule_re}", *extra)

    def add(self, table, stage, **cols):
        return run("add", table, f"--dir={self.chk}", f"--as-stage={stage}",
                   *[f"--set={k}={v}" for k, v in cols.items()])

    def set(self, table, stage, key, **cols):
        return run("set", table, f"--dir={self.chk}", f"--as-stage={stage}",
                   *[f"--key={k}={v}" for k, v in key.items()], *[f"--set={k}={v}" for k, v in cols.items()])

    def delete(self, table, stage, key):
        return run("delete", table, f"--dir={self.chk}", f"--as-stage={stage}",
                   *[f"--key={k}={v}" for k, v in key.items()])

    def query(self, table, *extra):
        p = run("query", table, f"--dir={self.chk}", "--json", *extra)
        assert p.returncode == 0, p.stderr
        return json.loads(p.stdout)

    def lint(self, stage):  # the lint subcommand arrives in a later task
        p = run("lint", f"--dir={self.chk}", f"--stage={stage}", "--json")
        assert p.returncode in (0, 1), p.stderr
        return p.returncode, json.loads(p.stdout)

    def codes(self, stage):
        return {(f["level"], f["code"]) for f in self.lint(stage)[1]["findings"]}

    def write_env(self, **overrides):
        """Stage 2 normally writes chk/env.toml; tests copy the fixture's and patch top-level-section keys.
        Override as `section__key=value` (value is rendered as TOML) or `section__key=None` to delete."""
        text = (FIXTURES / "mini_hub" / "env.toml").read_text(encoding="utf-8")
        for k, v in overrides.items():
            sec, key = k.split("__", 1)
            cur, out, done = None, [], False
            for ln in text.splitlines():
                m = re.match(r"\[(\w+)\]", ln)
                if m:
                    if cur == sec and not done and v is not None:  # leaving the section: append a new key
                        out.append(f"{key} = {_toml(v)}")
                        done = True
                    cur = m.group(1)
                if cur == sec and re.match(rf"{key}\s*=", ln):
                    if v is not None:
                        out.append(f"{key} = {_toml(v)}")
                    done = True
                    continue
                out.append(ln)
            if cur == sec and not done and v is not None:
                out.append(f"{key} = {_toml(v)}")
            text = "\n".join(out) + "\n"
        self.chk.mkdir(parents=True, exist_ok=True)
        (self.chk / "env.toml").write_text(text, encoding="utf-8")

    def set_probe(self, value="ok"):
        """Stand-in for `compile --baseline` (Task 6), which records the probe result in meta."""
        sys.path.insert(0, str(TOOL.parent))
        from chklib import store
        with store.locked(str(self.chk)):
            m = store.load_meta(str(self.chk))
            m["env_probe"] = value
            store.save_meta(str(self.chk), m)

    def meta(self):
        return json.loads((self.chk / ".chk_meta.json").read_text(encoding="utf-8"))

    @staticmethod
    def ok(p):
        assert p.returncode == 0, f"exit {p.returncode}\nstdout:{p.stdout}\nstderr:{p.stderr}"
        return p


ROW = dict(Spec_Ref="§1", Spec_Quote="prio 高者获得 grant", Property="prio 高者 gnt", Preconditions="",
           Switches="", Threshold="")
