"""RTL reverse-scan — grep-class hits and structural survey.

Replaces scan_rtl.sh. Two modes:
  Default (scan): scan files for seven pattern classes, one hit per line.
  Survey: concatenate all files, extract module/clock/reset/param inventories,
    and report archetype hints.
"""

import os
import re
import sys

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


def _survey_files(files):
    """Survey mode: concatenate all files and extract structural info."""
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
    clocks = sorted(set(
        c for c in re.findall(
            r"@\s*\(\s*(posedge|negedge)\s+(\w+)", code
        )
        if isinstance(c, tuple) and c[1] and not re.search(r"rst|reset", c[1], re.I)
    ))
    # Actually the pattern captures both groups; we want the signal name
    clock_list = sorted(set(
        m[1] for m in re.finditer(
            r"@\s*\(\s*(posedge|negedge)\s+(\w+)", code
        )
        if m[1] and not re.search(r"rst|reset", m[2], re.I)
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
    print("EXACT targets  (from unambiguous syntax; usable as a completeness gate)")
    if modules:
        print("  %-24s[%s]" % ("modules", module_count))
        for m in modules:
            print("      %s" % m)
    if clock_list:
        print("  %-24s[%s]" % ("clocks", clock_count))
        for c in clock_list:
            print("      %s" % c)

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


def cmd_scan_rtl(argv, _sch=None):
    """Entry point from vplan.py dispatch."""
    survey = False
    kinds_raw = ""
    files = []

    for arg in argv:
        if arg == "--survey":
            survey = True
        elif arg.startswith("--kinds="):
            kinds_raw = arg[len("--kinds="):]
        elif arg in ("--help", "-h"):
            print("Usage: python3 vplan.py scan-rtl <file.sv...> [--survey]"
                  " [--kinds=fsm,fallback,...]")
            return 0
        else:
            files.append(arg)

    if not files:
        print("Usage: python3 vplan.py scan-rtl <file.sv...> [--survey]"
              " [--kinds=fsm,fallback,...]")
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

    if survey:
        return _survey_files(files)
    else:
        _scan_files(files, enabled)
        return 0
