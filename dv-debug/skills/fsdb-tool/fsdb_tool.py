#!/usr/bin/env python3
"""fsdb_tool -- headless FSDB waveform queries over Verdi pynpi.

Runs under Verdi's bundled Python (3.6 in older releases, 3.11 in 2025.x);
always invoke through the `fsdbq` wrapper, which sets VERDI_HOME/PYTHONPATH
and a scratch cwd. `--serve SOCK` keeps one NPI session (license, open FSDBs,
loaded KDB) for many commands sent by fsdbq_client.py.

Output is TSV with a header row; lines starting with '#' are comments.
Every time carries its unit, exact, in the FSDB's own unit (the largest
holding a whole number of ticks: 1ps or 10ps -> ps, 1ns -> ns): 2094999ps.
Time arguments need a unit (only 0 may be bare): @2094999ps; @T (= --at T)
stands anywhere; terms add up (@2095000ps-1ps) and +Ncyc/-Ncyc move to the
Nth rising edge of --clk; with @T, a -b/-e starting with +/- is relative to
it. A time outside the dump exits 1; a window past it is clipped. Every value carries width
and radix: one bit 0/1/x/z, wider 16'h97d1 (--bin 4'b1101); a nibble
holding any x (or z) prints as x (or z). An empty cell is '-'; no rows
prints '(none)' or '(none in <b>..<e>)'. Exit codes: 0 ok (also when nothing matched), 1 the command is
written wrong (stderr says how to fix it; a try: line is the corrected
command), 2 a name is not in the FSDB, 3 KDB unavailable or the fsdbobj
helper (class object fields) failed to build or run -- the latter only for
objs and object-shaped names (my_sb@1.x); any other name is then looked up
as RTL only, after a note --, 4 license, FSDB file or tool failure. Hints
that change how to read a result print on stdout as '# note:' lines before
the header.

SystemVerilog class object fields dumped into the FSDB (my_sb@1.match_cnt,
$unit::my_sb@1.match_cnt, uvm_test_top.env.sb.match_cnt) resolve like
signals; pynpi cannot read them, so they come from fsdbobj (fsdbobj.cpp,
compiled on first use by build_fsdbobj.sh). `objs` lists the objects, or
one object's fields at @t; `value` also follows handle fields
(my_sb@1.last.addr). Commands that trace RTL drivers reject object fields.
"""

import argparse
import bisect
import collections
import difflib
import errno
import fcntl
import hashlib
import io
import os
import re
import signal
import subprocess
import sys
import traceback

import fsdbq_core as core
from fsdbq_core import (  # noqa: F401
    _UNIT_FS,
    EXIT_ENV,
    EXIT_NO_DEP,
    EXIT_NOT_FOUND,
    EXIT_USAGE,
    Clock,
    EVal,
    QError,
    When,
    emit,
    fmt_comp,
    fmt_fs,
    fmt_val,
    has_x,
    none_in,
    rel_loc,
    split_braces,
    to_int,
)

# pynpi's C layer prints banners and log paths straight to fd 1/2. Keep the
# real descriptors for Python and point the C-level ones at /dev/null so the
# TSV on stdout stays machine-clean.
_out_fd = os.dup(1)
_err_fd = os.dup(2)
_null = os.open(os.devnull, os.O_WRONLY)
os.dup2(_null, 1)
os.dup2(_null, 2)
sys.stdout = os.fdopen(_out_fd, "w")
sys.stderr = os.fdopen(_err_fd, "w")

# lang must be imported before npisys.init(): imported later, get_hdl_info()
# returns statements with an empty line number.
from pynpi import lang, npisys, waveform  # noqa: E402

# cov, like lang, must be imported before npisys.init(): the --serve server also
# runs covq commands in its NPI session, so fsdbq and covq share one license.
try:
    from pynpi import cov  # noqa: E402
except ImportError:  # a Verdi without the coverage API: covq requests exit 3
    cov = None

BIN = waveform.VctFormat_e.BinStrVal
EXIT_NO_KDB = EXIT_NO_DEP


# ---------------------------------------------------------------- time/value


def member_names(hdl):
    """Field-name tree of a struct/array signal: [(label, subtree or None)]
    in member_list() order; label 'a' for a struct field, '[0]' for an
    array element."""
    base = hdl.full_name()
    out = []
    for m in hdl.member_list() or []:
        fn = m.full_name()
        label = fn[len(base):] if fn.startswith(base) else fn
        if label.startswith("."):
            label = label[1:]
        out.append((label, member_names(m) if m.has_member() else None))
    return out


# ---------------------------------------------------------------- signals


class Sig(object):
    """A dumped signal, optionally narrowed to a [msb:lsb] / [bit] slice."""

    def __init__(self, hdl, name, sl=None):
        self.hdl = hdl
        self.name = name  # name as the user should see it
        self.slice = sl  # (msb, lsb) or None
        self.fmt = BIN
        self._kind = None  # read(): plain / enum / comp, set on first read
        if hdl.is_string():
            self.fmt = waveform.VctFormat_e.StringVal
        elif hdl.is_real():
            self.fmt = waveform.VctFormat_e.RealVal

    def read(self, vct):
        """The value at vct's position, sliced. For an unsliced enum signal
        an EVal that also carries the literal name read there; for a struct
        or array one that carries the enum names and the field names."""
        raw = self.cut(str(vct.value(self.fmt)))
        if self._kind is None:
            self._kind = "plain"
            if self.slice is None and self.fmt == BIN:
                if self.hdl.has_member():
                    self._kind = "comp"
                    self._names = member_names(self.hdl)
                    self._has_enum = bool(self.hdl.has_enum())
                elif self.hdl.has_enum():
                    self._kind = "enum"
        if self._kind == "enum":
            return EVal(raw, vct.value(waveform.VctFormat_e.EnumStrVal) or None)
        if self._kind == "comp":
            ev = vct.value(waveform.VctFormat_e.EnumStrVal) if self._has_enum else None
            return EVal(raw, ev or None, self._names)
        return raw

    def cut(self, raw):
        if self.slice is None or self.fmt != BIN or raw is None:
            return raw
        left, right = self.hdl.left_range(), self.hdl.right_range()
        msb, lsb = self.slice
        step = -1 if msb >= lsb else 1
        out = []
        for p in range(msb, lsb + step, step):
            idx = (left - p) if left >= right else (p - left)
            if 0 <= idx < len(raw):
                out.append(raw[idx])
        return "".join(out)


def all_sig_names(f):
    names = []

    def walk(scope):
        for s in scope.sig_list() or []:
            names.append(s.full_name())
        for c in scope.child_scope_list() or []:
            walk(c)

    for top in f.top_scope_list() or []:
        walk(top)
    return names


def die_not_found(f, name, what="signal"):
    pool = (
        all_sig_names(f) + obj_field_names(f, name)
        if what == "signal"
        else [s.full_name() for s in iter_scopes(f, None, None)]
    )
    near = difflib.get_close_matches(name, pool, n=5, cutoff=0.5)
    raise QError(EXIT_NOT_FOUND, "%s not found: %s" % (what, name), near=near)


_SEL = re.compile(r"^(.*)\[(\d+)(?::(\d+))?\]$")


def resolve_sig(f, name):
    """Hierarchical name -> Sig, or None when not dumped. A trailing
    [msb:lsb] / [bit] slices a vector; on an unpacked array it selects the
    element instead (mem[2])."""
    m = _SEL.match(name)
    if m:
        hdl = f.sig_by_name(m.group(1))
        if hdl is not None and hdl.range_size() > 1 and not hdl.has_member():
            msb = int(m.group(2))
            lsb = int(m.group(3)) if m.group(3) is not None else msb
            return Sig(hdl, name, (msb, lsb))
    hdl = f.sig_by_name(name)
    return Sig(hdl, name) if hdl is not None else resolve_obj(f, name)


def open_sig(f, name):
    s = resolve_sig(f, name)
    if s is None:
        if is_deref(f, name):
            raise QError(
                EXIT_USAGE,
                "handle dereference works only in value: "
                "run value FSDB <obj>.<handle> @T first",
            )
        die_not_found(f, name)
    return s


def reject_obj(sig):
    """Commands that trace RTL drivers (KDB) stop on a class object field."""
    if isinstance(sig.hdl, ObjHdl):
        raise QError(
            EXIT_USAGE, "class object field has no RTL driver: %s (use changes)" % sig.name
        )


# ---------------------------------------------------------------- class objects
#
# Class objects live under the $object_root scope, where pynpi lists scopes
# but no signals; the fsdbobj helper reads them with FsdbReader instead. An
# object's canonical name is its FSDB name (my_sb@1), or <pkg>::<name> when
# that name occurs in more than one package (pa::item@1, pb::item@1); <pkg>
# is the first part of the class scope ($unit, pa, uvm_pkg). Should that
# still clash (pa.item and pa.outer.item), a longer scope prefix is used.

Obj = collections.namedtuple("Obj", "name cls pkg fields")  # name as in the FSDB
Field = collections.namedtuple("Field", "idcode kind width")  # kind: vec/string/handle/real
_OBJ = collections.OrderedDict()  # FSDB path -> (Session._stamp, ObjIndex)


class ObjUnavailable(Exception):
    """fsdbobj cannot be built or run. str() is the full diagnosis (compiler
    or helper output plus the remedy), short a one-line reason."""

    def __init__(self, text, short):
        Exception.__init__(self, text)
        self.short = short


# The helper failure of the running command, if any (cleared by main()):
# later probes fail at once instead of rebuilding, and the note prints once.
_OBJ_DOWN = {}

_BUILD_FAILED = (
    "fsdbobj build failed: it needs g++ and Verdi's FsdbReader (VERDI_HOME); "
    "set FSDBQ_BUILDDIR=<writable dir> to build it elsewhere\n"
)


def _build_dirs(here):
    """Where fsdbobj is built: $FSDBQ_BUILDDIR alone when it is set, else
    <tool dir>/build/<sha1(VERDI_HOME)[:12]>, then, for a tool dir the user
    cannot write, ${XDG_CACHE_HOME:-~/.cache}/fsdbq/<same hash>."""
    d = os.environ.get("FSDBQ_BUILDDIR")
    if d:
        return [os.path.join(os.environ.get("FSDBQ_CWD", os.getcwd()), d)]
    verdi = os.environ.get("VERDI_HOME", "").encode("utf-8")
    h = hashlib.sha1(verdi).hexdigest()[:12]
    cache = os.environ.get("XDG_CACHE_HOME") or os.path.join(
        os.path.expanduser("~"), ".cache"
    )
    return [os.path.join(here, "build", h), os.path.join(cache, "fsdbq", h)]


def ensure_fsdbobj():
    """Path of the fsdbobj executable, built first when it is missing or
    older than fsdbobj.cpp / build_fsdbobj.sh, in the first of _build_dirs
    that can be written. Builds hold a flock on <dir>/.lock (build_fsdbobj.sh
    writes a fixed OUT.tmp). A failed build raises ObjUnavailable."""
    here = os.path.dirname(os.path.abspath(__file__))
    srcs = [os.path.join(here, n) for n in ("fsdbobj.cpp", "build_fsdbobj.sh")]
    dirs = _build_dirs(here)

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


