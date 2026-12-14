"""RTL reverse-scan — pattern-class hits and structural survey.

Replaces scan_rtl.sh. Two modes:
  Default (scan): hits for seven classes, one per line.
  Survey: module/clock/reset/param inventories and archetype hints.

Engines (--engine=auto|slang|grep, default auto): with slang (rtlq from the
dv-tools package, found by dvtools_path), the fsm, param, uninit-q and cdc classes and the survey's EXACT
inventory come from slang's elaboration of the design (fsm, uninit-q and cdc
judged here, in vplanlib/rtl_checks.py: rtlq only reads); fallback, error and
timing (text and comments) and CDC waiver comments stay grep. auto falls back
to grep with a note on stderr when slang cannot index the sources.
"""

import os
import re
import sys

from . import rtl_checks

VALID_KINDS = ("fsm", "fallback", "param", "error", "uninit-q", "timing", "cdc")

KIND_RE = {
    "fsm": re.compile(
        r"typedef\s+enum|\bstate_d\b|\bnext_state\b|_d\s*="
    ),
    "fallback": re.compile(r"default\s*:|\bif\b"),
    "param": re.compile(r"^\s*(parameter|localparam)\b", re.MULTILINE),
    "error": re.compile(
        r"\.(ce|ue)\b|error|timeout|illegal|invalid|assert|overflow|underflow",
        re.IGNORECASE,
    ),
    "uninit-q": re.compile(r"always_ff.*rst|\w+_q\b"),
    "timing": re.compile(
        r"cycle|pulse|beat|before|after|early|late|latency"
    ),
    "cdc": re.compile(
        r"_sync\d?\b|_meta\b|_ff[12]\b|\bsync(hroniz|er)|\b2ff\b|\bgray\b|"
        r"async_fifo|\basync\b|clock\s*domain|\bcdc\b|"
        r"(//|/\*).*(cdc|false[\s_]?path|set_false_path|async_reg)\b",
        re.IGNORECASE,
    ),
}


def _strip_comments(text):
    """Strip // line comments and /* */ block comments (including multi-line)."""
    lines = text.split("\n")
    result = []
    in_block = False
    for line in lines:
        out = _strip_comments_line(line, in_block)
        result.append(out[0])
        in_block = out[1]
    return "\n".join(result)


def _strip_comments_line(line, in_block):
    result = []
    i = 0
    while i < len(line):
        if in_block:
            idx = line.find("*/", i)
            if idx == -1:
                line_chars = list(line)
                for j in range(i, len(line)):
                    line_chars[j] = " "
                line = "".join(line_chars)
                return ("".join(result), True)
            else:
                for _ in range(i, idx + 2):
                    result.append(" ")
                i = idx + 2
                in_block = False
        else:
            dbl = line.find("//", i)
            blk = line.find("/*", i)
            if dbl == -1 and blk == -1:
                result.append(line[i:])
                return ("".join(result), False)
            if dbl != -1 and (blk == -1 or dbl < blk):
                result.append(line[i:dbl])
                # Fill rest with spaces to preserve line lengths/positions
                for _ in range(dbl, len(line)):
                    result.append(" ")
                return ("".join(result), False)
            else:
                result.append(line[i:blk])
                for _ in range(blk, blk + 2):
                    result.append(" ")
                i = blk + 2
                in_block = True
    return ("".join(result), in_block)


def _detect_handshakes(text):
    """Extract identifiers that look like handshake signals."""
    handshake_terms = {"valid", "ready", "req", "ack", "grant", "last", "en", "we"}
    seen = set()
    for match in re.finditer(r"\b[A-Za-z_][A-Za-z0-9_]*\b", text):
        ident = match.group(0)
        parts = ident.split("_")
        for part in parts:
            if part.lower() in handshake_terms:
                seen.add(ident)
                break
    return sorted(seen)


def _scan_files(files, kinds):
    """Default mode: scan each file for enabled pattern classes."""
    for fpath in files:
        if not os.path.isfile(fpath):
            print("WARNING: file not found: %s" % fpath, file=sys.stderr)
            continue
        with open(fpath, "r", errors="replace") as fh:
            for lineno, line in enumerate(fh, 1):
                line = line.rstrip("\n")
                for kind in kinds:
                    if KIND_RE[kind].search(line):
                        print("%s:%d\t%s\t%s" % (fpath, lineno, kind, line))


