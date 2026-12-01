#!/usr/bin/env python3
"""rc_verify -- load a signal.rc with its FSDB in headless Verdi (Xvfb) and
report what Verdi resolved. Development and eval scoring only: it is not
installed, no skill mentions it, and the debug loop never starts Verdi.

usage: rc_verify RC FSDB      (through the rc_verify wrapper: Verdi environment)
stdout: resolved a/b, markers a/b, notes a/b, unresolved <names | (none)>
exit: 0 all resolved, 5 names Verdi could not resolve, 4 Verdi/Xvfb could
not run, 1 usage. Python 3.6, standard library only.
"""

import collections
import os
import re
import sys

EXIT_USAGE = 1
EXIT_RC_NOCHECK = 4
EXIT_RC_UNRESOLVED = 5
RC_TIMEOUT = 120  # S3: load+save ~3.7 s, so max(2 x 3.7, 120)

# Ported from fsdbq rc --check/--verify (pre-v2).

_CMT_TXT = re.compile(r'^CMT_BOX\s+-txt\s+"([^"]*)"\s+-t\s+(\S+)')

_PRCTL = []

_STOP = []  # TERM/HUP/INT seen while rc --check ran: --serve exits after the command

def parse_rc(text):
    """rc text -> (signal paths without bus ranges, [(time, marker name)],
    [(note text, box type)]; a CMT_BOX without quoted text gives (None, None))."""
    sigs, marks, notes, scope = [], [], [], ""
    for ln in text.splitlines():
        t = ln.split()
        if not t:
            continue
        if t[0] == "CMT_BOX":
            m = _CMT_TXT.match(ln)
            notes.append((m.group(1), m.group(2)) if m else (None, None))
            continue
        if t[0] == "addSignal" and len(t) >= 2:
            name = re.sub(r"\[\d+:\d+\]$", "", t[-1])
            if "-holdScope" in t[1:-1]:
                name = scope + "/" + name
            scope = name.rsplit("/", 1)[0]
            sigs.append(name)
        elif t[0] == "userMarker" and len(t) >= 3:
            try:
                marks.append((int(float(t[1])), t[2]))
            except ValueError:
                pass
    return sigs, marks, notes

def _pick_display():
    start = os.getpid() % 80
    for k in range(80):
        n = 120 + (start + k) % 80
        if not os.path.exists("/tmp/.X%d-lock" % n) and not os.path.exists(
            "/tmp/.X11-unix/X%d" % n
        ):
            yield n

def _die_with_parent():
    """preexec_fn: PR_SET_PDEATHSIG(SIGKILL), so a child never outlives
    fsdbq even when fsdbq itself is SIGKILLed."""
    if _PRCTL:
        _PRCTL[0](1, 9)  # PR_SET_PDEATHSIG = 1, SIGKILL = 9

def _exit_on_signal(signum, frame):
    _STOP.append(signum)
    raise SystemExit(128 + signum)  # unwinds through run_verdi's finally

def _note_signal(signum, frame):
    _STOP.append(signum)  # during cleanup: remember it, do not interrupt

