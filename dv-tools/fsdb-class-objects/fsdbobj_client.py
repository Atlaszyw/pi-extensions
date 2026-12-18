"""Build and talk to fsdbobj, the class-object reader (FsdbReader, no license).

ensure_fsdbobj() finds or builds the executable; Helper runs one `fsdbobj serve` process
and speaks its line protocol: a request is one TAB-separated line, the reply is rows
ending in a line ".", an error reply is "!<TAB>message" and ".". Times are FSDB ticks.
"""
import collections
import fcntl
import hashlib
import os
import signal
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fsdb-tool"))
from fsdbq_core import EdgeShort  # noqa: E402,F401  (raised by Helper.edge)

Info = collections.namedtuple("Info", "unit begin end tops")
SigInfo = collections.namedtuple("SigInfo", "idcode kind width")  # 0: not a vector
ObjRow = collections.namedtuple("ObjRow", "name cls nfields born")  # born: int or None
FieldRow = collections.namedtuple("FieldRow", "obj cls field idcode kind width")  # 0: not a vector
UvmRow = collections.namedtuple("UvmRow", "obj cls path")


class ObjUnavailable(Exception):
    """fsdbobj cannot be built or run. str() (also .text) is the full diagnosis
    (compiler or helper output plus the remedy), .short a one-line reason."""

    def __init__(self, text, short):
        Exception.__init__(self, text)
        self.text = text
        self.short = short


class FsdbOpenError(Exception):
    """The helper cannot open the FSDB; str() is its message."""


_BUILD_FAILED = (
    "fsdbobj build failed: it needs g++ and Verdi's FsdbReader (VERDI_HOME); "
    "set OBJQ_BUILDDIR=<writable dir> to build it elsewhere\n"
)


_SOURCES = ("fsdbobj.cpp", "build_fsdbobj.sh")


def build_dirs(here):
    """Where fsdbobj is built: $OBJQ_BUILDDIR alone when it is set (a relative
    path against the cwd), else <here>/build/<key>, then, for a directory the
    user cannot write, ${XDG_CACHE_HOME:-~/.cache}/objq/<key>. The key hashes
    VERDI_HOME and the content of fsdbobj.cpp and build_fsdbobj.sh in here: a
    binary built from other sources is never in its directory, whatever the
    files' mtimes (a copy that keeps them, rsync -a or cp -p, can make old
    sources look newer than a binary)."""
    d = os.environ.get("OBJQ_BUILDDIR")
    if d:
        return [os.path.join(os.getcwd(), d)]
    key = hashlib.sha1(os.environ.get("VERDI_HOME", "").encode("utf-8"))
    for n in _SOURCES:
        key.update(b"\0")
        try:
            with open(os.path.join(here, n), "rb") as f:
                key.update(f.read())
        except OSError:  # a missing source: the build says so
            pass
    h = key.hexdigest()[:12]
    cache = os.environ.get("XDG_CACHE_HOME") or os.path.join(
        os.path.expanduser("~"), ".cache"
    )
    return [os.path.join(here, "build", h), os.path.join(cache, "objq", h)]