def _survey_files(files, ix=None):
    """Survey mode: concatenate all files and extract structural info; ix
    (a slang index) supplies the modules, clocks, resets and parameters."""
    text_parts = []
    total_lines = 0
    for fpath in files:
        if not os.path.isfile(fpath):
            print("WARNING: file not found: %s" % fpath, file=sys.stderr)
            continue
        with open(fpath, "r", errors="replace") as fh:
            body = fh.read()
        text_parts.append(body)
        total_lines += body.count("\n") + (1 if body and not body.endswith("\n") else 0)
    full_text = "\n".join(text_parts)
    if not full_text:
        print("ERROR: no readable input", file=sys.stderr)
        return 1
    code = _strip_comments(full_text)

    # ── modules ──
    modules = sorted(set(
        m.group(1) for m in
        re.finditer(r"^\s*module\s+(\w+)", code, re.MULTILINE)
    ))
    module_count = len(modules)

    # ── module name reuse ──
    instances = 0
    for mod in modules:
        if len(re.findall(r"\b%s\b" % re.escape(mod), full_text)) > 1:
            instances += 1

    # ── clocks ──
    clock_list = sorted(set(
        m.group(2) for m in re.finditer(
            r"@\s*\(\s*(posedge|negedge)\s+(\w+)", code
        )
        if not re.search(r"rst|reset", m.group(2), re.I)
    ))
    clock_count = len(clock_list)

    # ── resets ──
    reset_list = sorted(set(
        m.group(0).lower() for m in
        re.finditer(r"\b\w*(?:rst|reset)\w*\b", full_text, re.I)
    ))
    reset_count = len(reset_list)

    # ── params ──
    overridable_params = len(re.findall(r"\bparameter\b", code))
    localparams = len(re.findall(r"\blocalparam\b", code))
    param_list = []
    clock_rows = []
    if ix is not None:
        rtlq = _rtlq()
        modules = sorted(set(m for m, _ in ix.instances().values()))
        module_count = len(modules)
        clock_rows = rtlq.rows_clocks(ix)
        clock_list = [c[0] for c in clock_rows]
        clock_count = len(clock_list)
        reset_list = sorted(set(x for c in clock_rows for x in c[3].split(",") if x))
        reset_count = len(reset_list)
        params = rtlq.rows_params(ix)
        param_list = ["%s = %s" % (p[0], p[1]) for p in params if p[2] == "parameter"]
        decls = lambda kind: len(set((p[3], p[0].rsplit(".", 1)[-1]) for p in params if p[2] == kind))  # noqa: E731
        overridable_params, localparams = decls("parameter"), decls("localparam")

    # ── handshake signals ──
    handshake_sigs = _detect_handshakes(code)
    handshake_count = len(handshake_sigs)

    # ── datapath hits ──
    datapath_hits = len(re.findall(
        r"\becc\b|\bcrc\b|hamming|syndrome|\bmult\b|\badder\b|round|saturat|"
        r"\bshift\w*_amt\b",
        code, re.I
    ))

    # ── includes ──
    inc_matches = re.findall(r'`include\s+"([^"]+)"', full_text)
    inc_list = sorted(set(inc_matches))
    inc_count = len(inc_list)

    # ── missing includes ──
    missing = []
    for inc in inc_list:
        found = False
        for fpath in files:
            base_dir = os.path.dirname(fpath)
            if os.path.isfile(os.path.join(base_dir, inc)):
                found = True
                break
            if os.path.isfile(os.path.join(base_dir, "..", "include", inc)):
                found = True
                break
        if not found:
            missing.append(inc)
    unresolved = len(missing)

    # ── protocols ──
    protos = "axi ace ahb apb chi tilelink wishbone avalon bedrock obi ocp".split()
    proto_list = []
    for p in protos:
        if re.search(r"(^|[^A-Za-z])%s($|[^A-Za-z])" % re.escape(p), full_text, re.I):
            proto_list.append(p)
    protocols = " ".join(proto_list) if proto_list else "(none matched)"

    # ── Report ──
    print("structure")
    print("  %-24s%s" % ("files", len(files)))
    print("  %-24s%s" % ("lines", total_lines))
    print("  %-24s%s" % ("modules", module_count))
    print("  %-24s%s" % ("module_names_reused", instances))
    print("  %-24s%s" % ("clock_domains", clock_count))
    print("  %-24s%s" % ("reset_signals", reset_count))
    print("  %-24s%s" % ("overridable_params", overridable_params))
    print("  %-24s%s" % ("localparams", localparams))
    print("  %-24s%s" % ("handshake_signals", handshake_count))
    print("  %-24s%s" % ("datapath_hits", datapath_hits))
    print("  %-24s%s" % ("unresolved_includes", unresolved))
    print("  %-24s%s" % ("protocols", protocols))
    if unresolved > 0:
        missing_str = ", ".join(missing[:6])
        print("  %-24s%s" % ("missing includes", missing_str))

    # ── EXACT targets ──
    print()
    print("EXACT targets  (%s; usable as a completeness gate)"
          % ("from slang's elaboration" if ix is not None else "from unambiguous syntax"))
    if modules:
        print("  %-24s[%s]" % ("modules", module_count))
        for m in modules:
            print("      %s" % m)
    if clock_list:
        print("  %-24s[%s]" % ("clocks", clock_count))
        for i, c in enumerate(clock_list):
            if clock_rows:
                print("      %s  (%s, %s registers)" % (c, clock_rows[i][1], clock_rows[i][2]))
            else:
                print("      %s" % c)
    if ix is not None and reset_list:
        print("  %-24s[%s]" % ("resets", reset_count))
        for r in reset_list:
            print("      %s" % r)
    if ix is not None:
        print("  %-24s[%s]" % ("parameters (overridable)", len(param_list)))
        for p in param_list:
            print("      %s" % p)

    # ── include closure ──
    if inc_list:
        print("  %-24s[%s]" % ("include closure", inc_count))
        for inc in inc_list:
            tag = "   MISSING" if inc in missing else ""
            print("      %s%s" % (inc, tag))

    # ── PARTIAL targets ──
    print()
    print("PARTIAL targets  (heuristic over identifiers -- a starting list, NOT a checklist;"
          " known to both over- and under-report)")
    if handshake_sigs:
        print("  %-24s[%s]" % ("handshake-shaped identifiers", handshake_count))
        for h in handshake_sigs:
            print("      %s" % h)

    # ── parameter names ──
    param_matches = re.findall(
        r"parameter\b[^,;)=]*[A-Za-z0-9_]+\s*=", code
    )
    param_names = sorted(set(
        re.sub(r"parameter\s+", "", m)
        .replace("=", "").strip().split()[-1]
        for m in param_matches
    ))
    if param_names:
        print("  %-24s[%s]" % ("parameters matched", len(param_names)))
        for pn in param_names:
            print("      %s" % pn)

    # ── Archetype hints ──
    print()
    print("archetype hints  (evidence only -- classify against reference/archetype-*.md"
          " with the spec in hand; absence here is not absence in the design)")
    any_hint = False
    if proto_list:
        print("  %-16s%s" % ("bus-protocol",
              "named bus family: %s" % " ".join(proto_list)))
        any_hint = True
    if clock_count >= 2:
        print("  %-16s%s" % ("cdc", "%d clocks in sensitivity lists" % clock_count))
        any_hint = True
    if datapath_hits >= 3:
        print("  %-16s%s" % ("datapath",
              "%d arithmetic/ECC/rounding tokens" % datapath_hits))
        any_hint = True
    if reset_count >= 2:
        print("  %-16s%s" % ("reset",
              "%d distinct reset-shaped signal names" % reset_count))
        any_hint = True
    if not any_hint:
        print("  (no lexical hint fired; classify from the spec)")

    return 0


