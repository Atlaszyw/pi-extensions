"""Coverage-code skeleton generator — vPlan to covergroup + SVA .sv stubs.

Replaces gen_cov.sh + gen_cov_engine.awk + vplan_read.awk. Reads the vPlan
through the persistent .db Store and emits skeleton .sv files.
"""

import os
import re
import sys

from .store import Store

_COLS = [
    "Feature_ID", "Req_Location", "Spec_Hash", "Feature", "Sub_Feature",
    "Description", "Verification_Goal", "Pass_Fail", "Test_Type", "Method",
    "Level", "Priority", "Coverage_Method", "Link_to_Coverage", "Cov",
    "Missing_Coverage", "FV_Type", "Gen", "Chk", "TB_Component",
]


def _derive_pname(link):
    """Derive SVA property name from Link_to_Coverage."""
    pt = link.rsplit(".", 1)[-1] if "." in link else "prop"
    parts = link.split(".")
    cg_stem = parts[1] if len(parts) >= 2 else ""
    cg_stem = re.sub(r"_(cg|sva|cov)$", "", cg_stem)
    base = re.sub(r"^cp_", "", pt)
    if cg_stem:
        return "p_%s_%s" % (cg_stem, base)
    return "p_%s" % base


def _archetype_of(fid):
    """Map feature group in Feature_ID to an archetype."""
    parts = fid.split(".")
    if len(parts) < 2:
        return "generic"
    group = parts[1]
    if group in ("FSM", "STATE", "MAIN"):
        return "fsm-state+transition"
    if group in ("L2", "WBUF", "FIFO", "BUF"):
        return "fifo-occupancy"
    if group in ("ALLOC", "ARB", "SCHED"):
        return "onehot-mutex"
    if group in ("IF", "INTF", "PROTO"):
        return "handshake"
    if group in ("MEMREQ", "ARBITER"):
        return "arbiter-fairness"
    if group in ("MEMRESP", "RESP", "DATA"):
        return "data-integrity"
    if group in ("CACHE", "COH"):
        return "data-integrity"
    if group in ("RST", "RESET"):
        return "reset-value"
    if group in ("PARAM", "CONFIG"):
        return "config-space"
    return "generic"


def _ref_of(arch):
    """Map archetype to a reference document section."""
    mapping = {
        "fsm-state+transition": ("covergroup-mechanics.md", "Transition bins"),
        "onehot-mutex": ("sva-patterns-cookbook.md", "Onehot / mutex"),
        "handshake": ("sva-patterns-cookbook.md", "Handshake"),
        "fifo-occupancy": ("sva-patterns-cookbook.md", "FIFO"),
        "arbiter-fairness": ("sva-patterns-cookbook.md", "Arbiter liveness"),
        "data-integrity": ("sva-patterns-cookbook.md", "Data integrity"),
        "reset-value": ("sva-patterns-cookbook.md", "Reset"),
        "config-space": ("bins-and-closure.md", "Bins from value spaces"),
    }
    return mapping.get(arch, ("covergroup-mechanics.md", ""))


def _read_vplan(store):
    """Read vPlan rows from a Store as list of dicts, normalising empties."""
    rows = []
    for r in store.rows():
        norm = {}
        for i, key in enumerate(store.schema.names):
            norm[key] = r[i].strip() if r[i] else ""
        rows.append(norm)
    return rows


def _sva_row_snippet(row):
    """Generate a single SVA property snippet from a vPlan row."""
    fid = row.get("Feature_ID", "")
    desc = row.get("Description", "").strip()
    goal = row.get("Verification_Goal", "").strip()
    link = row.get("Link_to_Coverage", "").strip()
    fv = row.get("FV_Type", "").strip().lower()
    arch = _archetype_of(fid)
    ref_doc, ref_sec = _ref_of(arch)
    pname = _derive_pname(link)
    kw = "assert" if fv in ("assertion", "check") else "cover"

    lines = []
    lines.append("  // [%s]  archetype: %s" % (fid, arch))
    lines.append("  // intent: %s" % desc)
    lines.append("  // goal:   %s" % goal)
    if arch == "reset-value":
        lines.append("  // reset check: intentionally no disable iff"
                     " (see sva-patterns-cookbook.md ## Reset)")
        lines.append("  %s: %s property (@(posedge /*TODO clk*/)"
                     % (pname, kw))
    else:
        lines.append("  %s: %s property (@(posedge /*TODO clk*/) disable iff"
                     " (/*TODO !rst_n*/)" % (pname, kw))
    lines.append("    /*TODO: antecedent |=> consequent — reference/%s"
                 " ## %s*/);" % (ref_doc, ref_sec))
    return "\n".join(lines)