def ensure_fsdbobj():
    """Path of the fsdbobj executable: $OBJQ_HELPER as it is, else built first when
    missing or older than fsdbobj.cpp / build_fsdbobj.sh (beside this file), in the
    first of build_dirs that can be written. Builds hold a flock on <dir>/.lock
    (build_fsdbobj.sh writes a fixed OUT.tmp). A failed build raises ObjUnavailable."""
    if os.environ.get("OBJQ_HELPER"):
        return os.environ["OBJQ_HELPER"]
    here = os.path.dirname(os.path.abspath(__file__))
    srcs = [os.path.join(here, n) for n in _SOURCES]
    dirs = build_dirs(here)

    def fresh(exe):
        try:
            built = os.path.getmtime(exe)
            return all(os.path.getmtime(p) <= built for p in srcs)
        except OSError:
            return False

    for d in dirs:
        if fresh(os.path.join(d, "fsdbobj")):
            return os.path.join(d, "fsdbobj")
    log = ""
    for d in dirs:
        exe = os.path.join(d, "fsdbobj")
        try:
            os.makedirs(d, exist_ok=True)
            if not os.access(d, os.W_OK):
                raise OSError("%s: directory not writable" % d)
            lock = open(os.path.join(d, ".lock"), "a")
        except OSError as ex:  # next dir; a compiler error does not get here
            log += "%s\n" % ex
            continue
        try:
            with lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                if fresh(exe):
                    return exe
                # own process group: a cancelled request (client gone,
                # SIGTERM) kills bash and its g++/ld together, so no orphan
                # keeps writing OUT.tmp once the lock is free
                p = subprocess.Popen(
                    ["bash", srcs[1], exe],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
                try:
                    log += p.communicate()[0].decode("utf-8", "replace")
                except BaseException:
                    try:
                        os.killpg(p.pid, signal.SIGKILL)
                    except OSError:
                        pass
                    p.wait()
                    try:
                        os.unlink(exe + ".tmp")
                    except OSError:
                        pass
                    raise
                if p.returncode == 0 and os.path.isfile(exe):
                    return exe
        except OSError as ex:
            log += "%s\n" % ex
        break
    raise ObjUnavailable(log + _BUILD_FAILED, "fsdbobj build failed")


class Helper(object):
    """One `fsdbobj serve fsdb [--sig NAME]...` process. Every method sends one
    request; ObjUnavailable for an error reply, a helper that died or a reply that
    does not parse, FsdbOpenError when the FSDB cannot be opened."""

    def __init__(self, fsdb, sigs=()):
        self._started = False  # a reply has come: the FSDB opened
        self._sigs = None
        self.dumpoff = []
        self._err = tempfile.TemporaryFile()
        args = [ensure_fsdbobj(), "serve", fsdb]
        for s in sigs:
            args += ["--sig", s]
        try:
            self.proc = subprocess.Popen(
                args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self._err
            )
        except OSError as ex:
            self._err.close()
            raise ObjUnavailable("%s\nfsdbobj failed to start\n" % ex, "fsdbobj failed to start")

    def _stderr(self):
        try:
            self._err.seek(0)
            return self._err.read().decode("utf-8", "replace")
        except (OSError, ValueError):
            return ""

    def _dead(self, what):
        """The helper went away without a reply."""
        try:
            rc = self.proc.wait(5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            rc = self.proc.wait()
        err = self._stderr()
        if rc == 1 and not self._started:
            raise FsdbOpenError(err.strip() or "fsdbobj: cannot open the FSDB")
        short = "fsdbobj %s failed" % what
        raise ObjUnavailable("%s%s (rc %d)\n" % (err, short, rc), short)

    def _each(self, fields, fn):
        """Send one request and call fn on each row of its reply (a list of
        fields) as soon as it is read, so that a long reply is never held as
        text. An error reply, or a row fn cannot parse (ValueError,
        LookupError), raises ObjUnavailable once the reply's "." is read."""
        what = fields[0]
        line = "\t".join(str(f) for f in fields) + "\n"
        try:
            self.proc.stdin.write(line.encode("utf-8"))
            self.proc.stdin.flush()
        except (OSError, ValueError):  # the helper has already exited
            self._dead(what)
        err = bad = None
        first = True
        while True:
            raw = self.proc.stdout.readline()
            if not raw:
                self._dead(what)
            text = raw.decode("utf-8", "replace").rstrip("\n")
            if text == ".":
                break
            r = text.split("\t")
            if first and r[0] == "!":
                err = "\t".join(r[1:])
            elif err is None and bad is None:
                try:
                    fn(r)
                except (ValueError, LookupError):
                    bad = r
            first = False
        self._started = True
        short = "fsdbobj %s failed" % what
        if err is not None:
            raise ObjUnavailable("%s%s: %s\n" % (self._stderr(), short, err), short)
        if bad is not None:
            raise ObjUnavailable("%s%s: bad reply: %r\n" % (self._stderr(), short, [bad]), short)

    def _ask(self, *fields, fn=None):
        """The rows of the reply to one request: lists of fields, or what fn
        makes of each (parsed as it is read, see _each)."""
        rows = []
        self._each(fields, (lambda r: rows.append(fn(r))) if fn else rows.append)
        return rows

    def _parse(self, what, rows, fn):
        try:
            return [fn(r) for r in rows]
        except (ValueError, LookupError):  # LookupError: IndexError, a missing key
            short = "fsdbobj %s failed" % what
            raise ObjUnavailable(
                "%s%s: bad reply: %r\n" % (self._stderr(), short, rows[:3]), short
            )

    def info(self):
        rows = self._ask("info")

        def build(_):
            kv = dict((r[0], r[1]) for r in rows if r[0] not in ("top", "dumpoff"))
            self.dumpoff = [(int(r[1]), int(r[2])) for r in rows if r[0] == "dumpoff"]
            return Info(
                kv["unit"], int(kv["begin"]), int(kv["end"]),
                [r[1] for r in rows if r[0] == "top"],
            )

        return self._parse("info", [None], build)[0]

    def sig(self, name):
        """SigInfo of the RTL variable name given to the constructor, or None."""
        if self._sigs is None:
            rows = self._ask("sig")
            self._sigs = {}
            for r in self._parse("sig", rows, lambda r: r):
                if len(r) >= 4:
                    self._sigs[r[0]] = self._parse(
                        "sig", [r], lambda r: SigInfo(int(r[1]), r[2], 0 if r[3] == "-" else int(r[3]))
                    )[0]
        return self._sigs.get(name)

    def objects(self, cls=None, born=False):
        return self._ask(
            "objects", cls if cls else "-", 1 if born else 0,
            fn=lambda r: ObjRow(r[0], r[1], int(r[2]), None if r[3] == "-" else int(r[3])),
        )

    def index(self, names):
        return self._ask(
            "index", *names,
            fn=lambda r: FieldRow(r[0], r[1], r[2], int(r[3]), r[4], 0 if r[5] == "-" else int(r[5]))
        )

    def enums(self, ids):
        """{idcode: {bit string: literal}} of the enum fields among ids."""
        out = {}

        def add(r):
            out.setdefault(int(r[0]), {})[r[1]] = r[2]

        if ids:
            self._each(("enums",) + tuple(ids), add)
        return out

    def uvm(self):
        return [u for u in self._ask("uvm", fn=lambda r: UvmRow(r[0], r[1], r[2])) if u.path]

    def vc(self, ids, t0, t1):
        """{idcode: [(t, value)]}: the value in effect at t0 (written at a time
        that can be before t0), then each change in (t0, t1]. Values stay escaped
        (\\\\, \\t, \\n)."""
        out = dict((i, []) for i in ids)

        def add(r):
            row = (int(r[1]), r[2] if len(r) > 2 else "")
            out.setdefault(int(r[0]), []).append(row)

        self._each(("vc", t0, t1) + tuple(ids), add)
        return out

    def edge(self, idcode, x, n):
        """Time of the n-th rising edge after (n > 0) or before (n < 0) tick x;
        EdgeShort(have, x, n) when there are fewer."""
        rows = self._ask("edge", idcode, x, n)
        if rows and rows[0][0] == "short":
            raise EdgeShort(self._parse("edge", rows[:1], lambda r: int(r[1]))[0], x, n)
        return self._parse("edge", rows[:1] or [[""]], lambda r: int(r[0]))[0]

    def rising(self, idcode, b, e):
        """The rising edges in [b, e] (ticks)."""
        return self._ask("rising", idcode, b, e, fn=lambda r: int(r[0]))

    def _release(self):
        for f in (self.proc.stdin, self.proc.stdout, self._err):
            try:
                f.close()
            except (OSError, ValueError):
                pass

    def close(self):
        """End the helper: close its stdin, wait, kill it after 2 s."""
        try:
            self.proc.stdin.close()
        except (OSError, ValueError):
            pass
        try:
            self.proc.wait(2)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        self._release()

    def kill(self):
        """End the helper at once."""
        self.proc.kill()
        self.proc.wait()
        self._release()

    def abort(self):
        """End the helper from a signal handler, just before this process
        exits: SIGKILL, then reap it if it is gone within 1 s. Unlike kill() it
        takes no lock (the interrupted code may hold Popen's wait lock) and
        closes no pipe (an interrupted read holds it)."""
        if self.proc.returncode is not None:
            return
        try:
            os.kill(self.proc.pid, signal.SIGKILL)
        except OSError:
            return
        end = time.time() + 1
        while time.time() < end:
            try:
                if os.waitpid(self.proc.pid, os.WNOHANG)[0]:
                    return
            except OSError:  # reaped already, by the interrupted Popen.wait
                return
            time.sleep(0.01)