# ── slang engine ──

_WAIVER_RE = re.compile(r"(//|/\*).*\b(cdc|false[\s_]?path|set_false_path|async_reg)\b", re.IGNORECASE)
_SLANG_KINDS = ("fsm", "param", "uninit-q", "cdc")
_HDL_UNIT = (".v", ".sv", ".vp", ".svp", ".vg", ".vo", ".verilog", ".vlog")


def _rtlq():
    """rtlq from the dv-tools package; ImportError saying why when it is not there."""
    from . import dvtools_path
    d = dvtools_path.find("fsdb-tool/rtlq.py")
    if d is None:
        raise ImportError(dvtools_path.why())
    if d not in sys.path:
        sys.path.insert(0, d)
    import rtlq  # noqa: E402
    return rtlq


def _grep_files(src):
    """The files grep reads for source args: plain files, the HDL files under
    a directory (symbolic links followed), the HDL file lines of a -f/-F list."""
    out, i = [], 0
    while i < len(src):
        a = src[i]
        if a in ("-f", "-F") and i + 1 < len(src):
            try:
                with open(src[i + 1], "r", errors="replace") as fh:
                    for ln in fh:
                        w = ln.split("//", 1)[0].strip()
                        if w.lower().endswith(_HDL_UNIT):
                            out.append(w)
            except (IOError, OSError):
                print("WARNING: file not found: %s" % src[i + 1], file=sys.stderr)
            i += 2
            continue
        if a in ("-y", "-v", "-top", "--top"):
            i += 2
            continue
        if a.startswith(("+", "-")):
            i += 1
            continue
        if os.path.isdir(a):
            seen = set()
            for d, subs, fs in os.walk(a, followlinks=True):
                if os.path.realpath(d) in seen:  # a link loop
                    subs[:] = []
                    continue
                seen.add(os.path.realpath(d))
                subs[:] = sorted(x for x in subs if not x.startswith("."))
                out += [os.path.join(d, f) for f in sorted(fs) if f.lower().endswith(_HDL_UNIT)]
        else:
            out.append(a)
        i += 1
    return out


