"""env.toml: how to compile, run and probe the DUT environment.

`remote.dir` may be relative: it is resolved against the env dir registered at
init (meta `env`), so `dir = "."` means "the registered env dir itself"."""
import os
import tomllib

from . import store

REQUIRED_ENV = ("dut_path", "clk", "clk_period_ticks", "reset", "report", "contract_sections")
FSDBQ_DEFAULT = "~/Tools/fsdb_tool/fsdbq"


def path(work_dir):
    return os.path.join(work_dir, "env.toml")


def load(work_dir):
    """Read <work_dir>/env.toml; raises StoreError when missing or malformed TOML."""
    p = path(work_dir)
    if not os.path.exists(p):
        raise store.StoreError(f"{p} not found; stage 2 writes it")
    try:
        with open(p, "rb") as f:
            return tomllib.load(f)
    except tomllib.TOMLDecodeError as e:
        raise store.StoreError(f"{p}: {e}")


def remote_dir(cfg, env_dir):
    """Resolve remote.dir; for host=local a relative dir is taken relative to the registered env dir."""
    rem = cfg.get("remote", {})
    d = os.path.expanduser(rem.get("dir", ""))
    if rem.get("host") == "local" and not os.path.isabs(d):
        return os.path.normpath(os.path.join(env_dir, d))
    return d


def validate(cfg, need_uvm=False):
    """Return a list of problems (empty when valid). need_uvm: some checkers row has Form=uvm_comp."""
    errs = []
    env, build, remote = (cfg.get(k) for k in ("env", "build", "remote"))
    for name, sec in (("env", env), ("build", build), ("remote", remote)):
        if not isinstance(sec, dict):
            errs.append(f"[{name}] section missing")
    if isinstance(env, dict):
        for k in REQUIRED_ENV:
            if k not in env:
                errs.append(f"env.{k} missing")
        for k in ("dut_path", "clk"):
            if k in env and not (isinstance(env[k], str) and env[k]):
                errs.append(f"env.{k} must be a non-empty string")
        t = env.get("clk_period_ticks")
        if "clk_period_ticks" in env and (not isinstance(t, int) or isinstance(t, bool) or t <= 0):
            errs.append("env.clk_period_ticks must be a positive integer")
        r = env.get("reset")
        if "reset" in env and not (isinstance(r, dict) and isinstance(r.get("signal"), str) and r.get("signal")
                                   and r.get("active") in ("low", "high")):
            errs.append("env.reset must be {signal=<name>, active=\"low\"|\"high\"}")
        if "report" in env and env["report"] not in ("uvm", "display"):
            errs.append("env.report must be 'uvm' or 'display'")
        if "contract_sections" in env and not (isinstance(env["contract_sections"], list)
                                               and all(isinstance(s, str) for s in env["contract_sections"])):
            errs.append("env.contract_sections must be a list of strings (may be empty)")
        if "monitors" in env and not (isinstance(env["monitors"], list)
                                      and all(isinstance(s, str) for s in env["monitors"])):
            errs.append("env.monitors must be a list of strings")
        if need_uvm:
            for k in ("env_class", "env_pkg"):
                if not (isinstance(env.get(k), str) and env.get(k)):
                    errs.append(f"env.{k} required because a checker has Form=uvm_comp")
    if isinstance(build, dict):
        c, s, seeds = build.get("compile"), build.get("smoke"), build.get("seeds")
        if not isinstance(c, str) or "{CHK_F}" not in c:
            errs.append("build.compile must be a string containing {CHK_F}")
        if not isinstance(s, str):
            errs.append("build.smoke must be a string")
        else:
            for ph in ("{SEED}", "{PLUSARGS}", "{LOG}"):
                if ph not in s:
                    errs.append(f"build.smoke must contain {ph}")
        if "precheck" in build and not (isinstance(build["precheck"], list) and all(
                isinstance(x, str) and x for x in build["precheck"])):
            errs.append("build.precheck must be a list of non-empty strings (env-root-relative file paths)")
        if "fsdb" in build and not isinstance(build["fsdb"], bool):
            errs.append("build.fsdb must be a boolean")
        if not (isinstance(seeds, list) and seeds and all(isinstance(x, int) and not isinstance(x, bool) for x in seeds)):
            errs.append("build.seeds must be a non-empty list of integers")
    if isinstance(remote, dict):
        for k in ("host", "dir"):
            if not (isinstance(remote.get(k), str) and remote.get(k)):
                errs.append(f"remote.{k} must be a non-empty string")
        if "fsdbq" in remote and not isinstance(remote["fsdbq"], str):
            errs.append("remote.fsdbq must be a string")
    return errs