def _derive_meta(rows):
    """Derive pkg and module names from the data."""
    pkg = ""
    module = ""
    for row in rows:
        link = row.get("Link_to_Coverage", "")
        if link:
            pkg = link.split(".")[0]
            break
    for row in rows:
        fid = row.get("Feature_ID", "")
        if fid:
            parts = fid.split(".")
            module = parts[0].lower()
            break
    if not pkg:
        pkg = "cov"
    if not module:
        module = "dut"
    return pkg, module


def _generate(rows, out_dir, do_split, pkg_override, module_override):
    """Main generation logic."""
    pkg, module = _derive_meta(rows)
    if pkg_override:
        pkg = pkg_override
    if module_override:
        module = module_override

    cg_entries = {}   # key -> [(fid, pt, desc, goal), ...]
    sva_rows = []
    skipped = 0
    other = 0

    for row in rows:
        fid = row.get("Feature_ID", "")
        cm = row.get("Coverage_Method", "").strip()
        link = row.get("Link_to_Coverage", "").strip()
        desc = row.get("Description", "").strip()
        goal = row.get("Verification_Goal", "").strip()

        # Route by Coverage_Method
        if cm == "Functional Coverage":
            # Parse link into covergroup name and coverpoint name
            if link:
                # Strip module prefix: l2cov.arb_cg.cp_rr_select → arb_cg.cp_rr_select
                rest = link.split(".", 1)[1] if "." in link else link
                # Strip _cg.* suffix: arb_cg.cp_rr_select → arb
                cg = re.sub(r"_cg\..*", "", rest)
                # Get coverpoint name (last segment): cp_rr_select
                pt = link.rsplit(".", 1)[-1] if "." in link else "cp_" + fid.lower()
            else:
                cg = link
                pt = "cp_" + fid.lower()
            if not cg:
                cg = link
            if pt == cg or pt == link:
                pt = "cp_" + fid.lower()

            key = "%s_cg" % cg
            cg_entries.setdefault(key, []).append((fid, pt, desc, goal))
        elif cm == "Assertion Coverage":
            sva_rows.append(row)
        elif cm in ("", "N/A"):
            skipped += 1
        else:
            other += 1

    # ── Emit covergroup package ──
    os.makedirs(out_dir, exist_ok=True)
    n_cg = 0
    n_cp = 0

    if do_split:
        cg_dir = os.path.join(out_dir, "cg")
        os.makedirs(cg_dir, exist_ok=True)
        # Per-covergroup files
        for key in sorted(cg_entries.keys()):
            n_cg += 1
            fname = os.path.join(cg_dir, "%s.sv" % key)
            lines = ["// %s_cov_pkg :: %s_coverage :: %s" % (pkg, module, key)]
            lines.append("    covergroup %s with function sample(/*TODO: sample args*/);" % key)  # noqa: E501
            lines.append("      option.per_instance = 1;")
            for fid, pt, desc, goal in cg_entries[key]:
                arch = _archetype_of(fid)
                ref_doc, ref_sec = _ref_of(arch)
                n_cp += 1
                lines.append("      // [%s]  archetype: %s" % (fid, arch))
                lines.append("      // intent: %s" % desc)
                lines.append("      // goal:   %s" % goal)
                lines.append("      %s: coverpoint /*TODO: signal"
                             " (see reference/%s ## %s)*/ {" % (pt, ref_doc, ref_sec))  # noqa: E501
                lines.append("        /*TODO: bins — reference/%s ## %s*/" % (ref_doc, ref_sec))  # noqa: E501
                lines.append("      }")
            lines.append("    endgroup")
            lines.append("")
            with open(fname, "w") as fh:
                fh.write("\n".join(lines) + "\n")
        # Top-level file
        top_file = os.path.join(out_dir, "%s_cov_pkg.sv" % pkg)
        with open(top_file, "w") as fh:
            fh.write("package %s_cov_pkg;\n" % pkg)
            fh.write("  class %s_coverage;\n" % module)
            for key in sorted(cg_entries.keys()):
                fh.write('    `include "%s.sv"\n' % key)
            fh.write("    // TODO: new(), sample(), collect routines\n")
            fh.write("  endclass\n")
            fh.write("endpackage\n")
    else:
        pkg_file = os.path.join(out_dir, "%s_cov_pkg.sv" % pkg)
        lines = []
        lines.append("package %s_cov_pkg;" % pkg)
        lines.append("  class %s_coverage;" % module)
        lines.append("")
        for key in sorted(cg_entries.keys()):
            n_cg += 1
            lines.append("    covergroup %s with function sample(/*TODO: sample args*/);"
                         % key)
            lines.append("      option.per_instance = 1;")
            for fid, pt, desc, goal in cg_entries[key]:
                arch = _archetype_of(fid)
                ref_doc, ref_sec = _ref_of(arch)
                n_cp += 1
                lines.append("      // [%s]  archetype: %s" % (fid, arch))
                lines.append("      // intent: %s" % desc)
                lines.append("      // goal:   %s" % goal)
                lines.append("      %s: coverpoint /*TODO: signal"
                             " (see reference/%s ## %s)*/ {" % (pt, ref_doc, ref_sec))  # noqa: E501
                lines.append("        /*TODO: bins — reference/%s ## %s*/"
                             % (ref_doc, ref_sec))
                lines.append("      }")
            lines.append("    endgroup")
            lines.append("")
        lines.append("    // TODO: new(), sample(), collect routines")
        lines.append("  endclass")
        lines.append("endpackage")
        with open(pkg_file, "w") as fh:
            fh.write("\n".join(lines) + "\n")

    # ── Emit SVA module ──
    n_sva = len(sva_rows)
    if sva_rows:
        if do_split:
            sva_dir = os.path.join(out_dir, "sva")
            os.makedirs(sva_dir, exist_ok=True)
            for row in sva_rows:
                fid = row.get("Feature_ID", "")
                safe_fid = fid.replace(".", "_")
                fname = os.path.join(sva_dir, "p_%s.sv" % safe_fid)

                lines = ["// bind %s_sva :: property from [%s]" % (module, fid)]
                lines.append(_sva_row_snippet(row))
                lines.append("")
                with open(fname, "w") as fh:
                    fh.write("\n".join(lines) + "\n")

            sva_top = os.path.join(out_dir, "%s_sva.sv" % module)
            with open(sva_top, "w") as fh:
                fh.write("// bind to DUT:  bind %s %s_sva u_%s_sva (.*);\n"
                         % (module, module, module))
                fh.write("module %s_sva (/*TODO: ports — clk, rst_n,"
                         " and the DUT signals referenced below*/);\n" % module)
                fh.write("\n")
                for row in sva_rows:
                    safe_fid = row.get("Feature_ID", "").replace(".", "_")
                    fh.write('  `include "%s.sv"\n' % safe_fid)
                fh.write("\nendmodule\n")
        else:
            sva_file = os.path.join(out_dir, "%s_sva.sv" % module)
            lines = []
            lines.append("// bind to DUT:  bind %s %s_sva u_%s_sva (.*);"
                         % (module, module, module))
            lines.append("module %s_sva (/*TODO: ports — clk, rst_n,"
                         " and the DUT signals referenced below*/);"
                         % module)
            lines.append("")
            for row in sva_rows:
                lines.append(_sva_row_snippet(row))
                lines.append("")
            lines.append("endmodule")
            with open(sva_file, "w") as fh:
                fh.write("\n".join(lines) + "\n")

    # Summary
    parts = ["%d covergroups" % n_cg,
             "%d coverpoints" % n_cp,
             "%d SVA properties" % n_sva,
             "%d skipped(N/A)" % skipped]
    if other > 0:
        parts.append("%d other" % other)
    print(" / ".join(parts))


def cmd_gen_cov(argv, sch):
    """Entry point from vplan.py dispatch."""
    out_dir = ""
    do_split = False
    pkg = ""
    module = ""
    db_path = ""

    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg.startswith("--out="):
            out_dir = arg[len("--out="):]
        elif arg == "--split":
            do_split = True
        elif arg.startswith("--pkg="):
            pkg = arg[len("--pkg="):]
        elif arg.startswith("--module="):
            module = arg[len("--module="):]
        elif arg.startswith("--"):
            print("Usage: python3 vplan.py gen-cov <vplan.db> --out=<dir>"
                  " [--split] [--pkg=<name>] [--module=<name>]", file=sys.stderr)
            return 2
        else:
            db_path = arg
        i += 1

    if not db_path or not out_dir:
        print("Usage: python3 vplan.py gen-cov <vplan.db> --out=<dir>"
              " [--split] [--pkg=<name>] [--module=<name>]", file=sys.stderr)
        return 2

    store = Store.open(db_path, sch)
    rows = _read_vplan(store)
    _generate(rows, out_dir, do_split, pkg, module)
    return 0