def _fsdbobj(args, stdin=b""):
    """Run fsdbobj; its TSV stdout as text. Its stderr (FsdbReader's banner)
    is kept only for a failure, which raises ObjUnavailable; after one, every
    call of the same command fails the same way without running anything."""
    if "error" in _OBJ_DOWN:
        raise _OBJ_DOWN["error"]
    try:
        exe = ensure_fsdbobj()
        p = subprocess.run(
            [exe] + args,
            input=stdin,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if p.returncode != 0:
            what = "fsdbobj %s failed" % args[0]
            raise ObjUnavailable(
                "%s%s (rc %d)\n"
                % (p.stderr.decode("utf-8", "replace"), what, p.returncode),
                what,
            )
    except ObjUnavailable as ex:
        _OBJ_DOWN["error"] = ex
        raise
    return p.stdout.decode("utf-8", "replace")


def die_obj_unavailable(ex):
    """Exit EXIT_NO_DEP for ObjUnavailable ex: its last line (the remedy, or
    which helper call failed) is the error; FSDBQ_DEBUG=1 also prints the full
    diagnosis (compiler or helper output) first."""
    text = str(ex)
    if os.environ.get("FSDBQ_DEBUG") == "1":
        sys.stderr.write(text)
        sys.stderr.flush()
    lines = [ln for ln in text.splitlines() if ln.strip()]
    raise QError(EXIT_NO_DEP, lines[-1] if lines else ex.short)


def _obj_probe_failed(ex, name):
    """The helper failed (ex) while name was looked up as an object. For an
    object-shaped name (<obj>@<n>.<field>) that is fatal; any other name is
    just not an object, and the command goes on as for RTL, with one note
    per command so the cause can be found."""
    if re.search(r"@\d+\.", name):
        die_obj_unavailable(ex)
    if not _OBJ_DOWN.get("noted"):
        _OBJ_DOWN["noted"] = True
        core.note("class objects unavailable (%s); objs on this FSDB shows why" % ex.short)


_UNESC = {"\\": "\\", "t": "\t", "n": "\n"}


def _unescape(text):
    """Undo fsdbobj's escaping of backslash, TAB and LF in string values."""
    if "\\" not in text:
        return text
    return re.sub(r"\\(.)", lambda m: _UNESC.get(m.group(1), m.group(0)), text, flags=re.S)


def _obj_forms(name, cls):
    """Canonical-name candidates for object name of class scope cls,
    shortest first: item@1, the class's enclosing scopes (pa::item@1,
    pa::outer::item@1), then the full class scope (pa::outer::item::item@1),
    which no other object shares."""
    parts = cls.split(".")
    forms = [name, "::".join(parts[:-1] + [name]), "::".join(parts + [name])]
    return list(collections.OrderedDict.fromkeys(forms))


class ObjIndex(object):
    """The class objects of one FSDB (fsdbobj index), and the value changes
    of the fields read so far (fsdbobj vc)."""

    def __init__(self, path):
        self.path = path
        found = collections.OrderedDict()  # (FSDB name, class) -> fields
        for row in _fsdbobj(["index", path]).split("\n")[1:]:
            if not row:
                continue
            name, cls, fld, idcode, kind, width = row.split("\t")
            fields = found.setdefault((name, cls), collections.OrderedDict())
            if fld not in fields:
                w = int(width) if width.isdigit() else 0
                fields[fld] = Field(int(idcode), kind, w)
        classes = collections.defaultdict(list)  # FSDB name -> class scopes
        for name, cls in found:
            classes[name].append(cls)
        self.objects = collections.OrderedDict()
        self._alias = collections.defaultdict(list)  # spelling -> canonical names
        for (name, cls), fields in found.items():
            forms = _obj_forms(name, cls)
            taken = set(
                x for c in classes[name] if c != cls for x in _obj_forms(name, c)
            )
            canon = next((x for x in forms if x not in taken), forms[-1])
            pkg = cls.split(".", 1)[0]
            self.objects[canon] = Obj(name, cls, pkg, fields)
            for x in collections.OrderedDict.fromkeys(forms + ["%s::%s" % (pkg, name)]):
                self._alias[x].append(canon)
        self._vc = {}  # idcode -> [(time, value)]
        self._uvm = None
        self.want = set()  # idcodes of fields resolved so far, read on the first vc()

    def lookup(self, text):
        """Object name in any spelling (_obj_forms) -> canonical name, or
        None. A spelling shared by several objects (a bare name held in two
        packages) is an error (EXIT_NOT_FOUND)."""
        if text in self.objects:
            return text
        hits = self._alias.get(text, [])
        if len(hits) > 1:
            raise QError(EXIT_NOT_FOUND, "ambiguous object %s: %s" % (text, " ".join(hits)), near=hits)
        return hits[0] if hits else None

    def vc(self, idcodes):
        """idcode -> [(time, value)], the whole history. The idcodes not
        cached yet, together with every field resolved so far (want), are
        read with one fsdbobj call, so a command pays for one helper run."""
        need = sorted((set(idcodes) | self.want) - set(self._vc))
        if need:
            got = dict((i, []) for i in need)
            text = _fsdbobj(
                ["vc", self.path, "-"], "\n".join(str(i) for i in need).encode()
            )
            for row in text.split("\n")[1:]:
                if row:
                    idcode, t, v = row.split("\t", 2)
                    got[int(idcode)].append((int(t), _unescape(v)))
            self._vc.update(got)
        return dict((i, self._vc[i]) for i in idcodes)

    def canon(self, handle):
        """Handle value ($unit::my_item@2, uvm_pkg.uvm_domain@2; null or
        empty) -> canonical name."""
        if handle in ("", "null"):
            return "null"
        hits = self._alias.get(handle, [])
        if not hits and "." in handle:  # <pkg>.<name>: as <pkg>::<name>
            hits = self._alias.get(handle.replace(".", "::", 1), [])
        return hits[0] if len(hits) == 1 else handle

    def uvm_paths(self):
        """UVM path -> canonical name, for objects with m_name and m_parent
        fields (uvm_component): in UVM 1.2 the last m_name is the full path."""
        if self._uvm is None:
            named = []
            for canon, obj in self.objects.items():
                fld = self.field(obj, "m_name")
                if fld is not None and self.field(obj, "m_parent") is not None:
                    named.append((canon, fld.idcode))
            hist = self.vc([i for _, i in named])
            self._uvm = {}
            for canon, i in named:
                if hist[i] and hist[i][-1][1]:
                    self._uvm.setdefault(hist[i][-1][1], canon)
        return self._uvm

    @staticmethod
    def field(obj, name):
        """Field of obj named name, else the one named super.[super. ...]name
        with the fewest super. prefixes; None if there is none."""
        fld = obj.fields.get(name)
        if fld is not None:
            return fld
        best = None
        for key, fld in obj.fields.items():
            depth = 0
            while key.startswith("super."):
                key, depth = key[6:], depth + 1
            if key == name and (best is None or depth < best[0]):
                best = (depth, fld)
        return best[1] if best else None


class ObjHdl(object):
    """A class object field in place of a pynpi signal handle (the subset
    Sig and the commands use)."""

    def __init__(self, idx, fld):
        self.idx = idx
        self.fld = fld

    def create_vct(self):
        return ObjVct(self.idx, self.fld)

    def is_string(self):
        return self.fld.kind in ("string", "handle")

    def is_real(self):
        return self.fld.kind == "real"

    def range_size(self):
        return self.fld.width if self.fld.kind == "vec" else 1

    def left_range(self):
        return max(self.fld.width - 1, 0)

    def right_range(self):
        return 0

    def has_member(self):
        return False

    def has_enum(self):
        return False


class ObjVct(object):
    """Value-change cursor over a field's history, like a pynpi VCT."""

    def __init__(self, idx, fld):
        self.idx = idx
        self.kind = fld.kind
        self.hist = idx.vc([fld.idcode])[fld.idcode]
        self.times = [t for t, _ in self.hist]
        self.i = -1

    def goto_time(self, t):
        """To the last change at or before t; False when there is none."""
        self.i = bisect.bisect_right(self.times, t) - 1
        return self.i >= 0

    def goto_first(self):
        """To the first change (the object's birth); False if none."""
        self.i = 0 if self.hist else -1
        return self.i >= 0

    def goto_next(self):
        if self.i + 1 >= len(self.hist):
            return False
        self.i += 1
        return True

    def goto_prev(self):
        if self.i <= 0:
            return False
        self.i -= 1
        return True

    def time(self):
        return self.hist[self.i][0]

    def value(self, fmt=None):
        """Bit string (vec), object name (handle), or text (string/real).
        A real keeps its point (10.0) so that it never reads as hex."""
        v = self.hist[self.i][1]
        if self.kind == "handle":
            return self.idx.canon(v)
        if self.kind == "real":
            try:
                return repr(float(v))
            except ValueError:
                return v
        return v

    def release(self):
        pass


def _has_objects(f):
    """The FSDB has a $object_root scope; without one fsdbobj never runs."""
    return any(s.full_name() == "$object_root" for s in f.top_scope_list() or [])


def _may_be_obj(f, name):
    """name could be an object field: the FSDB holds objects ($object_root)
    and name does not start at an RTL top scope. RTL names, and FSDBs
    without objects, never run fsdbobj."""
    tops = [s.full_name() for s in f.top_scope_list() or []]
    return "$object_root" in tops and name.split(".", 1)[0] not in tops


def obj_index(f):
    """ObjIndex of FSDB f, cached while the file is unchanged."""
    path = f.name()
    stamp = Session._stamp(path)
    hit = _OBJ.pop(path, None)
    if hit is None or hit[0] != stamp:
        hit = (stamp, ObjIndex(path))
    _OBJ[path] = hit
    while len(_OBJ) > Session.MAX_FSDB:
        _OBJ.popitem(last=False)
    return hit[1]


def _obj_prefix(f, name):
    """[<pkg>::]<object>@<n>.<rest> or <uvm_path>.<rest> -> (ObjIndex,
    canonical object name, rest), or None. Of the UVM paths prefixing name,
    the longest is the one taken."""
    if not _may_be_obj(f, name):
        return None
    try:
        idx = obj_index(f)
        if not idx.objects:
            return None
        return _obj_split(idx, name)
    except ObjUnavailable as ex:
        _obj_probe_failed(ex, name)
        return None


def _obj_split(idx, name):
    """_obj_prefix in ObjIndex idx."""
    for m in re.finditer(r"@\d+\.", name):
        canon = idx.lookup(name[: m.end() - 1])
        if canon is not None:
            return idx, canon, name[m.end() :]
    paths = idx.uvm_paths()
    cut = len(name)
    while True:
        cut = name.rfind(".", 0, cut)
        if cut <= 0:
            return None
        canon = paths.get(name[:cut])
        if canon is not None:
            return idx, canon, name[cut + 1 :]


def _obj_sig(idx, fld, name):
    """Sig of an object field; the field joins idx.want, so all fields a
    command names load in one vc call."""
    idx.want.add(fld.idcode)
    return Sig(ObjHdl(idx, fld), name)


def resolve_obj(f, name):
    """[<pkg>::]<object>@<n>.<field> or <uvm_path>.<field> -> Sig, or None."""
    hit = _obj_prefix(f, name)
    if hit is None:
        return None
    idx, canon, rest = hit
    fld = idx.field(idx.objects[canon], rest)
    return _obj_sig(idx, fld, name) if fld is not None else None


def _handle_hop(idx, obj, rest):
    """rest = <handle field>.<more> -> (handle Field, more), taking the
    shortest field name that is a handle (field names may hold dots:
    super.m_parent); None if rest starts with no handle field."""
    i = rest.find(".")
    while i > 0:
        fld = idx.field(obj, rest[:i])
        if fld is not None and fld.kind == "handle":
            return fld, rest[i + 1 :]
        i = rest.find(".", i + 1)
    return None


def is_deref(f, name):
    """name follows a handle field: <object>.<handle>.<field>..."""
    hit = _obj_prefix(f, name)
    if hit is None:
        return False
    idx, canon, rest = hit
    return _handle_hop(idx, idx.objects[canon], rest) is not None


def resolve_deref(f, name, t):
    """<object>.<handle>[.<handle>...].<field> at t -> (Sig, label), each
    handle replaced by the object it points to at t. The label shows where
    name led: 'my_sb@1.last.addr (=my_item@2.addr)', or '... (=null)' with
    Sig None when a handle is null. (None, None): name is no such chain.
    A handle to an object not in the FSDB exits EXIT_NOT_FOUND."""
    hit = _obj_prefix(f, name)
    if hit is None:
        return None, None
    idx, canon, rest = hit
    hops = 0
    while True:
        obj = idx.objects[canon]
        fld = idx.field(obj, rest) if hops else None
        if fld is not None:
            return _obj_sig(idx, fld, name), "%s (=%s.%s)" % (name, canon, rest)
        hop = _handle_hop(idx, obj, rest)
        if hop is None:
            return None, None
        hfld, rest = hop
        hops += 1
        target = value_at(Sig(ObjHdl(idx, hfld), name), t)
        if target in (None, "null"):
            return None, "%s (=null)" % name
        canon = idx.lookup(target)
        if canon is None:
            raise QError(
                EXIT_NOT_FOUND,
                "%s: object %s is not in the FSDB (dump with a higher +object_level)"
                % (name, target),
            )


def obj_field_names(f, name):
    """Object field names to suggest for an unknown name that has an @ or
    starts with a UVM path: <canonical>.<field> and <uvm_path>.<field>."""
    if not _may_be_obj(f, name):
        return []
    try:
        idx = obj_index(f)
        paths = idx.uvm_paths() if idx.objects else {}
    except ObjUnavailable as ex:
        _obj_probe_failed(ex, name)
        return []
    if not idx.objects:
        return []
    if "@" not in name and not any(name.startswith(p) for p in paths):
        return []
    out = ["%s.%s" % (c, k) for c, o in idx.objects.items() for k in o.fields]
    for p, c in paths.items():
        out += ["%s.%s" % (p, k) for k in idx.objects[c].fields]
    return out


def value_at(sig, t):
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(t):
            return None
        return sig.read(vct)
    finally:
        vct.release()


def _goto_or_born(vct, t, e):
    """Put vct at the last change at or before t and return t; for a class
    object field born after t, at its first change if that is <= e, and
    return its time. None when there is neither."""
    if vct.goto_time(t):
        return t
    # Objects only: pynpi VCTs also have goto_first, but RTL behavior stays as before.
    if isinstance(vct, ObjVct) and vct.goto_first() and vct.time() <= e:
        return vct.time()
    return None


def iter_changes(sig, b, e):
    """(b, value at b), then every change in (b, e]. An object born after b
    starts at (birth, first value): before birth it has no value."""
    vct = sig.hdl.create_vct()
    try:
        t0 = _goto_or_born(vct, b, e)
        if t0 is None:
            return
        prev = sig.read(vct)
        yield t0, prev
        while vct.goto_next():
            t = vct.time()
            if t > e:
                break
            v = sig.read(vct)
            if v != prev:  # a slice may not change when the vector does
                yield t, v
                prev = v
    finally:
        vct.release()


def iter_scopes(f, root, depth):
    """Yield scope handles under root (or all tops), depth-limited."""

    def walk(s, d):
        yield s
        if depth is not None and d >= depth:
            return
        for c in s.child_scope_list() or []:
            for x in walk(c, d + 1):
                yield x

    tops = [root] if root is not None else (f.top_scope_list() or [])
    for top in tops:
        for x in walk(top, 0):
            yield x


def open_scope(f, name):
    s = f.scope_by_name(name)
    if s is None:
        die_not_found(f, name, "scope")
    return s


# ---------------------------------------------------------------- output


# ---------------------------------------------------------------- commands


def cmd_info(f, clk, a):
    b, e = f.min_time(), f.max_time()
    rows = [
        ["file", core.rel_path(f.name(), _cwd())],
        ["unit", clk.text],
        ["begin", clk.fmt(b)],
        ["end", clk.fmt(e)],
    ]
    rows += [["top", s.full_name()] for s in f.top_scope_list() or []]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


def cmd_scopes(f, clk, a):
    root = open_scope(f, a.scope) if a.scope else None
    emit(
        ["scope", "module"],
        ([s.full_name(), s.def_name() or ""] for s in iter_scopes(f, root, a.depth)),
        a.max,
    )


def sig_width(hdl):
    """Width shown by sigs: a struct's total bits (pynpi gives range_size()
    1 for a struct), an array's element count, else range_size()."""
    if hdl.composite_type() == waveform.SigCompositeType_e.Struct:
        return _bits(hdl)
    return hdl.range_size()


def _bits(hdl):
    """Total bits of a signal, summed over struct fields and array elements."""
    if hdl.composite_type() in (waveform.SigCompositeType_e.Struct, waveform.SigCompositeType_e.Array):
        return sum(_bits(m) for m in hdl.member_list() or [])
    return hdl.range_size()


def cmd_sigs(f, clk, a):
    root = open_scope(f, a.scope)
    if a.grep and a.re:
        raise QError(EXIT_USAGE, "give --grep TEXT or --re REGEX, not both", usage=True)
    try:
        pat = re.compile(a.re) if a.re else None
    except re.error as ex:
        raise QError(EXIT_USAGE, "bad --re: %s" % ex)

    def rows():
        for sc in iter_scopes(f, root, a.depth):
            for s in sc.sig_list() or []:
                n = s.full_name()
                if (a.grep is None or a.grep in n) and (pat is None or pat.search(n)):
                    yield [n, sig_width(s)]

    emit(["signal", "width"], rows(), a.max)


Times = collections.namedtuple("Times", "anchor b e")


def edge_fn(clk_sig):
    """edge(x, n) for eval_tspec: the nth rising edge (0 -> 1, as in
    rising_edges) strictly after tick x for n > 0, the |n|th strictly before
    it for n < 0; EdgeShort when the dump has fewer."""

    def val(vct):
        return clk_sig.cut(str(vct.value(BIN)))

    def edge(x, n):
        vct = clk_sig.hdl.create_vct()
        try:
            count = 0
            if n > 0:
                # x before the first change: start there (its value is no edge)
                if not vct.goto_time(x) and not vct.goto_first():
                    raise core.EdgeShort(0, x, n)
                prev = val(vct)
                while vct.goto_next():
                    v = val(vct)
                    if prev == "0" and v == "1" and vct.time() > x:
                        count += 1
                        if count == n:
                            return vct.time()
                    prev = v
                raise core.EdgeShort(count, x, n)
            if x <= 0 or not vct.goto_time(x - 1):
                raise core.EdgeShort(0, x, n)
            while True:
                t, v = vct.time(), val(vct)
                if not vct.goto_prev():
                    break
                if v == "1" and val(vct) == "0":
                    count += 1
                    if count == -n:
                        return t
            raise core.EdgeShort(count, x, n)
        finally:
            vct.release()

    return edge


def _tick(f, clk, text, token, anchor=None, edge=None, up=False):
    """One time argument -> ticks; a number without a unit gets try: lines
    (token with ns / ps) for the values inside the dump."""
    try:
        spec = core.parse_tspec(text)
    except QError as ex:
        if ex.msg.endswith("give a unit") and token:
            ex.fix = (token, core.bare_fix(token, clk, f.min_time(), f.max_time()))
        raise
    return core.eval_tspec(spec, clk, anchor=anchor, edge=edge, up=up)


def times(f, clk, a, clk_sig=None, window=None):
    """@T and the -b/-e window of a command (spec 6.1, 7.4). @T must lie in
    the dump; -b/-e default to its begin/end, a leading +/- is relative to
    @T, and a window running past the dump is clipped (a '# window clipped'
    comment). cyc terms count edges of clk_sig (--clk)."""
    begin, end = f.min_time(), f.max_time()
    edge = edge_fn(clk_sig) if clk_sig is not None else None
    anchor = None
    at = getattr(a, "at", None)
    if at:
        try:
            anchor = _tick(f, clk, at, a.at_token, edge=edge)
        except core.EdgeShort as ex:
            raise QError(
                EXIT_USAGE,
                "%s: only %d rising edges %s %s"
                % (at, ex.have, "after" if ex.n > 0 else "before", clk.fmt(ex.base)),
            )
        core.check_at(anchor, begin, end, at, clk)
    b, e, clipped = begin, end, False
    if window is None:  # -b/-e of a command that does not use them are ignored (a note says so)
        window = "-b" in core.USES.get(a.cmd, ())
    for name in ("b", "e") if window else ():
        text = getattr(a, name, None)
        if not text:
            continue
        try:
            t = _tick(f, clk, text, text, anchor=anchor, edge=edge, up=(name == "b"))
        except core.EdgeShort as ex:
            if (name == "b") == (ex.n > 0):  # -b past the last edge, -e before the first: no window
                raise QError(
                    EXIT_USAGE,
                    "-%s %s: only %d rising edges %s %s"
                    % (name, text, ex.have, "after" if ex.n > 0 else "before", clk.fmt(ex.base)),
                )
            t, clipped = (begin if ex.n < 0 else end), True
        if name == "b":
            b = t
        else:
            e = t
    b, e, c2 = core.clip_window(b, e, begin, end, clk)
    if clipped or c2:
        core.comment("window clipped to %s..%s" % (clk.fmt(b), clk.fmt(e)))
    return Times(anchor, b, e)


def need_clk(a):
    if not getattr(a, "clk", None):
        raise QError(EXIT_USAGE, "%s needs --clk" % a.cmd, usage=True)


def need_at(a):
    if not getattr(a, "at", None):
        raise QError(EXIT_USAGE, "%s needs @T" % a.cmd, usage=True)


def _clk_sig(f, a):
    """The --clk signal when given (cyc terms), else None."""
    return open_sig(f, a.clk) if getattr(a, "clk", None) else None


def fsdb_comment(f, clk, path):
    """'# fsdb <abspath> scale <s> begin <b> end <e>': what fsdbrc reads to
    write the rc (absolute: Verdi may open it from another directory)."""
    core.comment(
        "fsdb %s scale %s begin %s end %s"
        % (os.path.abspath(path), re.sub(r"\s+", "", clk.text), clk.fmt(f.min_time()), clk.fmt(f.max_time()))
    )


def anchor_comment(clk, anchor, a, extra=""):
    """'# at <T>[ clk C]' before the header of a command with an anchor."""
    name = getattr(a, "clk", None)
    core.comment("at %s%s%s" % (clk.fmt(anchor), " clk %s" % name if name else "", extra))


def window_note(a, anchor):
    """A window command given @T whose -b/-e are absolute: @T only sets rel."""
    rel = [x for x in (a.b, a.e) if x and core.parse_tspec(x).rel]
    if anchor is not None and not rel:
        core.note("@T sets only the rel column; the window is -b/-e")


class Rel(object):
    """The rel column (spec 5.2): rising edges of clk_sig from the anchor
    (cyc), or the time difference (time). Edges are read once over
    [min(anchor, lo), max(anchor, hi)], which must cover every row's time."""

    def __init__(self, clk, a, anchor, clk_sig, lo, hi):
        self.clk, self.anchor = clk, anchor
        self.mode = core.rel_mode(getattr(a, "rel", None), anchor is not None, clk_sig is not None)
        self.on = self.mode is not None
        self.edges = []
        if self.mode == "cyc":
            self.edges = rising_edges(clk_sig, min(anchor, lo), max(anchor, hi))

    def cols(self, name):
        return [name, "rel"] if self.on else [name]

    def cell(self, t):
        if t is None:
            return "-"
        if self.mode == "cyc":
            return core.fmt_rel("cyc", core.cyc_offset(self.edges, self.anchor, t), self.clk)
        return core.fmt_rel("time", t - self.anchor, self.clk)

    def tcells(self, t):
        """[time] or [time, rel] for row time t."""
        tt = self.clk.fmt(t) if t is not None else "-"
        return [tt, self.cell(t)] if self.on else [tt]


def cmd_value(f, clk, a):
    """Names resolve first, so the object fields among them load in one vc
    call; then handle chains (my_sb@1.last.addr) are followed at t."""
    need_at(a)
    names, t = a.items, times(f, clk, a, _clk_sig(f, a)).anchor
    anchor_comment(clk, t, a)
    sigs = [resolve_sig(f, n) for n in names]
    rows = []
    for n, s in zip(names, sigs):
        label = n
        if s is None:
            s, label = resolve_deref(f, n, t)
            if label is None:
                die_not_found(f, n)
        rows.append((label, s))
    emit(
        ["signal", "value"],
        (
            [label, fmt_val(value_at(s, t) or "", a.radix) if s is not None else ""]
            for label, s in rows
        ),
        a.max,
    )


def _find_obj(idx, text):
    """Object name (any spelling ObjIndex.lookup takes) or UVM path ->
    canonical name; not found exits EXIT_NOT_FOUND with near names."""
    canon = idx.lookup(text)
    if canon is None:
        canon = idx.uvm_paths().get(text)
    if canon is None:
        near = difflib.get_close_matches(
            text, list(idx.objects) + list(idx.uvm_paths()), n=5, cutoff=0.5
        )
        raise QError(EXIT_NOT_FOUND, "object not found: %s" % text, near=near)
    return canon


def _obj_fields(idx, canon, t, radix):
    """[field, width, value at t] of one object: own fields first, then by
    the number of super. prefixes, index order within each level."""
    obj = idx.objects[canon]
    idx.vc([fld.idcode for fld in obj.fields.values()])
    rows = []
    for name, fld in obj.fields.items():
        sig = Sig(ObjHdl(idx, fld), name)
        width = fld.width if fld.kind == "vec" else fld.kind
        rows.append([name, width, fmt_val(value_at(sig, t) or "", radix)])
    rows.sort(key=lambda r: len(re.match(r"(super\.)*", r[0]).group(0)))  # stable
    return rows


def cmd_objs(f, clk, a):
    """List class objects, or show one object's fields at @t."""
    names = a.items
    if len(names) > 1:
        raise QError(EXIT_USAGE, "give at most one object", usage=True)
    if names:
        need_at(a)
        idx = obj_index(f) if _has_objects(f) else None
        if idx is None or not idx.objects:
            raise QError(EXIT_NOT_FOUND, "object not found: %s (no class objects)" % names[0])
        for opt, v in (("--class", a.cls), ("--grep", a.grep), ("-b", a.b), ("-e", a.e)):
            if v:
                core.note("objs OBJ ignores %s" % opt)
        t = times(f, clk, a, _clk_sig(f, a), window=False).anchor
        anchor_comment(clk, t, a)
        canon = _find_obj(idx, names[0])
        emit(["field", "width", "value"], _obj_fields(idx, canon, t, a.radix), a.max)
        return
    if a.at:
        raise QError(EXIT_USAGE, "@T needs an object: objs FSDB OBJ @T", usage=True)
    header = ["object", "class", "uvm_path", "born", "fields"]
    idx = obj_index(f) if _has_objects(f) else None
    if idx is None:
        emit(header, [], a.max)
        return
    path_of = dict((c, p) for p, c in idx.uvm_paths().items())
    picked = [
        (c, o)
        for c, o in idx.objects.items()
        if (a.cls is None or a.cls in o.cls)
        and (a.grep is None or a.grep in c or a.grep in path_of.get(c, ""))
    ]
    # born: earliest change of the object's own fields; fields that share an
    # idcode with another object (static members) say nothing about it
    owners = collections.Counter(
        fld.idcode for o in idx.objects.values() for fld in o.fields.values()
    )
    own = dict(
        (c, [fld.idcode for fld in o.fields.values() if owners[fld.idcode] == 1])
        for c, o in picked
    )
    hist = idx.vc([i for c, _ in picked for i in own[c]])
    tw = times(f, clk, a, _clk_sig(f, a))
    b = tw.b if a.b else None
    e = tw.e if a.e else None
    rows = []
    for c, o in picked:
        seen_t = [hist[i][0][0] for i in own[c] if hist[i]]
        born = min(seen_t) if seen_t else None
        if (b is not None or e is not None) and (
            born is None or (b is not None and born < b) or (e is not None and born > e)
        ):
            continue
        rows.append(
            [
                c,
                o.cls,
                path_of.get(c, "-"),
                clk.fmt(born) if born is not None else "-",
                len(o.fields),
            ]
        )
    win = a.b or a.e
    emit(
        header,
        rows,
        a.max,
        none_in(f.min_time() if b is None else b, f.max_time() if e is None else e, clk) if win else "(none)",
    )


def _window_rel(f, clk, a, anchor, clk_sig, b, e):
    """Rel of a window command; '# at' and the @T-only note when anchored."""
    if anchor is not None:
        anchor_comment(clk, anchor, a)
        window_note(a, anchor)
    return Rel(clk, a, anchor, clk_sig, b, e)


def cmd_changes(f, clk, a):
    sigs = [open_sig(f, n) for n in a.sigs]
    cs = _clk_sig(f, a)
    anchor, b, e = times(f, clk, a, cs)
    rel = _window_rel(f, clk, a, anchor, cs, b, e)
    if len(sigs) == 1:
        rows = (rel.tcells(t) + [fmt_val(v, a.radix)] for t, v in iter_changes(sigs[0], b, e))
        emit(rel.cols("time") + ["value"], rows, a.max, none_in(b, e, clk))
        return
    # several: merged by time, the argument order within one time
    merged = sorted(
        ((t, i, n, v) for i, (n, s) in enumerate(zip(a.sigs, sigs)) for t, v in iter_changes(s, b, e)),
        key=lambda x: (x[0], x[1]),
    )
    emit(
        rel.cols("time") + ["signal", "value"],
        (rel.tcells(t) + [n, fmt_val(v, a.radix)] for t, _, n, v in merged),
        a.max,
        none_in(b, e, clk),
    )


# ---------------------------------------------------------------- clocked


class Prober(object):
    """Keeps one VCT per signal open for repeated random-access reads."""

    def __init__(self):
        self._vct = {}

    def at(self, sig, t):
        vct = self._vct.get(id(sig))
        if vct is None:
            vct = self._vct[id(sig)] = sig.hdl.create_vct()
        if not vct.goto_time(t):
            return None
        return sig.read(vct)

    def close(self):
        for v in self._vct.values():
            v.release()


def rising_edges(clk_sig, b, e):
    """Times in [b, e] where the clock goes 0 -> 1 (x -> 1 is not an edge)."""
    vct = clk_sig.hdl.create_vct()
    out = []
    try:
        if _goto_or_born(vct, max(b - 1, 0), e) is None:
            return out
        prev = clk_sig.cut(str(vct.value(BIN)))
        while vct.goto_next():
            t = vct.time()
            if t > e:
                break
            v = clk_sig.cut(str(vct.value(BIN)))
            if t >= b and prev == "0" and v == "1":
                out.append(t)
            prev = v
    finally:
        vct.release()
    return out


def cmd_sample(f, clk, a):
    need_clk(a)
    clock = open_sig(f, a.clk)
    sigs = [open_sig(f, n) for n in a.sigs]
    when = When(a.when) if a.when else None
    wsigs = dict((n, open_sig(f, n)) for n in (when.names if when else []))
    anchor, b, e = times(f, clk, a, clock)
    rel = _window_rel(f, clk, a, anchor, clock, b, e)
    pr = Prober()

    def rows():
        for idx, t in enumerate(rising_edges(clock, b, e)):
            ts = t if a.post else max(t - 1, 0)
            if when is not None:
                env = dict((n, pr.at(s, ts)) for n, s in wsigs.items())
                if not when.eval(env):
                    continue
            yield [idx] + rel.tcells(t) + [
                fmt_val(pr.at(s, ts) or "", a.radix) for s in sigs
            ]

    try:
        emit(["edge"] + rel.cols("time") + [s.name for s in sigs], rows(), a.max, none_in(b, e, clk))
    finally:
        pr.close()


def cmd_find(f, clk, a):
    if (a.eq is None) == (not a.x):
        raise QError(EXIT_USAGE, "give exactly one of --eq V or --x", usage=True)
    s = open_sig(f, a.sig)
    cs = _clk_sig(f, a)
    anchor, b, e = times(f, clk, a, cs)
    rel = _window_rel(f, clk, a, anchor, cs, b, e)
    num = core.parse_number(a.eq, "eq") if a.eq is not None else None  # None: a name / printed value

    seen = []  # enum literal names met while scanning, for the no-match note
    hits = []

    def rows():
        for t, v in iter_changes(s, b, e):
            name = getattr(v, "enum", None) if getattr(v, "names", None) is None else None
            if name and name not in seen:
                seen.append(name)
            if a.x:
                hit = has_x(v)
            else:
                hit = (
                    (num is not None and to_int(str(v)) == num)
                    or (name is not None and name == a.eq)
                    or a.eq in (fmt_val(v), fmt_val(v, "bin"))  # a value as printed
                )
            if hit:
                hits.append(t)
                yield rel.tcells(t) + [fmt_val(v, a.radix)]
                if not a.all:
                    return

    emit(rel.cols("time") + ["value"], rows(), a.max, none_in(b, e, clk))
    if a.eq is not None and not hits and seen:
        core.note("no match; literals seen: %s" % ", ".join(seen))


def x_since(sig, t):
    """None if sig has no x/z at t, else the start of the x/z run holding t."""
    vct = sig.hdl.create_vct()
    try:
        if not vct.goto_time(t):
            return None
        if not has_x(sig.cut(str(vct.value(BIN)))):
            return None
        since = vct.time()
        while vct.goto_prev():
            if has_x(sig.cut(str(vct.value(BIN)))):
                since = vct.time()
            else:
                break
        return since
    finally:
        vct.release()


def scope_sigs(f, root, depth):
    for sc in iter_scopes(f, root, depth):
        for h in sc.sig_list() or []:
            yield Sig(h, h.full_name())


def cmd_xscan(f, clk, a):
    root = open_scope(f, a.scope)
    need_at(a)
    cs = _clk_sig(f, a)
    t = times(f, clk, a, cs).anchor
    anchor_comment(clk, t, a)
    found = []
    for s in scope_sigs(f, root, a.depth):
        if s.fmt != BIN:
            continue
        xs = x_since(s, t)
        if xs is not None:
            found.append((xs, s.name, value_at(s, t)))
    found.sort()
    rel = Rel(clk, a, t, cs, found[0][0] if found else t, t)
    emit(
        ["signal"] + rel.cols("x_since") + ["value"],
        ([n] + rel.tcells(xs) + [fmt_val(v, a.radix)] for xs, n, v in found),
        a.max,
    )


def cmd_last_activity(f, clk, a):
    root = open_scope(f, a.scope)
    cs = _clk_sig(f, a)
    end = times(f, clk, a, cs).anchor if a.at else f.max_time()  # default anchor: end of dump
    anchor_comment(clk, end, a)
    found = []
    for s in scope_sigs(f, root, a.depth):
        vct = s.hdl.create_vct()
        try:
            if vct.goto_time(end):
                found.append((vct.time(), s.name, s.read(vct)))
        finally:
            vct.release()
    found.sort()
    rel = Rel(clk, a, end, cs, found[0][0] if found else end, end)
    emit(
        ["signal"] + rel.cols("last_change") + ["value"],
        ([n] + rel.tcells(t) + [fmt_val(v, a.radix)] for t, n, v in found),
        a.max,
    )


def cmd_hs(f, clk, a):
    need_clk(a)
    clock, valid, ready = (open_sig(f, n) for n in (a.clk, a.valid, a.ready))
    anchor, b, e = times(f, clk, a, clock)
    rel = _window_rel(f, clk, a, anchor, clock, b, e)
    pr = Prober()
    xfer = []
    best = (0, None, None)  # (cycles, begin, end)
    run_n, run_b = 0, None
    last_pending = 0
    try:
        for t in rising_edges(clock, b, e):
            v = pr.at(valid, t - 1) == "1"
            r = pr.at(ready, t - 1) == "1"
            last_pending = int(v and not r)
            if v and r:
                xfer.append(t)
            if v and not r:
                if run_n == 0:
                    run_b = t
                run_n += 1
                if run_n > best[0]:
                    best = (run_n, run_b, t)
            else:
                run_n = 0
    finally:
        pr.close()

    def tt(t):
        return rel.tcells(t)

    rows = [
        ["transfers", len(xfer)],
        ["first_transfer"] + tt(xfer[0] if xfer else None),
        ["last_transfer"] + tt(xfer[-1] if xfer else None),
        ["longest_stall_cycles", best[0]],
        ["longest_stall_begin"] + tt(best[1]),
        ["longest_stall_end"] + tt(best[2]),
        ["pending_at_end", last_pending],
    ]
    for r in rows:
        sys.stdout.write("\t".join(str(c) for c in r) + "\n")


# ---------------------------------------------------------------- KDB trace

_INFO = re.compile(r"^(\w+), (.*), \{(.+?)\s*:\s*(\d+)\s*\}$")
_SKIP_DRV = ("npiEventControl",)  # clock events are not data/control X paths


def hdl_info(h):
    """lang handle -> (npi_type, text, 'file:line' or '')."""
    s = lang.get_hdl_info(h).strip()
    m = _INFO.match(s)
    if m:
        return m.group(1), m.group(2), "%s:%s" % (m.group(3), m.group(4))
    parts = s.split(", ", 2)
    return parts[0], (parts[1] if len(parts) > 1 else ""), ""


# The design npisys has loaded: {"dir": simv.daidir, "stamp": its kdb mtimes}.
# A later load_design replaces it, so one --serve process can switch designs.
_KDB = {}


def _kdb_stamp(kdb, names):
    """mtimes of simv.daidir, its kdb entries and their children: a recompile
    rewrites some of them, so a changed stamp means the loaded design is stale.
    None when the tree changes under us (then reload)."""
    try:
        out = [os.path.getmtime(kdb)]
        for n in names:
            d = os.path.join(kdb, n)
            out.append(os.path.getmtime(d))
            if os.path.isdir(d):
                out.extend(
                    os.path.getmtime(os.path.join(d, c)) for c in sorted(os.listdir(d))
                )
        return out
    except OSError:
        return None


def load_kdb(a, quiet=False):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    kdb = a.kdb or os.path.join(
        os.path.dirname(os.path.join(base, a.fsdb)), "simv.daidir"
    )
    kdb = os.path.join(base, kdb)
    key = os.path.realpath(kdb)
    names, stamp = [], None
    if os.path.isdir(kdb):
        names = sorted(
            n for n in os.listdir(kdb) if n.startswith("kdb") or n.endswith(".kdb")
        )
        stamp = _kdb_stamp(kdb, names)
    if (
        names
        and stamp is not None
        and _KDB.get("dir") == key
        and _KDB.get("stamp") == stamp
    ):
        return
    _KDB.clear()
    ok = bool(names) and bool(npisys.load_design([sys.argv[0], "-dbdir", kdb]))
    if not ok:
        raise QError(EXIT_NO_DEP, "KDB not available at %s (compile with -kdb -lca)" % kdb)
    _KDB.update(dir=key, stamp=stamp)


def stmt_rows(stmts):
    """DrvLoadStmt list -> [kind, file:line, statement, signals]."""
    rows = []
    for d in stmts:
        utype, utext, uloc = hdl_info(d.get_use_hdl())
        if utype in _SKIP_DRV:
            continue
        if utype == "npiPort":
            kind = "port"
        elif d.get_num_sig_use() == 0:
            kind = "ctrl"
        else:
            kind = "data"
        names = [
            hdl_info(h)[1]
            for h in d.get_sig_hdl_list()
            if hdl_info(h)[0] != "npiConstant"
        ]
        rows.append([kind, uloc, utext, ",".join(names)])
    return rows


NO_DRV_HINT = (
    "no driver statements for %s in KDB. If it is an interface/TB "
    "signal wired to a DUT port, query the DUT-side port instead "
    "(find it with `sigs <scope> --grep`).\n"
)


def _cwd():
    """The caller's cwd (R5 makes file:line relative to it)."""
    return os.environ.get("FSDBQ_CWD", os.getcwd())


def _rel_rows(rows):
    """stmt_rows rows with file:line relative to the caller's cwd."""
    return [[r[0], rel_loc(r[1], _cwd())] + list(r[2:]) for r in rows]


def _stmt_cmd(f, a, trace, last, hint):
    """drivers / loads of one or more SIGs; several add a leading signal column."""
    for n in a.sigs:
        reject_obj(open_sig(f, n))
    load_kdb(a)
    rows = []
    for n in a.sigs:
        rs = _rel_rows(stmt_rows(trace(n)))
        if not rs and hint:
            core.note((NO_DRV_HINT % n).strip())
        rows += [([n] if len(a.sigs) > 1 else []) + r for r in rs]
    head = (["signal"] if len(a.sigs) > 1 else []) + ["kind", "file:line", "statement", last]
    emit(head, rows, a.max)


def cmd_drivers(f, clk, a):
    _stmt_cmd(f, a, lang.trace_driver2, "reads", True)


def cmd_loads(f, clk, a):
    _stmt_cmd(f, a, lang.trace_load2, "drives", False)


_IDX = re.compile(r"^(.*?)\[(.+)\]$")
_IDENT = re.compile(r"[A-Za-z_]\w*(?:\[\d+(?::\d+)?\])?")


def _split_idx(text):
    """'a.g[3].mem[rd[1:0]]' -> ('a.g[3].mem', 'rd[1:0]'): split at the '[' that
    matches the final ']' (earlier brackets are generate-scope names)."""
    if not text.endswith("]"):
        return None
    depth = 0
    for i in range(len(text) - 1, -1, -1):
        if text[i] == "]":
            depth += 1
        elif text[i] == "[":
            depth -= 1
            if depth == 0:
                return (text[:i], text[i + 1 : -1]) if i > 0 else None
    return None


def resolve_read(f, text, t):
    """A driver's read expression -> dumped signal names to probe at t.
    `mem[rd_ptr[1:0]]` yields the element rd_ptr selects at t (every element
    if the index is unknown) plus the index signal itself."""
    if resolve_sig(f, text) is not None:
        return [text]
    m = _split_idx(text)
    if not m:
        return []
    base, idx = m
    prefix = base.rsplit(".", 1)[0]
    idx_names = ["%s.%s" % (prefix, n) for n in _IDENT.findall(idx)]
    out = [n for n in idx_names if resolve_sig(f, n) is not None]
    arr = f.sig_by_name(base)
    if arr is None or not arr.has_member():
        return out
    elems = [x.full_name() for x in arr.member_list() or []]
    if len(out) == 1 and _IDENT.fullmatch(idx):
        v = to_int(value_at(resolve_sig(f, out[0]), t))
        if v is not None and "%s[%d]" % (base, v) in elems:
            return out + ["%s[%d]" % (base, v)]
    return out + elems


def last_change(sig, t):
    vct = sig.hdl.create_vct()
    try:
        return vct.time() if vct.goto_time(t) else 0
    finally:
        vct.release()


def cmd_xtrace(f, clk, a):
    root = open_sig(f, a.sig)
    reject_obj(root)
    need_at(a)
    cs = _clk_sig(f, a)
    t = times(f, clk, a, cs).anchor
    if not has_x(value_at(root, t)):
        sys.stdout.write("no X on %s at %s\n" % (a.sig, clk.text_at(t)))
        return
    load_kdb(a)
    chain, sources, seen = [], [], set()

    def visit(name, t_probe, depth):
        """name holds X at t_probe. Look at its drivers' inputs when that
        value was produced (tc), and one tick earlier for flops."""
        seen.add(name)
        tc = last_change(resolve_sig(f, name), t_probe)
        probes = [tc] + ([tc - 1] if tc > 0 else [])
        best_loc, nxt = "", []
        stmts = stmt_rows(lang.trace_driver2(name))
        if not stmts:
            core.note((NO_DRV_HINT % name).strip())
        for kind, loc, text, reads in stmts:
            if kind == "port":
                continue
            if not best_loc and kind == "data":
                best_loc = loc
            for r in [x for x in reads.split(",") if x]:
                for rn in resolve_read(f, r, tc):
                    rs = resolve_sig(f, rn)
                    hit = next((p for p in probes if has_x(value_at(rs, p))), None)
                    if hit is not None and rn not in seen:
                        nxt.append((rn, hit, loc))
        row = [name, tc]
        if not nxt:
            sources.append(["SOURCE" if stmts else "SOURCE?"] + row + [rel_loc(best_loc, _cwd())])
        elif depth >= a.depth:
            sources.append(["SOURCE?"] + row + [rel_loc(best_loc, _cwd())])
        else:
            chain.append([depth] + row + [rel_loc(nxt[0][2], _cwd())])
            for rn, hit, _ in nxt:
                if rn not in seen:
                    visit(rn, hit, depth + 1)

    visit(a.sig, t, 0)
    anchor_comment(clk, t, a)
    rows = chain + sources
    rel = Rel(clk, a, t, cs, min([r[2] for r in rows] + [t]), t)
    emit(
        ["depth", "signal"] + rel.cols("changed") + ["file:line"],
        ([r[0], r[1]] + rel.tcells(r[2]) + [r[3]] for r in rows),
        a.max,
    )


def _split_reads(reads):
    return [x for x in reads.split(",") if x]


def _drv_info(name):
    """Driver statements of `name` -> (main data stmt or None, all data read
    texts, is_reg, ctrl read names, has_drivers, every data stmt). The main
    statement is the first data statement with reads (else the first); the
    reads are the union over every data statement (a flop with reset + load +
    shift reads all of them); port crossings are not rows."""
    stmts = [
        r for r in stmt_rows(lang.trace_driver2(_vec_base(name))) if r[0] != "port"
    ]
    data = [r for r in stmts if r[0] == "data"]
    main = next((r for r in data if r[3]), data[0] if data else None)
    reads, ctrl = [], []
    for r in data:
        for n in _split_reads(r[3]):
            if n not in reads:
                reads.append(n)
    for r in stmts:
        if r[0] == "ctrl":
            for n in _split_reads(r[3]):
                if n not in ctrl:
                    ctrl.append(n)
    is_reg = any("<=" in r[2] for r in data)
    return main, reads, is_reg, ctrl, bool(stmts), data


LOC_CAP = 8  # line numbers listed per signal before '...(+N)'


def _locs(data, base=False):
    """Data statements -> 'f.sv:101,104,105' (lines sorted, one file named
    once); more than LOC_CAP lines end with ',...(+N)'. base: file basename."""
    pairs = sorted(
        set(
            (fn, int(ln))
            for fn, ln in (r[1].rsplit(":", 1) for r in data if ":" in r[1])
            if ln.isdigit()
        )
    )
    by_file = collections.OrderedDict()
    for fn, ln in pairs:
        by_file.setdefault(os.path.basename(fn) if base else fn, []).append(str(ln))
    parts, n = [], 0
    for fn, lns in by_file.items():
        keep = lns[: max(0, LOC_CAP - n)]
        n += len(lns)
        if keep:
            parts.append("%s:%s" % (fn, ",".join(keep)))
    out = ",".join(parts)
    if n > LOC_CAP:
        out += ",...(+%d)" % (n - LOC_CAP)
    return out


def _abs_read(f, text, name):
    """KDB prints some control reads relative to the driven signal's scope."""
    if resolve_sig(f, text) is not None or "." not in name:
        return text
    cand = "%s.%s" % (name.rsplit(".", 1)[0], text)
    return cand if resolve_sig(f, cand) is not None else text


def _vec_base(name):
    """'a.b.v[15:8]' -> 'a.b.v' (KDB is queried on the whole vector)."""
    return re.sub(r"\[\d+:\d+\]$", "", name)


def _qualify(f, via, name):
    """Port-connection expressions are relative to the instance's parent scope."""
    if resolve_sig(f, via) is not None:
        return via
    parent = name.rsplit(".", 2)[0] if name.count(".") >= 2 else ""
    scopes = [parent]
    if parent.endswith("]") and "." in parent:
        scopes.append(parent.rsplit(".", 1)[0])  # generate block is transparent
    for sc in scopes:
        cand = "%s.%s" % (sc, via) if sc else via
        if resolve_sig(f, cand) is not None:
            return cand
    return None


def _through_ports(f, name, seen):
    """A port-connected name -> the net that actually drives it (the deepest
    port crossing's source), so rows are named after real drivers."""
    while True:
        ports = [
            r for r in stmt_rows(lang.trace_driver2(_vec_base(name))) if r[0] == "port"
        ]
        via = _split_reads(ports[-1][3])[0] if ports and ports[-1][3] else None
        via = _qualify(f, via, name) if via else None
        if via is None or via == name or via in seen:
            return name
        seen.add(via)
        name = via


def _kind(is_reg, has_reads):
    if not has_reads:
        return "src"
    return "reg" if is_reg else "comb"


def _static_name(f, text):
    """Static read text -> (display name, name to trace) ; arrays as name[*]."""
    if resolve_sig(f, text) is not None:
        return text, text
    m = _split_idx(text)
    if m and f.sig_by_name(m[0]) is not None:
        return m[0] + "[*]", m[0]
    return None, None


def walk_upstream(
    f,
    sig,
    t=None,
    max_stages=8,
    clk=None,
    clk_sig=None,
    follow=(),
    stop=(),
    radix="hex",
    budget=0,
    trunc=None,
    seen_reads=None,
):
    """Walk the KDB driver graph upstream of `sig`.
    t=None: static, breadth-first over all data reads (path).
    t given: one chain following values at/before t (timeline): per level the
    data read produced latest, a --follow signal when the level reads it, and
    ending at a --stop signal. Rows are dicts: stage kind signal loc stmt ctrl
    value produced inputs up (+ expected/actual/note for timeline).
    budget (0 = none) caps the signals visited by path and the inputs resolved
    per timeline row; each cut appends a message line to `trunc`."""
    trunc = [] if trunc is None else trunc
    rows, seen = [], set([sig])
    if t is None:
        # 0-1 BFS: stage = minimum register count from the start (reg hop = 1,
        # comb/port hop = 0), independent of discovery order.
        info, dist, done = {}, {}, set()

        def lookup(name):
            """-> real driver net behind ports; caches its driver info."""
            thru = _through_ports(f, name, set())
            if thru not in info:
                info[thru] = _drv_info(thru)
            return thru

        def hop(name):
            return 1 if _kind(info[name][2], bool(info[name][1])) == "reg" else 0

        start = lookup(sig)
        dist[start] = hop(start)
        dq = collections.deque([(start, start)])
        while dq:
            disp, name = dq.popleft()
            if name in done:
                continue
            if budget and len(done) >= budget:
                trunc.append(
                    "... walk truncated after %d signals (raise --max or "
                    "narrow with --to/--max-stages)\n" % len(done)
                )
                break
            done.add(name)
            main, reads, is_reg, ctrl, has, data = info[name]
            if not has:
                core.note((NO_DRV_HINT % name).strip())
            kind = _kind(is_reg, bool(reads))
            stage = dist[name]
            rows.append(
                {
                    "stage": stage,
                    "kind": kind,
                    "signal": disp,
                    "loc": (_locs(data) if len(data) > 1 else main[1]) if main else "",
                    "stmt": main[2] if main else "",
                    "ctrl": ",".join(ctrl),
                    "value": "",
                    "produced": "",
                    "inputs": "",
                    "up": "",
                }
            )
            if stage >= max_stages and kind == "reg":
                continue
            for r in reads:
                d, n = _static_name(f, _abs_read(f, r, name))
                if n is None:
                    continue
                thru = lookup(n)
                if thru in done:
                    continue
                w = (
                    0 if _vec_base(thru) == _vec_base(name) else hop(thru)
                )  # X[3:0] -> X: one register
                if thru not in dist or stage + w < dist[thru]:
                    dist[thru] = stage + w
                    item = (d if thru == n else thru, thru)
                    if w:
                        dq.append(item)
                    else:
                        dq.appendleft(item)
        return rows

    name, tprobe, stage, prev = sig, t, 0, None
    while True:
        s = resolve_sig(f, name)
        tc = last_change(s, tprobe)
        val = value_at(s, tprobe)
        main, reads, is_reg, ctrl, has, data = _drv_info(name)
        if not has:
            core.note((NO_DRV_HINT % name).strip())
        text = main[2] if main else ""
        locs = _locs([r for r in data if r[3]] or data)
        kind = _kind(is_reg, bool(reads))
        tin = (tc - 1 if tc > 0 else tc) if kind == "reg" else tc
        if kind == "reg" and not (prev and _vec_base(prev) == _vec_base(name)):
            stage += 1  # X[3:0] then X is one register, counted once
        ins, cand, ups = [], {}, []
        sel = [] if reads else [_vec_base(_abs_read(f, r, name)) for r in ctrl]
        cut = False
        for r in (
            reads if reads else sel
        ):  # constant-only: selector values shown, chain ends
            r = _abs_read(f, r, name)  # part-selects ('s1_data[11:0]') come unqualified
            m = None if resolve_sig(f, r) is not None else _split_idx(r)
            names = resolve_read(f, r, tin)
            if not names and m and resolve_sig(f, m[0]) is not None:
                names = [m[0]]  # array dumped as one flat signal
            if budget and len(ins) + len(names) > budget:
                names, cut = names[: budget - len(ins)], True
            for rn in names:
                rs = resolve_sig(f, rn)
                rv = value_at(rs, tin)
                ins.append("%s=%s" % (rn, fmt_val(rv, radix)))
                pr = last_change(rs, tin)
                cand[rn] = pr
                if m and not rn.startswith(m[0] + "["):
                    continue  # array index: shown, but the element is the data
                if rn not in seen and reads:
                    ups.append((rn, pr, rv))
            if cut:
                trunc.append(
                    "... inputs of %s truncated after %d signals (raise --max)\n"
                    % (name, len(ins))
                )
                break
        up, up_prod = None, -1
        if ups:  # the unique read equal to this row's value, else the latest produced
            eq = [u for u in ups if u[2] == val]
            if len(eq) == 1:
                pick = eq[0]
            else:
                top = max(u[1] for u in ups)
                tied = [u for u in ups if u[1] == top]
                pick = next((u for u in tied if u[2] == val), tied[0])
            up, up_prod = pick[0], pick[1]
        ctrl_c = {}
        for r in ctrl:
            for rn in resolve_read(f, r, tin):
                ctrl_c[rn] = rn
        note = []
        exp = {"reg": 1, "comb": 0}.get(kind, "-")
        act = "-"
        if up is not None:
            act = len(rising_edges(clk_sig, up_prod + 1, tc)) if tc > up_prod else 0
            if kind == "reg" and act - 1 > 0:
                note.append("held %d" % (act - 1))
        if has_x(val):
            note.append("x")
        if not has:
            note.append("no-driver")
        rows.append(
            {
                "stage": stage,
                "kind": kind,
                "signal": name,
                "loc": main[1] if main else "",
                "stmt": text,
                "ctrl": ",".join(ctrl),
                "value": fmt_val(val, radix),
                "produced": tc,
                "inputs": ",".join(ins) or "-",
                "up": up or "",
                "expected": exp,
                "actual": act,
                "note": ",".join(note),
                "locs": locs,
            }
        )
        if name in stop or kind == "src" or stage >= max_stages:
            break
        if seen_reads is not None:  # every name a stage could follow (--follow note)
            seen_reads.update(cand)
            seen_reads.update(ctrl_c)
        nxt = next((x for x in follow if x in cand or x in ctrl_c), None) or up
        if nxt is None or nxt in seen:
            break
        seen.add(nxt)
        prev, name, tprobe = name, _through_ports(f, nxt, seen), tin
    return rows


def _budget(a):
    """Signals a walk may visit (path) or resolve per row (timeline)."""
    return 4 * a.max if a.max else 0


def cmd_path(f, clk, a):
    reject_obj(open_sig(f, a.sig))
    load_kdb(a)
    trunc = []
    rows = walk_upstream(f, a.sig, None, a.max_stages, budget=_budget(a), trunc=trunc)
    emit(
        ["stage", "kind", "signal", "file:line", "statement", "ctrl"],
        [
            [r["stage"], r["kind"], r["signal"], rel_loc(r["loc"], _cwd()), r["stmt"], r["ctrl"]]
            for r in rows
        ],
        a.max,
    )
    for ln in trunc:
        sys.stdout.write(ln)
    if a.to:
        hit = [r["stage"] for r in rows if r["signal"] == a.to]
        if hit:
            sys.stdout.write("total register stages to %s: %d\n" % (a.to, min(hit)))
        else:
            sys.stdout.write("%s not reached within %d stages\n" % (a.to, a.max_stages))


def cmd_timeline(f, clk, a):
    reject_obj(open_sig(f, a.sig))
    need_at(a)
    need_clk(a)
    clk_sig = open_sig(f, a.clk)
    for n in (a.follow or []) + (a.stop or []):
        open_sig(f, n)
    t = times(f, clk, a, clk_sig).anchor
    fsdb_comment(f, clk, os.path.join(_cwd(), a.fsdb))
    anchor_comment(clk, t, a, " period %s" % clk.fmt(_clock_period(f, clk_sig)))
    seen_reads = set()
    load_kdb(a)
    trunc = []
    rows = walk_upstream(
        f,
        a.sig,
        t,
        a.max_stages,
        clk,
        clk_sig,
        a.follow or [],
        a.stop or [],
        a.radix,
        budget=_budget(a),
        trunc=trunc,
        seen_reads=seen_reads,
    )
    for x in a.follow or []:
        if x not in seen_reads:
            core.note("--follow %s: no stage of this chain reads it" % x)
    prods = [r["produced"] for r in rows if r["produced"] != ""]
    rel = Rel(clk, a, t, clk_sig, min(prods + [t]), max(prods + [t]))
    emit(
        ["stage", "kind", "signal", "value", "produced"]
        + (["produced_rel"] if rel.on else [])
        + ["inputs@produce", "expected_cyc", "actual_cyc", "loc", "note"],
        [
            [
                r["stage"],
                r["kind"],
                r["signal"],
                r["value"],
            ]
            + rel.tcells(r["produced"] if r["produced"] != "" else None)
            + [
                r["inputs"],
                r["expected"],
                r["actual"],
                rel_loc(r["locs"], _cwd()),
                r["note"],
            ]
            for r in rows
        ],
        a.max,
    )
    for ln in trunc:
        sys.stdout.write(ln)


def _window_reads(f, text):
    """A read expression -> dumped names whose changes a window shows:
    the signal itself, or for `mem[idx]` the index signal(s) and every
    element (a flat-dumped array as one signal)."""
    if resolve_sig(f, text) is not None:
        return [text]
    m = _split_idx(text)
    if not m:
        return []
    base, idx = m
    prefix = base.rsplit(".", 1)[0]
    out = [
        n
        for n in ("%s.%s" % (prefix, x) for x in _IDENT.findall(idx))
        if resolve_sig(f, n) is not None
    ]
    arr = f.sig_by_name(base)
    if arr is None:
        return out
    if arr.has_member():
        return out + [x.full_name() for x in arr.member_list() or []]
    return out + [base]


def cmd_fanin(f, clk, a):
    """SIG and the signals its driver statements read (one level), every
    change in the window, merged in time order (drivers before SIG)."""
    target = open_sig(f, a.sig)
    reject_obj(target)
    cs = _clk_sig(f, a)
    anchor, b, e = times(f, clk, a, cs)
    rel = _window_rel(f, clk, a, anchor, cs, b, e)
    load_kdb(a)
    net = _through_ports(f, a.sig, set())
    stmts = [r for r in stmt_rows(lang.trace_driver2(_vec_base(net))) if r[0] != "port"]
    if not stmts:
        core.note((NO_DRV_HINT % net).strip())
    own = set([_vec_base(a.sig), _vec_base(net)])
    drv = collections.OrderedDict()  # name -> {"roles": [...], "rows": [...]}
    budget, cut = _budget(a), False
    for r in stmts:
        for text in _split_reads(r[3]):
            for n in _window_reads(f, _abs_read(f, text, net)):
                if _vec_base(n) in own:
                    continue  # a self-read: its changes are the target rows
                if n not in drv:
                    if budget and len(drv) >= budget:
                        cut = True
                        continue
                    drv[n] = {"roles": [], "rows": []}
                if r[0] not in drv[n]["roles"]:
                    drv[n]["roles"].append(r[0])
                drv[n]["rows"].append(r)
    data = [r for r in stmts if r[0] == "data"]
    sigs = [
        (n, ",".join(sorted(d["roles"])), _locs(d["rows"]), 0) for n, d in drv.items()
    ]
    sigs.append((a.sig, "target", _locs(data or stmts), 1))
    rows = []
    for i, (n, role, loc, last) in enumerate(sigs):
        s = target if last else resolve_sig(f, n)
        for t, v in iter_changes(s, b, e):
            rows.append(
                (
                    (t, last, i),
                    rel.tcells(t) + [n, fmt_val(v, a.radix), role, rel_loc(loc, _cwd())],
                )
            )
    rows.sort(key=lambda x: x[0])
    emit(
        rel.cols("time") + ["signal", "value", "role", "file:line"],
        [r for _, r in rows],
        a.max,
        none_in(b, e, clk),
    )
    if net != a.sig:
        sys.stdout.write("via port: %s is driven by %s\n" % (a.sig, net))
    if cut:
        sys.stdout.write(
            "... drivers of %s truncated after %d signals (raise --max)\n"
            % (net, len(drv))
        )


# ---------------------------------------------------------------- main

# ---------------------------------------------------------------- errors

# log times: bare numbers are ps; $timeformat stamps carry a unit and decimals
_T = r"(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)?"
_RE_UVM = re.compile(
    r"^(?:#\s*)?(UVM_ERROR|UVM_FATAL) (?:(\S+)\((\d+)\) )?@\s*"
    + _T
    + r"\s*: (\S+) \[([^\]]+)\] ?(.*)$"
)
_RE_UVM_ANY = re.compile(r"^(?:#\s*)?UVM_(ERROR|FATAL)\b")
_RE_UVM_SUMMARY = re.compile(r"^(?:#\s*)?UVM_(ERROR|FATAL)\s*:\s*\d+\s*$")
_RE_IDENT = re.compile(r"(?<![\w.$])[A-Za-z_]\w*(?![\w(])")
_SV_WORDS = frozenset(
    """iff throughout within intersect first_match and or not
    if else posedge negedge disable inside dist""".split()
)
_RE_HIER = re.compile(r"\b[A-Za-z_]\w*(?:\.\w+)+")
_RE_SVA = re.compile(
    r'^"(\S+)", (\d+): (\S+): started at ' + _T + r" failed at " + _T + r"\s*$"
)
_RE_OFF = re.compile(r"^\s*Offending '(.*)'\s*$")
# a virtual-interface handle in checker source: vif.x, m_vif.x, cfg.vif.cb.x
_RE_VIF = re.compile(r"\b\w*vif((?:\.\w+)+)")
_RE_KV = re.compile(r"(\w+)=(\S+)")


def _tb_names(a):
    """(vif scope + '.', dut instance) from --tb/--vif/--dut."""
    tb = getattr(a, "tb", None) or "tb_top"
    vif = getattr(a, "vif", None) or tb + ".vif"
    dut = getattr(a, "dut", None) or tb + ".dut"
    return vif + ".", dut


def _vif_members(chain):
    """'.cb.out_data' -> ['cb.out_data', 'out_data'] (clocking block or not)."""
    parts = chain.strip(".").split(".")
    out = [".".join(parts)]
    if len(parts) > 1:
        out.append(parts[-1])
    return out


def _log_fs(num, unit):
    """Log time stamp -> femtoseconds (no unit: ps, VCS's default print)."""
    return int(round(float(num) * _UNIT_FS[unit or "ps"]))


def _log_text(fs, clk):
    """Femtoseconds -> '245000ps': in the FSDB's unit, or ps without an FSDB."""
    if clk is not None:
        return clk.fmt(int(round(fs / clk.unit_fs)))
    return fmt_fs(fs)


def _log_time(fs, clk):
    """Femtoseconds -> FSDB ticks, or ps (int when whole) without an FSDB."""
    if clk is not None:
        return int(round(fs / clk.unit_fs))
    return fs // 1000 if fs % 1000 == 0 else fs / 1000.0


def parse_log(lines, clk=None, unparsed=None):
    """run.log lines -> list of error dicts (UVM_ERROR/UVM_FATAL/SVA); "time"
    is in FSDB ticks (ps without clk), "fs" in femtoseconds. The UVM_ERROR
    [SVA] line the simulator prints right after an SVA failure is not a
    separate row; its message becomes the SVA row's message. UVM_ERROR /
    UVM_FATAL lines that match no format are appended to `unparsed`."""
    errs = []
    i = 0
    while i < len(lines):
        ln = lines[i].rstrip("\n")
        m = _RE_SVA.match(ln)
        if m:
            off = ""
            if i + 1 < len(lines):
                mo = _RE_OFF.match(lines[i + 1].rstrip("\n"))
                if mo:
                    off = mo.group(1)
                    i += 1
            fail = _log_fs(m.group(6), m.group(7))
            fields = ["started=%s" % _log_text(_log_fs(m.group(4), m.group(5)), clk)]
            if off:
                fields.append("offending=%s" % off)
            errs.append(
                {
                    "time": _log_time(fail, clk),
                    "fs": fail,
                    "sev": "SVA",
                    "id": m.group(3),
                    "comp": "-",
                    "file": m.group(1),
                    "line": int(m.group(2)),
                    "fields": " ".join(fields),
                    "kv": {},
                    "off": off,
                    "msg": "",
                }
            )
            if i + 1 < len(lines):
                mu = _RE_UVM.match(lines[i + 1].rstrip("\n"))
                if (
                    mu
                    and mu.group(7) == "SVA"
                    and _log_fs(mu.group(4), mu.group(5)) == fail
                ):
                    errs[-1]["msg"] = mu.group(8)
                    i += 1
            i += 1
            continue
        m = _RE_UVM.match(ln)
        if m:
            msg = m.group(8)
            kv = collections.OrderedDict()
            mn = re.search(r"#(\d+)", msg)
            if mn:
                kv["n"] = mn.group(1)
            for k, v in _RE_KV.findall(msg):
                kv[k] = v
            fs = _log_fs(m.group(4), m.group(5))
            errs.append(
                {
                    "time": _log_time(fs, clk),
                    "fs": fs,
                    "sev": m.group(1),
                    "id": m.group(7),
                    "comp": m.group(6),
                    "file": m.group(2),
                    "line": int(m.group(3)) if m.group(3) else 0,
                    "msg": msg,
                    "fields": " ".join("%s=%s" % kv_ for kv_ in kv.items()),
                    "kv": kv,
                    "off": "",
                }
            )
        elif (
            unparsed is not None
            and _RE_UVM_ANY.match(ln)
            and not _RE_UVM_SUMMARY.match(ln)
        ):
            unparsed.append(ln)
        i += 1
    return errs


def _dut_map(f, a):
    """HighConn FullName -> LowConn FullName for the ports of tb_top.dut, from
    the KDB (S1). {} when the KDB or the instance is unavailable."""
    try:
        load_kdb(a)
    except QError:
        return {}
    out = {}
    L = lang.lang_l0
    inst = L.handle_by_name(_tb_names(a)[1], None)
    if not inst:
        return out
    it = L.iterate(L.Port, inst)
    while True:
        p = L.scan(it)
        if not p:
            break
        hi = L.handle(L.HighConn, p)
        lo = L.handle(L.LowConn, p)
        if not hi or not lo:
            continue
        h, l_ = L.get_str(L.FullName, hi), L.get_str(L.FullName, lo)
        if h and l_:
            out[h] = l_
    return out


def _map_signals(f, clk, a, err, logdir):
    """[(vif_signal, fsdb_path, dut_signal, via, dut_via)] for one error."""
    _VIF, _DUT = _tb_names(a)
    found = collections.OrderedDict()  # fsdb path -> (vif name or "-", via)
    scope_only = set()  # resolved in the checker scope only

    def add(path, vif, via):
        if path not in found and resolve_sig(f, path) is not None:
            found[path] = (vif, via)

    if err["file"]:
        try:
            with open(os.path.join(logdir, err["file"])) as fh:
                sl = fh.read().split("\n")
            for ln in sl[max(0, err["line"] - 6) : err["line"]]:
                for chain in _RE_VIF.findall(ln):
                    for n in _vif_members(chain):
                        add(_VIF + n, n, "src")
        except (IOError, OSError):
            pass
    for n in _RE_HIER.findall(err["off"]):
        if n.startswith(_VIF):
            add(n, n[len(_VIF) :], "src")
        elif _RE_VIF.match(n):
            for v in _vif_members(_RE_VIF.match(n).group(1)):
                add(_VIF + v, v, "src")
        else:
            add(n, "-", "src")
    if err["sev"] == "SVA" and "." in err["id"]:
        # unqualified names resolve in the assertion scope, then in the
        # instance the checker is bound into
        ascope = err["id"].rsplit(".", 1)[0]
        parent = ascope.rsplit(".", 1)[0] if "." in ascope else None
        rest = _RE_HIER.sub(" ", err["off"])
        for n in _RE_IDENT.findall(rest):
            if n in _SV_WORDS:
                continue
            ppath = "%s.%s" % (parent, n) if parent else None
            if ppath and resolve_sig(f, ppath) is not None:
                add(ppath, "-", "src")
            elif resolve_sig(f, "%s.%s" % (ascope, n)) is not None:
                add("%s.%s" % (ascope, n), "-", "src")
                scope_only.add("%s.%s" % (ascope, n))
    for k in err["kv"]:
        add(_VIF + k, k, "name")
    got = err["kv"].get("got")
    if got and re.match(r"^[0-9a-fA-F]+$", got):
        want = int(got, 16)
        t = int(round(err["fs"] / clk.unit_fs)) - 1
        vsc = f.scope_by_name(_VIF[:-1])
        for s in scope_sigs(f, vsc, 0) if vsc is not None else []:
            if s.hdl.range_size() <= 1 or s.name in found:
                continue
            v = to_int(value_at(s, max(t, 0)))
            if v is not None and v == want:
                found[s.name] = (s.name[len(_VIF) :], "value")
    dmap = _dut_map(f, a)
    rows = []
    for path, (vif, via) in found.items():
        dut, dvia = dmap.get(path), "kdb"
        if dut is None:
            dut, dvia = None, "name"
            if path in scope_only:
                dut = None
            elif path.startswith(_DUT + "."):
                dut = path
            elif vif != "-":
                dut = _DUT + "." + vif
            if dut is None or resolve_sig(f, dut) is None:
                dut, dvia = "-", "-"
        rows.append((vif, path, dut, via, dvia))
    return rows


def cmd_errors(f, clk, a):
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    log = os.path.join(base, a.log)
    if not os.path.isfile(log):
        raise QError(EXIT_USAGE, "no such log: %s" % log)
    unparsed = []
    with open(log, errors="replace") as fh:
        errs = parse_log(fh.readlines(), clk, unparsed)
    w = sys.stdout.write
    if f is not None:
        fsdb_comment(f, clk, os.path.join(base, a.fsdb))
    if clk is None:
        core.note("no FSDB, log times assumed in ps")
    if unparsed:
        core.note(
            "%d UVM_ERROR/FATAL lines not parsed (first: %s)"
            % (len(unparsed), unparsed[0].strip())
        )

    def show(e):
        """R1: in the FSDB's unit, or (no FSDB) the log's stamp in ps/fs."""
        return clk.fmt(e["time"]) if clk is not None else fmt_fs(e["fs"])

    emit(
        ["row", "time", "sev", "id", "component", "checker", "fields", "message"],
        (
            [
                n,
                show(e),
                e["sev"],
                e["id"],
                e["comp"],
                "%s:%d" % (e["file"], e["line"]) if e["file"] else "-",
                e["fields"],
                e["msg"],
            ]
            for n, e in enumerate(errs[: a.first], 1)
        ),
        0,
    )
    w("\n")
    ids = collections.OrderedDict()
    for e in errs:
        ids.setdefault(e["id"], []).append(e)
    emit(
        ["id", "count", "first", "last"],
        (
            [k, len(es), show(min(es, key=lambda x: x["fs"])), show(max(es, key=lambda x: x["fs"]))]
            for k, es in ids.items()
        ),
        0,
    )
    w("\n")
    rows = _map_signals(f, clk, a, errs[0], os.path.dirname(log)) if f is not None and errs else []
    emit(["vif_signal", "fsdb_path", "dut_signal", "via", "dut_via"], rows, 0)


# ---------------------------------------------------------------- rc (moved to fsdbrc)


def _clock_period(f, clk_sig):
    """Ticks between two rising edges of the clock (first ones in the dump)."""
    b0, e0 = f.min_time(), f.max_time()
    span = 1000
    while True:
        edges = rising_edges(clk_sig, b0, min(e0, b0 + span))
        if len(edges) >= 2:
            return edges[1] - edges[0]
        if b0 + span >= e0:
            return 1
        span *= 10


# Cancelling a --serve command: SIGUSR1 raises _Cancelled at the next bytecode,
# except inside `with _NoCancel()`, where it waits for the block to end, so an
# FSDB handle is never left half-registered.
_CANCEL = {"armed": False, "hold": 0, "pending": False}


class _Cancelled(BaseException):
    """The client hung up mid-command (SIGUSR1 from the watcher thread)."""


def _cancel(signum, frame):
    if not _CANCEL["armed"]:
        return
    if _CANCEL["hold"]:
        _CANCEL["pending"] = True
        return
    _CANCEL["armed"] = False
    raise _Cancelled()


class _NoCancel(object):
    def __enter__(self):
        _CANCEL["hold"] += 1

    def __exit__(self, typ, val, tb):
        _CANCEL["hold"] -= 1
        if (
            not _CANCEL["hold"]
            and _CANCEL["pending"]
            and _CANCEL["armed"]
            and typ is None
        ):
            _CANCEL["pending"] = False
            _CANCEL["armed"] = False
            raise _Cancelled()


class Session(object):
    """npisys and the FSDBs it has open. A plain fsdbq call uses one for a
    single command; --serve keeps one, so the NPI license, the open FSDBs and
    the loaded KDB (_KDB) carry over from one command to the next (covq
    commands run in it too, see _run_covq)."""

    MAX_FSDB = 4

    def __init__(self):
        self.up = False
        self.fsdbs = collections.OrderedDict()  # path -> (stamp, handle)

    def start(self):
        if not self.up:
            self.up = bool(npisys.init([sys.argv[0]]))
        return self.up

    @staticmethod
    def _stamp(path):
        try:
            st = os.stat(path)
        except OSError:
            return None
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime, st.st_ctime)

    def fsdb(self, path):
        """waveform.open(path), reusing the open handle while the file is
        unchanged (a running simulation keeps growing it). Handles of FSDBs
        deleted or rewritten since are closed: they would pin the disk space."""
        with _NoCancel():
            for p, (stamp, f) in list(self.fsdbs.items()):
                if self._stamp(p) != stamp:
                    del self.fsdbs[p]
                    waveform.close(f)
            hit = self.fsdbs.pop(path, None)
            if hit is not None:
                self.fsdbs[path] = hit
                return hit[1]
            stamp = self._stamp(path)
            f = waveform.open(path)
            if f is not None:
                self.fsdbs[path] = (stamp, f)
                while len(self.fsdbs) > self.MAX_FSDB:
                    waveform.close(self.fsdbs.popitem(last=False)[1][1])
            return f

    def stop(self):
        for _, f in self.fsdbs.values():
            waveform.close(f)
        self.fsdbs.clear()
        _KDB.clear()
        _OBJ.clear()
        if self.up:
            npisys.end()
            self.up = False


