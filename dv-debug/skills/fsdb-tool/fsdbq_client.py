#!/usr/bin/env python3
"""fsdbq and covq front end: send the command to the background
`fsdb_tool.py --serve` process, starting one when none is running, or run
fsdb_tool.py (covq.py) directly. One server runs both tools' commands, so they
share one NPI session and one Verdi license. The covq wrapper calls
`fsdbq_client.py --covq <covq.py> <covq arguments>`.

The server keeps one NPI session, so the license is checked out once and the
open FSDBs and the loaded KDB are reused; it exits, returning the license,
after FSDBQ_IDLE seconds (default 600) without a command. The client passes its own stdout/stderr to
the server (SCM_RIGHTS), so output streams exactly as from a direct run.

  FSDBQ_DAEMON=0   always run directly (one license checkout per call)
  A /dev/fd/N argument (bash <(...)) is a descriptor of this process that the
  server cannot open: such a call runs directly.
  `objs`, `rc` and class object field names (my_sb@1.x) run directly: they exit 1
  before the license, which starting the server would check out.
  FSDBQ_IDLE=S     idle seconds before the server exits
  FSDBQ_RUNDIR=D   socket/log directory (default ${TMPDIR:-/tmp}/fsdbq-<uid>)
  fsdbq daemon status | stop

Standard library only, Python 3.6+: it runs under Verdi's bundled Python.
"""
import array
import fcntl
import hashlib
import json
import os
import re
import signal
import socket
import stat as stat_mod
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.join(HERE, "fsdb_tool.py")
CORE = os.path.join(HERE, "fsdbq_core.py")
START_TIMEOUT = 120       # npisys.init can wait on a slow license server
IDLE_DEFAULT = 600        # s; the idle server still holds a Verdi license


_FD_PATH = re.compile(r"/(dev/fd|proc/(self|\d+)/fd)/\d+")


def needs_direct(argv):
    """True when an argument names one of this process's descriptors."""
    return any(_FD_PATH.search(a) for a in argv)


_OBJ_WORD = re.compile(r"\w@\d+\.")  # a class object field (my_sb@1.x); a time (@1.5ns) is none


def license_free(argv):
    """True for fsdbq arguments that exit 1 before the license: `objs` and
    class object field names (moved to objq: fsdbq_core.obj_migration), and
    `rc` (moved to fsdbrc). Through the server they would start one, and its
    license, just to say so. A path is no field name: the word after the
    command (the FSDB, or errors' LOG), a word ending in .fsdb (--fsdb=F) and
    a word holding a / are not looked at, so run@1.fsdb is no object."""
    if argv[:1] in (["objs"], ["rc"]):
        return True
    return any(
        _OBJ_WORD.search(a) for a in argv[2:] if not a.endswith(".fsdb") and "/" not in a
    )


def direct(argv, covq=None):
    script = covq or TOOL
    os.execv(sys.executable, [sys.executable, script] + argv)


def run_paths():
    """(socket, lock, log, work dir) of the server for this tool + Verdi +
    license; another VERDI_HOME or license server gets its own server."""
    d = os.environ.get("FSDBQ_RUNDIR") or os.path.join(
        os.environ.get("TMPDIR") or "/tmp", "fsdbq-%d" % os.getuid())
    if len(d) > 80:                      # sun_path holds 108 bytes
        d = "/tmp/fsdbq-%d" % os.getuid()
    if not os.path.lexists(d):
        os.makedirs(d, 0o700)
    st = os.lstat(d)                     # not stat: a symlink planted in /tmp is refused
    if not stat_mod.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise OSError("%s must be a directory owned by you with mode 700" % d)
    # the host is part of the key: a shared (NFS) TMPDIR must not mix servers
    key = "\0".join([socket.gethostname(), HERE, sys.executable, os.environ.get("VERDI_HOME", ""),
                     os.environ.get("SNPSLMD_LICENSE_FILE", ""),
                     os.environ.get("LM_LICENSE_FILE", "")])
    h = os.path.join(d, hashlib.sha1(key.encode("utf-8")).hexdigest()[:12])
    return h + ".sock", h + ".lock", h + ".log", h + ".d"


def stamp():
    """Version of the server code: fsdb_tool.py and fsdbq_core.py, so a
    change to either restarts an older server."""
    parts = []
    for path in (TOOL, CORE):
        st = os.stat(path)
        parts.append("%d:%d" % (st.st_mtime_ns, st.st_size))
    return ",".join(parts)


def connect(sock):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(sock)
    except OSError:
        s.close()
        return None
    return s


def send(conn, obj, fds=()):
    data = (json.dumps(obj) + "\n").encode("utf-8")
    anc = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
    n = conn.sendmsg([data], anc)
    if n < len(data):
        conn.sendall(data[n:])


class Reader(object):
    """JSON lines from the server; None at EOF."""

    def __init__(self, conn):
        self.conn, self.buf = conn, b""

    def line(self):
        while b"\n" not in self.buf:
            try:
                chunk = self.conn.recv(4096)
            except OSError:
                chunk = b""
            if not chunk:
                return None
            self.buf += chunk
        ln, self.buf = self.buf.split(b"\n", 1)
        return json.loads(ln.decode("utf-8"))


