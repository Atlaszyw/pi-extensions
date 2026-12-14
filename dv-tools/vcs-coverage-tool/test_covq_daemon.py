#!/usr/bin/env python3
"""covq through fsdbq's background server, without Verdi: a fake VERDI_HOME
whose pynpi logs init/open/close, and copies of the real covq and fsdbq
wrappers, client and server. Python 3.6+.

    python3 dv-tools/vcs-coverage-tool/test_covq_daemon.py

The same checks against the real Verdi and the covfix fixture are in
test_covq.sh (daemon and direct agree).
"""
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKILLS = os.path.dirname(HERE)

FAKE = {
    "__init__.py": "",
    "lang.py": "",
    "npisys.py": '''import os
def log(msg):
    with open(os.environ["FAKE_NPI_LOG"], "a") as f:
        f.write("%d %s\\n" % (os.getpid(), msg))
def init(argv):
    log("init")
    return 1
def end():
    log("end")
''',
    "waveform.py": '''class VctFormat_e(object):
    BinStrVal = 0
def open(path):
    return None
def close(f):
    pass
''',
    "cov.py": '''import builtins, os, time
from pynpi import npisys
class Test(object):
    def __init__(self, name):
        self.n = name
    def name(self):
        return self.n
class DB(object):
    def __init__(self, path):
        self.path = path
    def test_handles(self):
        with builtins.open(os.path.join(self.path, "tests.txt")) as f:  # open() below is pynpi's
            names = f.read().split()
        if "SLOW" in names:
            npisys.log("slow")
            time.sleep(30)
        return [Test(self.path + "/" + n) for n in names]
    def close(self):
        npisys.log("close")
def open(path):
    npisys.log("open")
    return DB(path) if os.path.isdir(path) else None
''',
}


class CovqDaemonTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="covqd.")
        # the dv-tools layout: fsdb-tool/ and vcs-coverage-tool/ side by side (fsdb_tool imports slang_db)
        for d, files in (("fsdb-tool", ("fsdbq", "fsdbq_client.py", "fsdb_tool.py", "fsdbq_core.py", "verdi_env.sh",
                                       "slang_db.py", "vcs-compat.f")),
                         ("vcs-coverage-tool", ("covq", "covq.py", "covq_el.py"))):
            os.makedirs(os.path.join(self.tmp, "skills", d))
            for f in files:
                shutil.copy2(os.path.join(SKILLS, d, f), os.path.join(self.tmp, "skills", d, f))
        self.covq = os.path.join(self.tmp, "skills", "vcs-coverage-tool", "covq")
        self.fsdbq = os.path.join(self.tmp, "skills", "fsdb-tool", "fsdbq")
        verdi = os.path.join(self.tmp, "verdi")
        pybin = os.path.join(verdi, "platform", "linux64", "Python", "bin")
        os.makedirs(pybin)
        os.symlink(sys.executable, os.path.join(pybin, "python3.99"))
        pkg = os.path.join(verdi, "share", "NPI", "python", "pynpi")
        os.makedirs(pkg)
        for name, text in FAKE.items():
            with open(os.path.join(pkg, name), "w") as f:
                f.write(text)
        self.work = os.path.join(self.tmp, "work")
        for vdb, tests in (("a.vdb", "t_a t_b"), ("slow.vdb", "SLOW")):
            os.makedirs(os.path.join(self.work, vdb))
            with open(os.path.join(self.work, vdb, "tests.txt"), "w") as f:
                f.write(tests)
        rundir = os.path.join(self.tmp, "run")
        os.mkdir(rundir, 0o700)
        self.log = os.path.join(self.tmp, "npi.log")
        open(self.log, "w").close()
        self.env = dict(os.environ, VERDI_HOME=verdi, FSDBQ_RUNDIR=rundir, FSDBQ_IDLE="60",
                        FAKE_NPI_LOG=self.log)
        for k in ("FSDBQ_DAEMON", "FSDBQ_LICENSE", "FSDBQ_PYTHON", "FSDBQ_PYNPI", "NOVAS_HOME"):
            self.env.pop(k, None)

    def tearDown(self):
        subprocess.call([self.fsdbq, "daemon", "stop"], env=self.env, stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_covq(self, *args, **kw):
        env = dict(self.env, **kw.pop("env", {}))
        p = subprocess.run([self.covq] + list(args), cwd=kw.pop("cwd", self.work), env=env,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=60)
        return p.returncode, p.stdout, p.stderr

    def events(self):
        with open(self.log) as f:
            return [ln.split(None, 1) for ln in f.read().splitlines()]

    def server_pid(self):
        out = subprocess.run([self.fsdbq, "daemon", "status"], env=self.env, stdout=subprocess.PIPE,
                             universal_newlines=True, timeout=30).stdout
        rows = dict(ln.split("\t")[:2] for ln in out.splitlines() if "\t" in ln)
        return rows.get("pid")

    def test_one_license_for_many_calls(self):
        for _ in range(3):
            self.assertEqual(self.run_covq("tests", "a.vdb"), (0, "test\nt_a\nt_b\n", ""))
        ev = self.events()
        inits = [pid for pid, what in ev if what == "init"]
        self.assertEqual(len(inits), 1, ev)  # checked out once, by the server
        self.assertEqual(inits[0], self.server_pid())
        self.assertEqual([w for _, w in ev].count("open"), 3)
        self.assertEqual([w for _, w in ev].count("close"), 3)  # the vdb is not kept open
        self.assertNotIn("end", [w for _, w in ev])  # the server keeps the session

    def test_daemon_and_direct_agree(self):
        cases = [("tests", "a.vdb"), ("tests", "nosuch.vdb"), ("items", "a.vdb", "--metric", "bogus"),
                 ("summary", "a.vdb", "--tests", ","), ("grade", "a.vdb", "--el", "nosuch.el"),
                 ("items", "a.vdb", "--nosuch"), ("tests", "a.vdb", "-h")]
        for c in cases:
            served = self.run_covq(*c)
            direct = self.run_covq(*c, env={"FSDBQ_DAEMON": "0"})
            self.assertEqual(served, direct, c)
        self.assertEqual(self.run_covq("tests", "nosuch.vdb")[:2], (2, ""))
        inits = [pid for pid, w in self.events() if w == "init"]
        self.assertGreater(len(inits), 1)  # the direct runs checked out their own
        self.assertEqual(len(set(inits) - {self.server_pid()}), len(inits) - 1)

    def test_relative_vdb_from_another_cwd(self):
        sub = os.path.join(self.work, "sub")
        os.mkdir(sub)
        self.assertEqual(self.run_covq("tests", "../a.vdb", cwd=sub), (0, "test\nt_a\nt_b\n", ""))

    def test_cancel_closes_the_vdb_and_keeps_the_server(self):
        self.run_covq("tests", "a.vdb")
        pid = self.server_pid()
        p = subprocess.Popen([self.covq, "tests", "slow.vdb"], cwd=self.work, env=self.env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        end = time.time() + 20
        while "slow" not in [w for _, w in self.events()]:
            self.assertLess(time.time(), end, "the slow command never started")
            time.sleep(0.05)
        p.send_signal(signal.SIGTERM)
        out, err = p.communicate(timeout=20)
        self.assertEqual(p.returncode, 128 + signal.SIGTERM, err)
        ev = [w for _, w in self.events()]
        self.assertEqual(ev[ev.index("slow"):], ["slow", "close"])  # cancelled, vdb closed
        self.assertEqual(self.server_pid(), pid)
        self.assertEqual(self.run_covq("tests", "a.vdb")[0], 0)

    def test_covq_update_is_reloaded_without_restart(self):
        self.run_covq("tests", "a.vdb")
        pid = self.server_pid()
        path = os.path.join(self.tmp, "skills", "vcs-coverage-tool", "covq.py")
        with open(path) as f:
            text = f.read()
        with open(path, "w") as f:
            f.write(text.replace('emit(["test"]', 'emit(["test_name"]'))
        self.assertEqual(self.run_covq("tests", "a.vdb"), (0, "test_name\nt_a\nt_b\n", ""))
        self.assertEqual(self.server_pid(), pid)

    def test_covq_module_update_is_reloaded_without_restart(self):
        """covq_el.py is part of covq: an update to both files, then to covq_el.py
        alone, is served by the running server."""
        self.run_covq("tests", "a.vdb")
        pid = self.server_pid()
        d = os.path.join(self.tmp, "skills", "vcs-coverage-tool")
        el = os.path.join(d, "covq_el.py")
        with open(el) as f:
            el_text = f.read()
        with open(el, "w") as f:
            f.write(el_text + '\nTEST_HEAD = "test_name"\n')
        with open(os.path.join(d, "covq.py")) as f:
            text = f.read()
        with open(os.path.join(d, "covq.py"), "w") as f:
            f.write(text.replace("from covq_el import (", "from covq_el import (\n    TEST_HEAD,", 1)
                    .replace('emit(["test"]', "emit([TEST_HEAD]"))
        self.assertEqual(self.run_covq("tests", "a.vdb"), (0, "test_name\nt_a\nt_b\n", ""))
        with open(el, "w") as f:
            f.write(el_text + '\nTEST_HEAD = "test_id"\n')
        self.assertEqual(self.run_covq("tests", "a.vdb"), (0, "test_id\nt_a\nt_b\n", ""))
        self.assertEqual(self.server_pid(), pid)


class NeedsDirectTest(unittest.TestCase):
    def test_descriptor_arguments(self):
        sys.path.insert(0, os.path.join(SKILLS, "fsdb-tool"))
        import fsdbq_client as c
        for argv in (["hits", "v", "--ids", "/dev/fd/63"], ["hits", "v", "--ids=/dev/fd/5"],
                     ["items", "v", "--tests", "@/dev/fd/63"], ["x", "/proc/self/fd/3"], ["x", "/proc/123/fd/9"]):
            self.assertTrue(c.needs_direct(argv), argv)
        for argv in (["hits", "v", "--ids", "ids.tsv"], ["tests", "/dev/fdx"], ["value", "F", "a.fd.b", "@10ns"]):
            self.assertFalse(c.needs_direct(argv), argv)

    def test_process_substitution_runs_directly(self):
        """Through the real wrapper: the call with <(...) checks out its own license."""
        t = CovqDaemonTest("test_one_license_for_many_calls")
        t.setUp()
        try:
            r, w = os.pipe()
            os.write(w, b"t_a\n")
            os.close(w)
            subprocess.run([t.covq, "grade", "a.vdb", "--tests", "@/dev/fd/%d" % r], cwd=t.work, env=t.env,
                           pass_fds=(r,), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
            os.close(r)  # (grade itself fails on the fake vdb; what matters is who opened it)
            self.assertIn("open", [w_ for _, w_ in t.events()])
            pids = [pid for pid, w_ in t.events() if w_ == "init"]
            self.assertEqual(len(pids), 1)
            self.assertIsNone(t.server_pid())  # no server was started for it
        finally:
            t.tearDown()


if __name__ == "__main__":
    unittest.main()