CMDS = {
    "info": cmd_info,
    "scopes": cmd_scopes,
    "sigs": cmd_sigs,
    "value": cmd_value,
    "changes": cmd_changes,
    "sample": cmd_sample,
    "find": cmd_find,
    "xscan": cmd_xscan,
    "last-activity": cmd_last_activity,
    "hs": cmd_hs,
    "objs": cmd_objs,
    "drivers": cmd_drivers,
    "loads": cmd_loads,
    "fanin": cmd_fanin,
    "xtrace": cmd_xtrace,
    "path": cmd_path,
    "timeline": cmd_timeline,
    "errors": cmd_errors,
}


def main(argv, sess):
    """Run one command; return its exit code. stdout is buffered and written
    only when the command succeeds ('# note:'/'#' lines first); a QError
    writes the spec 7.2 block to stderr and nothing to stdout; any other
    exception is one 'internal error' line, exit 4 (FSDBQ_DEBUG=1: traceback).
    SystemExit (argparse -h, rc's own exits) keeps what was printed."""
    _OBJ_DOWN.clear()
    core.reset_head()
    real = sys.stdout
    buf = sys.stdout = io.StringIO()
    prog = prog_name()

    def flush():
        """Write the buffered result. A reader that went away (| head, | true)
        is not an error of the command; any other write failure is."""
        try:
            real.write(core.head_text() + buf.getvalue())
            real.flush()
        except (BrokenPipeError, IOError, OSError) as ex:
            if getattr(ex, "errno", None) != errno.EPIPE:
                raise
            _drop_stdout(real)

    try:
        try:
            rc = _run(argv, sess)
        finally:
            sys.stdout = real
    except QError as ex:
        sys.stderr.write(core.format_error(ex, argv, prog) + core.notes_text())
        sys.stderr.flush()
        return ex.code
    except SystemExit as ex:
        return _internal(argv, flush) or exit_code(ex)
    except Exception as ex:  # noqa: BLE001 -- one line instead of a traceback
        return _report_internal(argv, ex)
    return _internal(argv, flush) or rc