def run_verdi(fsdb, rc):
    """Load fsdb+rc in headless Verdi, return the re-saved rc text or None
    when Verdi could not be run (caller exits 4). Xvfb and Verdi run in their
    own process groups; SIGTERM/SIGHUP/SIGINT to fsdbq and fsdbq's own death
    both take them down (no orphaned Xvfb, no Verdi holding a licence)."""
    import shutil
    import signal
    import subprocess
    import tempfile
    import time

    if not _PRCTL:
        try:
            import ctypes

            _PRCTL.append(ctypes.CDLL("libc.so.6", use_errno=True).prctl)
        except (OSError, AttributeError):
            pass
    here = os.path.dirname(os.path.abspath(__file__))
    tcl = os.path.join(here, "rc_check.tcl")
    if not os.path.isfile(tcl):
        sys.stderr.write("rc check unavailable: %s missing (reinstall fsdbq)\n" % tcl)
        return None
    vhome = os.environ.get("VERDI_HOME") or os.environ.get("NOVAS_HOME") or ""
    verdi = os.path.join(vhome, "bin", "verdi")
    if not os.path.isfile(verdi):
        verdi = shutil.which("verdi")
    if not verdi or not shutil.which("Xvfb"):
        sys.stderr.write("rc check unavailable: verdi or Xvfb not found\n")
        return None
    sigs = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
    old = dict((sg, signal.signal(sg, _exit_on_signal)) for sg in sigs)
    work = tempfile.mkdtemp(prefix="fsdbq_rc.")
    export = os.path.join(work, "out.rc")
    procs, locks = [], []
    res = None
    try:
        disp = None
        for n in _pick_display():
            xv = subprocess.Popen(
                ["Xvfb", ":%d" % n, "-screen", "0", "1920x1200x24", "-nolisten", "tcp"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                preexec_fn=_die_with_parent,
            )
            procs.append(xv)
            for _ in range(100):
                if xv.poll() is not None or os.path.exists("/tmp/.X11-unix/X%d" % n):
                    break
                time.sleep(0.1)
            if xv.poll() is None and os.path.exists("/tmp/.X11-unix/X%d" % n):
                disp = n
                # only the display whose Xvfb we started is ours to clean up
                locks.append("/tmp/.X%d-lock" % n)
                break
        if disp is None:
            sys.stderr.write("rc check unavailable: Xvfb did not start\n")
            return None
        env = dict(os.environ)
        lic = os.environ.get("FSDBQ_VERDI_LICENSE") or os.environ.get(
            "SNPSLMD_LICENSE_FILE", ""
        )
        if lic:
            env["SNPSLMD_LICENSE_FILE"] = lic
            env["LM_LICENSE_FILE"] = lic
        env["DISPLAY"] = ":%d" % disp
        env["FSDBQ_RC_OUT"] = export
        env.pop("PYTHONPATH", None)
        vlog = open(os.path.join(work, "verdi.out"), "w")
        vp = subprocess.Popen(
            [verdi, "-ssf", fsdb, "-sswr", rc, "-play", tcl, "-nologo"],
            cwd=work,
            env=env,
            stdout=vlog,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            preexec_fn=_die_with_parent,
        )
        procs.append(vp)
        deadline = time.time() + RC_TIMEOUT
        while time.time() < deadline:
            if os.path.exists(export):
                txt = open(export).read()
                if "active file of getSignalForm" in txt:
                    res = txt
                    break
            if vp.poll() is not None and not os.path.exists(export):
                break
            time.sleep(0.2)
        if res is None:
            tail = ""
            try:
                tail = open(os.path.join(work, "verdi.out")).read()[-400:]
            except (IOError, OSError):
                pass
            sys.stderr.write(
                "rc check unavailable: Verdi produced no rc (%s)\n"
                % tail.strip().replace("\n", " | ")
            )
    finally:
        for sg in sigs:  # a second signal must not cut the cleanup short
            signal.signal(sg, _note_signal)
        # only groups whose leader is still running: a reaped pid may be reused
        live = [p for p in reversed(procs) if p.poll() is None]
        for p in live:
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except OSError:
                pass
        if live:
            time.sleep(0.3)
        for p in live:
            # not polled since: a leader that died on SIGTERM is an unreaped
            # zombie, so its pgid is still ours and catches leftover members
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                p.wait()
            except OSError:
                pass
        for lk in locks:
            for path in (
                lk,
                lk.replace("/tmp/.X", "/tmp/.X11-unix/X").replace("-lock", ""),
            ):
                try:
                    os.remove(path)
                except OSError:
                    pass
        shutil.rmtree(work, ignore_errors=True)
        for sg, h in old.items():
            signal.signal(sg, h)
    return res

def verify_rc(fsdb, rcfile, clk=None):
    """Section 4.3 check: load rcfile in Verdi, compare what it kept with what
    the file asked for. Prints three lines; exits 5 / 4 as documented."""
    with open(rcfile) as fh:
        want_s, want_m, want_n = parse_rc(fh.read())
    got = run_verdi(fsdb, rcfile)
    if got is None:
        raise SystemExit(EXIT_RC_NOCHECK)
    got_s, got_m, got_n = parse_rc(got)
    # notes: (text, box type) multiset; Verdi keeps a box of unknown type as
    # APERIOD, so the type is what shows a box it could not read
    pool = collections.Counter(n for n in got_n if n[0] is not None)
    missn = []
    for n in want_n:
        if n[0] is not None and pool[n] > 0:
            pool[n] -= 1
        else:
            missn.append(n)
    gs, gm = set(got_s), set(t for t, _ in got_m)
    ws = list(collections.OrderedDict.fromkeys(want_s))
    wm = list(collections.OrderedDict.fromkeys(want_m))
    miss = [s for s in ws if s not in gs]
    missm = [(t, n) for t, n in wm if t not in gm]
    w = sys.stdout.write
    w("resolved\t%d/%d\n" % (len(ws) - len(miss), len(ws)))
    w("markers\t%d/%d\n" % (len(wm) - len(missm), len(wm)))
    w("notes\t%d/%d\n" % (len(want_n) - len(missn), len(want_n)))
    bad = (
        [s.strip("/").replace("/", ".") for s in miss]
        + ["marker:%s@%s" % (n, clk.text_at(t) if clk is not None else t) for t, n in missm]
        + ['note:"%s"' % (n[0] or "")[:30] for n in missn]
    )
    w("unresolved\t%s\n" % (" ".join(bad) if bad else "(none)"))
    sys.stdout.flush()
    if bad:
        raise SystemExit(EXIT_RC_UNRESOLVED)


def main(argv):
    if len(argv) != 2 or not all(os.path.isfile(x) for x in argv):
        sys.stderr.write("rc_verify: error: give RC FSDB (both existing files)\nusage: rc_verify RC FSDB\n")
        return EXIT_USAGE
    rc, fsdb = (os.path.abspath(x) for x in argv)
    try:
        verify_rc(fsdb, rc)
    except SystemExit as ex:
        return ex.code if isinstance(ex.code, int) else EXIT_RC_NOCHECK
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