def _slang_index(src):
    """(index, None) or (None, why)."""
    try:
        rtlq = _rtlq()
    except ImportError as e:
        return None, str(e)
    try:
        return rtlq.S.load_sources(src, os.getcwd()), None
    except rtlq.S.SlangUnavailable as e:
        return None, str(e)


def _group(items):
    """{loc: [texts]} in first-seen order -> [(loc, texts)]."""
    out = {}
    for loc, text in items:
        out.setdefault(loc, [])
        if text not in out[loc]:
            out[loc].append(text)
    return list(out.items())


def _names(ns, limit=3):
    return ", ".join(ns[:limit]) + (", +%d more" % (len(ns) - limit) if len(ns) > limit else "")


def _slang_hits(ix, kinds):
    """[(file:line, kind, snippet)] of the slang classes."""
    rtlq = _rtlq()
    hits = []
    if "fsm" in kinds:
        items = []
        for reg, states, reset, ntrans, closed, loc in rtl_checks.rows_fsm(rtlq, ix):
            items.append((loc, "state register %s: states %s, reset %s, %s transitions, %s" % (
                reg, states, reset, ntrans, "closed" if closed == "yes" else "not closed (writes outside the case)")))
            for frm, to, cond, tloc in rtl_checks.rows_fsm_reg(rtlq, ix, reg):
                items.append((tloc, "%s: %s -> %s%s" % (reg, frm, to, " when " + cond if cond else "")))
        hits += [(loc, "fsm", "; ".join(t)) for loc, t in _group(items) if loc]
    if "param" in kinds:
        by = {}
        for name, value, kind, loc in rtlq.rows_params(ix):
            inst, leaf = name.rsplit(".", 1)
            by.setdefault((loc, kind, leaf), []).append("%s (%s)" % (value, inst))
        for (loc, kind, leaf), vals in by.items():
            hits.append((loc, "param", "%s %s = %s" % (kind, leaf, _names(vals))))
    if "uninit-q" in kinds:
        by = {}
        for reg, clk, rst, status, loc in rtl_checks.rows_uninit(rtlq, ix):
            why = ("never assigned in the reset branch of %s" % rst if status == "not-reset"
                   else "clocked by %s, no reset event" % clk)
            by.setdefault((loc, status, why), []).append(reg)
        for (loc, status, why), regs in by.items():
            hits.append((loc, "uninit-q", "%s %s: %s" % (_names(regs), status, why)))
    if "cdc" in kinds:
        items = []
        for sig, a, b, loc, sync in rtl_checks.rows_cdc(rtlq, ix):
            items.append((loc, "%s crosses %s -> %s, %s" % (
                sig, a, b, "2-flop synchronizer" if sync == "2-flop" else "no synchronizer")))
        hits += [(loc, "cdc", "; ".join(t)) for loc, t in _group(items) if loc]
    return [(loc, kind, "[slang] " + text) for loc, kind, text in hits]