def _report_internal(argv, ex):
    if os.environ.get("FSDBQ_DEBUG") == "1":
        traceback.print_exc()
    sys.stderr.write(core.format_internal(argv, ex))
    sys.stderr.flush()
    return EXIT_ENV


def _internal(argv, step):
    """step(); 0, or EXIT_ENV after the internal-error line when it raises."""
    try:
        step()
    except Exception as ex:  # noqa: BLE001 -- e.g. UnicodeEncodeError on a log message
        return _report_internal(argv, ex)
    return 0


def _drop_stdout(stream):
    """The reader of stream is gone: point fd 1 at /dev/null so the final
    flushes at exit do not fail again."""
    try:
        fd = stream.fileno()
        os.dup2(os.open(os.devnull, os.O_WRONLY), fd)
    except (OSError, ValueError, AttributeError):
        pass


def prog_name():
    """How the caller ran fsdbq (try: lines start with it)."""
    return os.environ.get("FSDBQ_PROG") or "fsdbq"


def fsdbrc_prog():
    """fsdbrc as the caller would type it: beside fsdbq in a flat tool
    directory, in ../fsdb-rc in the skills (beside fsdbq when neither exists)."""
    d = os.path.dirname(prog_name())
    if not d:
        return "fsdbrc"
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    for cand in (os.path.join(d, "fsdbrc"), os.path.normpath(os.path.join(d, "..", "fsdb-rc", "fsdbrc"))):
        if os.path.isfile(os.path.join(base, os.path.expanduser(cand))):
            return cand
    return os.path.join(d, "fsdbrc")


