"""Run commands in the env directory, locally (host=local) or over ssh, and move files there and back."""
import os
import re
import shlex
import shutil
import subprocess

from . import envcfg

NOISE = re.compile(r"WARNING|store now|need to be upgraded")
TIMEOUT_RC = 124


def _rem(cfg):
    return cfg.get("remote", {})


def is_local(cfg):
    return _rem(cfg).get("host") == "local"


def workdir(cfg, env_dir):
    """Directory the commands run in. Local: resolved against the registered env dir; ssh: as written
    (a leading ~ is expanded by the remote shell)."""
    if is_local(cfg):
        return envcfg.remote_dir(cfg, env_dir)
    return _rem(cfg).get("dir", "")


def _quote(d):
    if d == "~" or d.startswith("~/"):
        return "~/" + shlex.quote(d[2:]) if d != "~" else "~"
    return shlex.quote(d)


def run_script(cfg, script, timeout, env_dir=None):
    """-> (returncode, combined output). A timeout gives (124, output so far + a note)."""
    host = _rem(cfg).get("host")
    d = workdir(cfg, env_dir or "")
    if is_local(cfg):
        argv, stdin, cwd = ["bash", "-c", script], None, d
    else:
        argv = ["ssh", host, "bash -s"]
        stdin = f"source ~/.bashrc >/dev/null 2>&1; cd {_quote(d)} || exit 1\n{script}\n"
        cwd = None
    try:
        p = subprocess.run(argv, input=stdin, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        rc, out = p.returncode, p.stdout + p.stderr
    except subprocess.TimeoutExpired as e:
        rc = TIMEOUT_RC
        out = "".join(x.decode(errors="replace") if isinstance(x, bytes) else (x or "")
                      for x in (e.stdout, e.stderr)) + f"\n[chkgen] timeout after {timeout}s\n"
    if not is_local(cfg):
        out = "\n".join(l for l in out.splitlines() if not NOISE.search(l)) + "\n"
    return rc, out


def sync_up(cfg, env_dir):
    """rsync the env dir to the run dir (never --delete). Returns (rc, output)."""
    d = workdir(cfg, env_dir)
    if is_local(cfg):
        if os.path.realpath(d) == os.path.realpath(env_dir):
            return 0, ""
        os.makedirs(d, exist_ok=True)
        target = d.rstrip("/") + "/"
    else:
        target = f"{_rem(cfg)['host']}:{d.rstrip('/')}/"
    p = subprocess.run(["rsync", "-a", "--exclude", "build/", env_dir.rstrip("/") + "/", target],
                       capture_output=True, text=True)
    out = "\n".join(l for l in (p.stdout + p.stderr).splitlines() if not NOISE.search(l))
    return p.returncode, out


def fetch(cfg, remote_rel, local_path, env_dir=None):
    """Copy <run dir>/<remote_rel> to local_path. Returns False when the file does not exist there."""
    d = workdir(cfg, env_dir or "")
    os.makedirs(os.path.dirname(os.path.abspath(local_path)), exist_ok=True)
    if is_local(cfg):
        src = os.path.join(d, remote_rel)
        if not os.path.isfile(src):
            return False
        if os.path.realpath(src) != os.path.realpath(local_path):
            shutil.copyfile(src, local_path)
        return True
    p = subprocess.run(["rsync", "-a", f"{_rem(cfg)['host']}:{d.rstrip('/')}/{remote_rel}", local_path],
                       capture_output=True, text=True)
    return p.returncode == 0 and os.path.isfile(local_path)