def _scan_slang(files, kinds, ix):
    """Default mode with slang: slang classes from ix, the rest (and CDC waiver
    comments) by grep; one sorted list, printed like the grep engine."""
    shown, order = {}, {}
    for i, f in enumerate(files):
        rp = os.path.realpath(f)
        shown.setdefault(rp, f)
        order.setdefault(rp, i)
    rows = []
    for loc, kind, text in _slang_hits(ix, [k for k in kinds if k in _SLANG_KINDS]):
        f, _, ln = loc.rpartition(":")
        rp = os.path.realpath(f)
        name = shown.get(rp) or os.path.relpath(rp)
        rows.append((order.get(rp, len(files)), name, int(ln), kinds.index(kind), "%s:%s\t%s\t%s" % (name, ln, kind, text)))
    grep_kinds = [k for k in kinds if k not in _SLANG_KINDS]
    for fpath in files:
        if not os.path.isfile(fpath):
            print("WARNING: file not found: %s" % fpath, file=sys.stderr)
            continue
        rp = os.path.realpath(fpath)
        with open(fpath, "r", errors="replace") as fh:
            for lineno, line in enumerate(fh, 1):
                line = line.rstrip("\n")
                for kind in kinds:
                    hit = (KIND_RE[kind].search(line) if kind in grep_kinds
                           else kind == "cdc" and _WAIVER_RE.search(line))
                    if hit:
                        rows.append((order[rp], fpath, lineno, kinds.index(kind),
                                     "%s:%d\t%s\t%s" % (fpath, lineno, kind, line)))
    for r in sorted(rows, key=lambda r: r[:4]):
        print(r[4])


def cmd_scan_rtl(argv, _sch=None):
    """Entry point from vplan.py dispatch."""
    survey = False
    kinds_raw = ""
    engine = "auto"
    src = []
    usage = ("Usage: python3 vplan.py scan-rtl <file.sv|dir|-f list|+incdir+..|+define+..>... [--survey]"
             " [--kinds=fsm,fallback,...] [--engine=auto|slang|grep]")

    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--survey":
            survey = True
        elif arg.startswith("--kinds="):
            kinds_raw = arg[len("--kinds="):]
        elif arg.startswith("--engine="):
            engine = arg[len("--engine="):]
            if engine not in ("auto", "slang", "grep"):
                print("ERROR: --engine must be auto, slang or grep", file=sys.stderr)
                return 1
        elif arg in ("--help", "-h"):
            print(usage)
            return 0
        elif arg in ("-f", "-F", "-y", "-v", "-top", "--top") and i + 1 < len(argv):
            src += [arg, argv[i + 1]]
            i += 1
        else:
            src.append(arg)
        i += 1

    files = _grep_files(src)
    if not files:
        print(usage)
        return 2

    # Parse and validate kinds
    if kinds_raw:
        enabled = [k.strip() for k in kinds_raw.split(",")]
        for k in enabled:
            if k not in VALID_KINDS:
                print("ERROR: unknown kind '%s'; valid: %s" %
                      (k, " ".join(VALID_KINDS)), file=sys.stderr)
                return 1
    else:
        enabled = list(VALID_KINDS)

    ix = None
    if engine != "grep":
        ix, why = _slang_index(src)
        if ix is None:
            if engine == "slang":
                print("ERROR: slang engine unavailable: %s" % why, file=sys.stderr)
                return 3
            print("NOTE: slang engine unavailable (%s); every class by grep" % why, file=sys.stderr)
        elif ix.errors:
            print("NOTE: slang reported %d error(s) (first: %s); slang classes cover what compiled"
                  % (len(ix.errors), ix.errors[0]), file=sys.stderr)

    if survey:
        return _survey_files(files, ix)
    if ix is None:
        _scan_files(files, enabled)
    else:
        _scan_slang(files, enabled, ix)
    return 0