def _run(argv, sess):
    a = core.parse_argv(argv, description=__doc__)
    if not getattr(a, "cmd", None):
        core.build_parser(__doc__).print_help()
        return 1
    if os.environ.get("FSDBQ_FAULT") == "internal":  # test hook: the internal-error path
        raise RuntimeError("fault injected")
    if a.cmd == "rc":  # removed: say what fsdbrc command does the same (spec 9.5)
        raise core.rc_migration(argv, prog_name(), fsdbrc_prog())
    fn = CMDS[a.cmd]
    for opt in core.ignored(a):
        core.note("%s ignores %s" % (a.cmd, opt))
    base = os.environ.get("FSDBQ_CWD", os.getcwd())
    if getattr(a, "log_tool", False):
        # log tool: the FSDB is optional
        given = a.fsdb
        cand = a.fsdb or os.path.join(os.path.dirname(a.log), "novas.fsdb")
        a.fsdb = cand
        f = None
        if os.path.isfile(os.path.join(base, cand)):
            if not sess.start():
                raise QError(EXIT_ENV, "cannot start NPI (license or VERDI_HOME?)")
            f = sess.fsdb(os.path.join(base, cand))
            if f is None:
                core.note("cannot open FSDB %s; signal block left empty" % cand)
        elif given:
            raise QError(EXIT_USAGE, "no such FSDB: %s" % given)
        try:
            fn(f, Clock(f.scale_unit()) if f is not None else None, a)
        except ObjUnavailable as ex:
            die_obj_unavailable(ex)
        return 0
    path = os.path.join(base, a.fsdb)
    if not os.path.isfile(path):
        raise QError(EXIT_USAGE, "no such FSDB: %s" % path)
    if not sess.start():
        raise QError(EXIT_ENV, "cannot start NPI (license or VERDI_HOME?)")
    f = sess.fsdb(path)
    if f is None:
        raise QError(EXIT_ENV, "cannot open FSDB: %s" % path)
    try:
        fn(f, Clock(f.scale_unit()), a)
    except ObjUnavailable as ex:  # objs, or a field already resolved
        die_obj_unavailable(ex)
    return 0


