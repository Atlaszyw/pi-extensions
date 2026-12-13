#!/usr/bin/env python3
"""slang_db -- the RTL connectivity fsdbq's tracing commands need (driver and
load statements, port connections), from slang instead of the Verdi KDB.

The slang command comes from the simv.daidir next to the FSDB: its vcs_rebuild
holds the exact vcs command line (files, -f lists, +define+, +incdir+), run in
the compile directory. slang dumps the elaborated design as JSON
(--ast-json); index_from_ast() keeps only what the tracing commands read, and
load() caches that index per daidir. Standard library only, Python 3.6+; no
pynpi, no license.
"""
import os
import shlex
import shutil


class SlangUnavailable(Exception):
    """slang cannot give this design: str() is the reason, for a note or an
    exit-3 message."""


def _here(name):
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), name)


COMPAT = _here("vcs-compat.f")


def find_slang():
    """FSDBQ_SLANG, else slang on PATH, else ~/.local/bin/slang; None when
    none of them exists."""
    env = os.environ.get("FSDBQ_SLANG")
    if env:
        return env
    for d in os.environ.get("PATH", "").split(os.pathsep):
        p = os.path.join(d, "slang")
        if d and os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    p = os.path.expanduser("~/.local/bin/slang")
    if os.path.isfile(p) and os.access(p, os.X_OK):
        return p
    return None


def _vcs_args(daidir):
    """The vcs arguments from daidir/vcs_rebuild (without 'vcs' and 2>&1)."""
    path = os.path.join(daidir, "vcs_rebuild")
    try:
        with open(path) as fh:
            lines = fh.read().splitlines()
    except (IOError, OSError):
        raise SlangUnavailable("no vcs_rebuild in %s" % daidir)
    for ln in lines:
        if ln.startswith("vcs "):
            words = shlex.split(ln)
            return [w for w in words[1:] if w not in ("2>&1",)]
    raise SlangUnavailable("no vcs command in %s" % path)


def compile_dir(daidir):
    """Where vcs ran: the first 'cd' of daidir/.elabcomCmd, else the daidir's
    parent directory."""
    try:
        with open(os.path.join(daidir, ".elabcomCmd")) as fh:
            for ln in fh:
                if ln.startswith("cd "):
                    return ln[3:].strip()
    except (IOError, OSError):
        pass
    return os.path.dirname(os.path.abspath(daidir))


def build_command(daidir, tops, json_out, slang, compat, uvm=None):
    """(argv, cwd) of the slang run that dumps the design compiled into
    daidir, scoped to the FSDB's top scopes."""
    vcs = _vcs_args(daidir)
    argv = [slang, "-f", compat]
    if uvm and "-ntb_opts" in vcs:
        argv += ["+incdir+" + uvm, os.path.join(uvm, "uvm_pkg.sv")]
    argv += vcs
    argv += [
        "--single-unit", "--compat", "vcs", "-Wno-unknown-sys-name",
        "--ignore-unknown-modules", "--disable-instance-caching",
        "--error-limit", "0",
        "--ast-json", json_out, "--ast-json-source-info", "--ast-json-detailed-types",
    ]
    for t in tops:
        argv += ["--ast-json-scope", t]
    return argv, compile_dir(daidir)