def start(paths, tool_stamp):
    """Start the server unless one is up; True once it accepts connections."""
    sock, lock, log, work = paths
    with open(lock, "a") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)   # one starter at a time
        c = connect(sock)
        if c is not None:
            c.close()
            return True
        if not os.path.isdir(work):
            os.makedirs(work, 0o700)
        idle = os.environ.get("FSDBQ_IDLE", str(IDLE_DEFAULT))
        with open(log, "ab") as lg:
            p = subprocess.Popen(
                [sys.executable, TOOL, "--serve", sock, "--idle", idle, "--stamp", tool_stamp],
                cwd=work, stdin=subprocess.DEVNULL, stdout=lg, stderr=lg,
                close_fds=True, start_new_session=True)
        deadline = time.time() + START_TIMEOUT
        while time.time() < deadline:
            if p.poll() is not None:
                return False             # init failed: the direct run shows why
            c = connect(sock)
            if c is not None:
                c.close()
                return True
            time.sleep(0.05)
        return False


def wait_gone(sock, timeout=10):
    """Wait until the server on sock stopped accepting connections."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        c = connect(sock)
        if c is None:
            return
        c.close()
        time.sleep(0.05)


def via_server(argv, covq=None):
    """Exit code of argv run by the server, or None to run it directly."""
    paths = run_paths()
    sock = paths[0]
    name = "covq" if covq else "fsdbq"
    req = {"op": "run", "argv": argv, "stamp": stamp(),  # once: start() must agree
           "cwd": os.environ.get("FSDBQ_CWD") or os.getcwd(),
           "env": dict((k, v) for k, v in os.environ.items() if k.startswith(("FSDBQ_", "COVQ_")))}
    if covq:
        req.update(tool="covq", covq=covq)
    for _ in range(5):
        conn = connect(sock)
        if conn is None:
            if not start(paths, req["stamp"]):
                return None
            continue
        try:
            try:
                send(conn, req, [1, 2])
            except OSError:
                continue
            rd = Reader(conn)
            rep = rd.line()
            if rep is None:              # it was exiting (idle) as we connected
                continue
            if rep.get("restart"):       # a server of an older fsdb_tool.py
                wait_gone(sock)
                continue
            # TERM/INT/HUP: hang up our side; the server cancels the command,
            # cleans up and still sends its rc
            got = []

            def hang_up(signum, frame):
                if got:
                    os._exit(128 + signum)
                got.append(signum)
                try:
                    conn.shutdown(socket.SHUT_WR)
                except OSError:
                    pass

            for sg in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
                signal.signal(sg, hang_up)
            rep = rd.line()
            if got:
                return 128 + got[0]
            if rep is None:
                sys.stderr.write("%s: error: the background server exited during this command "
                                 "(log: %s); run it again, or set FSDBQ_DAEMON=0\n" % (name, paths[2]))
                return 4
            return rep["rc"]
        finally:
            conn.close()
    return None


def dur(s):
    """Seconds as 45s / 3m05s / 10m / 1h02m."""
    s = int(s)
    if s < 60:
        return "%ds" % s
    if s < 3600:
        return "%dm%02ds" % (s // 60, s % 60) if s % 60 else "%dm" % (s // 60)
    return "%dh%02dm" % (s // 3600, s % 3600 // 60)


def daemon_cmd(args):
    sock = run_paths()[0]
    op = args[0] if args else "status"
    if op not in ("status", "stop"):
        sys.stderr.write("fsdbq daemon: error: unknown action %s\nusage: fsdbq daemon status|stop\n" % op)
        return 1
    conn = connect(sock)
    if conn is None:
        print("not running")
        return 1 if op == "status" else 0
    try:
        send(conn, {"op": op})
        rep = Reader(conn).line()
    finally:
        conn.close()
    if op == "stop":
        # stopped = process gone, so its license is back on the server
        deadline = time.time() + 30
        pid = (rep or {}).get("pid")
        while pid and time.time() < deadline:
            try:
                os.kill(pid, 0)
            except OSError:
                break
            time.sleep(0.05)
        print("stopped")
        return 0
    if rep is None:
        print("not running")
        return 1
    quiet = rep.get("quiet_s", 0)        # absent from servers before it was added
    rows = [["pid", rep["pid"]],
            ["up", dur(rep["up_s"])],
            ["idle", dur(quiet)],
            ["exits_in", dur(max(0, rep["idle_s"] - quiet)),
             "after %s idle; 'fsdbq daemon stop' frees the license now" % dur(rep["idle_s"])],
            ["kdb", rep["kdb"] or "-"],
            ["slang", rep.get("slang") or "-"]]
    rows += [["fsdb", f] for f in rep["fsdbs"]] or [["fsdb", "-"]]
    for r in rows:
        print("\t".join(str(c) for c in r))
    return 0


def main(argv):
    covq = None
    if argv[:1] == ["--covq"] and len(argv) > 1:  # from the covq wrapper: covq.py, then its arguments
        covq, argv = os.path.abspath(argv[1]), argv[2:]
    elif argv[:1] == ["daemon"]:
        return daemon_cmd(argv[1:])
    if (not argv or argv[0] in ("-h", "--help") or os.environ.get("FSDBQ_DAEMON") == "0" or needs_direct(argv)
            or (covq is None and license_free(argv))):
        direct(argv, covq)
    try:
        rc = via_server(argv, covq)
    except OSError as ex:
        sys.stderr.write("%s: background server unavailable (%s); running directly\n"
                         % ("covq" if covq else "fsdbq", ex))
        rc = None
    if rc is None:
        direct(argv, covq)
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