def exit_code(ex):
    """SystemExit -> process exit code; a message goes to stderr as code 1."""
    if isinstance(ex.code, str):
        sys.stderr.write(ex.code + "\n")
        return 1
    return ex.code or 0


# ---------------------------------------------------------------- --serve


class _Shutdown(BaseException):
    """SIGTERM/SIGHUP to the server: finish nothing, release the license."""


def _shutdown(signum, frame):
    raise _Shutdown()


def _recv_request(conn):
    """One JSON line plus the client's stdout/stderr fds (SCM_RIGHTS)."""
    import array
    import json
    import socket

    data, fds = b"", []
    isz = array.array("i").itemsize
    while not data.endswith(b"\n"):
        msg, anc, _, _ = conn.recvmsg(65536, socket.CMSG_LEN(4 * isz))
        for lvl, typ, cd in anc:
            if lvl == socket.SOL_SOCKET and typ == socket.SCM_RIGHTS:
                fa = array.array("i")
                fa.frombytes(cd[: len(cd) - len(cd) % isz])
                fds.extend(fa)
        if not msg:
            break
        data += msg
    if not data.endswith(b"\n"):
        for fd in fds:
            os.close(fd)
        return None, []
    try:
        return json.loads(data.decode("utf-8")), fds
    except ValueError:
        return None, fds


def _send(conn, obj):
    import json

    try:
        conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))
    except OSError:
        pass


_COVQ = {}  # covq.py path -> ((mtime_ns, size), module)


def _covq_module(path):
    """covq.py at path, loaded on first use and again after it changes: a
    covq update needs no restart (an fsdb_tool.py update restarts the server)."""
    import importlib.util

    st = os.stat(path)
    stamp = (st.st_mtime_ns, st.st_size)
    hit = _COVQ.get(path)
    if hit is not None and hit[0] == stamp:
        return hit[1]
    spec = importlib.util.spec_from_file_location("covq_served", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    _COVQ[path] = (stamp, mod)
    return mod


def _run_covq(req):
    """One covq command in this server's NPI session: the license is already
    checked out, the vdb is opened and closed per command (covq changes the
    test handles it reads). Exit codes and output as a direct covq run."""
    if cov is None:
        sys.stderr.write("covq: pynpi cov is not available in this Verdi\n")
        return EXIT_NO_DEP
    mod = _covq_module(req["covq"])
    mod._npi = (cov, npisys)
    try:
        return mod.run(req["argv"], guard=_NoCancel)
    except SystemExit as ex:  # die(), argparse
        return exit_code(ex)
    except Exception:  # noqa: BLE001 -- as a direct run: the traceback, exit 1
        traceback.print_exc()
        return 1


def _run_request(conn, sess, req, fds):
    """Run one command with the client's fds as stdout/stderr; the reply is
    its exit code. The watcher cancels the command if the client hangs up."""
    import select
    import signal
    import socket
    import threading

    for k in [k for k in os.environ if k.startswith(("FSDBQ_", "COVQ_"))]:
        del os.environ[k]
    os.environ.update(req.get("env") or {})
    os.environ["FSDBQ_CWD"] = req["cwd"]
    covq = req.get("tool") == "covq"
    if covq:
        os.environ["COVQ_CWD"] = req["cwd"]
    out = os.fdopen(fds[0], "w")
    err = os.fdopen(fds[1], "w")
    keep = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err
    done = threading.Event()
    wake_r, wake_w = os.pipe()  # ends the watcher as soon as the command ends

    def watch():
        if conn in select.select([conn, wake_r], [], [])[0] and not done.is_set():
            try:
                gone = conn.recv(1, socket.MSG_PEEK) == b""
            except OSError:
                gone = True
            if gone and not done.is_set():
                os.kill(os.getpid(), signal.SIGUSR1)

    w = threading.Thread(target=watch)
    w.daemon = True
    rc = 1
    try:
        try:
            # armed before the watcher starts: a client already gone cancels at once
            _CANCEL.update(armed=True, hold=0, pending=False)
            w.start()
            rc = _run_covq(req) if covq else main(req["argv"], sess)
        finally:
            _CANCEL["armed"] = False
    except SystemExit as ex:
        rc = exit_code(ex)
    except _Cancelled:
        rc = 128 + signal.SIGTERM
    except Exception as ex:  # main() catches these; a failure in main itself
        sys.stderr.write(core.format_internal(req.get("argv") or [], ex))
        rc = EXIT_ENV
    finally:
        done.set()
        for fh in (out, err):
            try:
                fh.flush()
            except (IOError, OSError):
                pass
        sys.stdout, sys.stderr = keep
        for fh in (out, err):
            try:
                fh.close()
            except (IOError, OSError):
                pass
        os.write(wake_w, b"x")
        if w.ident is not None:
            w.join()
        os.close(wake_r)
        os.close(wake_w)
    return rc


def serve(sock_path, idle, stamp):
    """Answer fsdbq_client.py requests (fsdbq and covq commands) on the Unix
    socket sock_path, one at a time, until idle seconds pass without a run request,
    a stop request, a client of another fsdb_tool.py version (stamp), or SIGTERM/SIGHUP."""
    import fcntl
    import select
    import signal
    import socket
    import time

    sess = Session()
    if not sess.start():
        sys.stderr.write("npisys.init failed (license or VERDI_HOME?)\n")
        return EXIT_ENV
    signal.signal(signal.SIGUSR1, _cancel)
    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGHUP, _shutdown)
    # Binding and unlinking happen under this lock, and only a socket nobody
    # answers on is replaced: a server that started late (slow license) never
    # takes over a live one, and an exiting server never removes its successor.
    bind_lock = open(sock_path + ".bind", "a")
    fcntl.flock(bind_lock, fcntl.LOCK_EX)
    try:
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            probe.connect(sock_path)
            live = True
        except OSError:
            live = False
        finally:
            probe.close()
        if live:
            sys.stderr.write(
                "fsdbq server %d: another one is up on %s\n" % (os.getpid(), sock_path)
            )
            sess.stop()
            return 0
        try:
            os.unlink(sock_path)
        except OSError:
            pass
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(sock_path)
        os.chmod(sock_path, 0o600)
        srv.listen(16)
        mine = os.stat(sock_path).st_ino
    finally:
        fcntl.flock(bind_lock, fcntl.LOCK_UN)
    born = last = time.time()  # last: end of the last command; status/stop do not count
    sys.stderr.write("fsdbq server %d up on %s\n" % (os.getpid(), sock_path))
    sys.stderr.flush()
    try:
        while True:
            left = last + idle - time.time()
            if left <= 0 or not select.select([srv], [], [], left)[0]:
                break
            conn, _ = srv.accept()
            try:
                req, fds = _recv_request(conn)
                op = req and req.get("op")
                if op == "run" and req.get("stamp") != stamp:
                    _send(conn, {"restart": 1})
                    break
                if op == "run" and len(fds) >= 2:
                    _send(conn, {"ack": 1})
                    _send(conn, {"rc": _run_request(conn, sess, req, fds)})
                    fds = fds[2:]
                    last = time.time()
                elif op == "status":
                    now = time.time()
                    _send(
                        conn,
                        {
                            "pid": os.getpid(),
                            "up_s": int(now - born),
                            "idle_s": idle,
                            "quiet_s": int(now - last),
                            "fsdbs": list(sess.fsdbs),
                            "kdb": _KDB.get("dir"),
                        },
                    )
                elif op == "stop":
                    _send(conn, {"pid": os.getpid()})
                    break
                for fd in fds:
                    os.close(fd)
            finally:
                conn.close()
    except _Shutdown:
        pass
    finally:
        fcntl.flock(bind_lock, fcntl.LOCK_EX)
        srv.close()
        try:
            if os.stat(sock_path).st_ino == mine:
                os.unlink(sock_path)
        except OSError:
            pass
        fcntl.flock(bind_lock, fcntl.LOCK_UN)
        sess.stop()
        sys.stderr.write("fsdbq server %d down\n" % os.getpid())
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--serve"]:
        sp = argparse.ArgumentParser(prog="fsdb_tool.py --serve")
        sp.add_argument("sock")
        sp.add_argument("--idle", type=float, default=600)
        sp.add_argument("--stamp", default="")
        sa = sp.parse_args(sys.argv[2:])
        rc = serve(sa.sock, sa.idle, sa.stamp)
    else:
        sess = Session()
        try:
            rc = main(sys.argv[1:], sess)
        except SystemExit as ex:
            rc = exit_code(ex)
        finally:
            sys.stdout.flush()
            sess.stop()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(rc)
