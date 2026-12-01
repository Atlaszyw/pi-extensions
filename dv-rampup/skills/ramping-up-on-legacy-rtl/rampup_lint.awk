# rampup_lint.awk — checks the ramp-up chain's machine-checkable properties.
#
# Reads whichever phase files exist and checks what those files make checkable.
# Run it after Phase 2 and it checks Phase 2; run it after Phase 4 and it checks
# the whole closure. A phase that has not run yet is not an error — that is what
# lets the same command sit in every gate rather than only the last one.
#
# Issue format: SEV|CATEGORY|FILE|LINE|MESSAGE
# Exit: 0 no ERROR, 1 at least one ERROR.

function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }

function err(cat, line, msg) {
  printf "ERROR|%s|%s|%d|%s\n", cat, base, line, msg
  nerr++
}
function warn(cat, line, msg) {
  printf "WARN|%s|%s|%d|%s\n", cat, base, line, msg
}

# Strip a known prefix and return the payload, or "" if the line is malformed.
function payload(s, prefix,   rest) {
  rest = substr(s, length(prefix) + 1)
  if (substr(rest, 1, 1) != " ") return "\001"     # missing the single space
  return trim(substr(rest, 2))
}

BEGIN {
  nerr = 0
  legal_state["DEFINITE"]    = 1
  legal_state["REFINED"]     = 1
  legal_state["REJECTED"]    = 1
  legal_state["NEEDS-HUMAN"] = 1
}

FNR == 1 {
  base = FILENAME
  sub(/^.*\//, "", base)
  which = ""
  if (base ~ /phase1_/)            { which = "p1";  have_p1 = 1 }
  else if (base ~ /phase2_/)       { which = "p2";  have_p2 = 1 }
  else if (base ~ /phase3a_/)      { which = "p3a"; have_p3a = 1 }
  else if (base ~ /phase3b_trace_/){ which = "p3b"; ntrace++ }
  else if (base ~ /phase3_/)       { which = "p3";  have_p3 = 1 }
  else if (base ~ /phase4_/)       { which = "p4";  have_p4 = 1 }
  in_feature_table = 0
  in_flow_inventory = 0
}

# ------------------------------------------------------- phase 3a flow count

which == "p3a" && /^## / {
  in_flow_inventory = ($0 ~ /Flow Inventory/) ? 1 : 0
}

# Same row shape as the feature table: a leading integer cell. Scoped to the
# inventory heading because the file carries two more tables below it.
which == "p3a" && in_flow_inventory && /^\| *[0-9]+ *\|/ { nflow++ }

# ---------------------------------------------------------------- index lines

/^PRELIMINARY-INDEX:/ {
  n_prelim_lines++
  p = payload($0, "PRELIMINARY-INDEX:")
  if (p == "\001") { err("index-malformed", FNR, "PRELIMINARY-INDEX: needs exactly one space after the colon"); next }
  # An empty PRELIMINARY set is an ERROR, unlike the other two indexes. Phase 3
  # and Phase 4 both pass vacuously over an empty set, so an index that is empty
  # because nobody raised the items looks exactly like one that is empty because
  # there were none — and after this point nothing ever looks again.
  if (p == "none" || p == "") { err("index-empty", FNR, "PRELIMINARY-INDEX is empty; a legacy module without a spec has behaviour-dependent classifications by construction"); next }
  npi = split(p, parts, ",")
  for (i = 1; i <= npi; i++) {
    id = trim(parts[i])
    if (id !~ /^P[0-9]+-[0-9]+$/) { err("id-malformed", FNR, "not a P<section>-<n> ID: " id); continue }
    if (id in prelim) { err("id-duplicate", FNR, "ID appears twice in PRELIMINARY-INDEX: " id); continue }
    prelim[id] = 1
    nprelim++
  }
  next
}

/^BACKANNO-INDEX:/ {
  n_backanno_lines++
  p = payload($0, "BACKANNO-INDEX:")
  if (p == "\001") { err("index-malformed", FNR, "BACKANNO-INDEX: needs exactly one space after the colon"); next }
  if (p == "none" || p == "") next
  nbi = split(p, parts, ",")
  for (i = 1; i <= nbi; i++) {
    ent = trim(parts[i])
    eq = index(ent, "=")
    if (eq == 0) { err("index-malformed", FNR, "BACKANNO-INDEX entry needs <id>=<state>: " ent); continue }
    id = trim(substr(ent, 1, eq - 1))
    st = trim(substr(ent, eq + 1))
    if (id !~ /^P[0-9]+-[0-9]+$/) { err("id-malformed", FNR, "not a P<section>-<n> ID: " id); continue }
    if (id in backanno) { err("id-duplicate", FNR, "ID appears twice in BACKANNO-INDEX: " id); continue }
    if (!(st in legal_state)) { err("state-illegal", FNR, "state is not one of DEFINITE/REFINED/REJECTED/NEEDS-HUMAN: " id "=" st); continue }
    backanno[id] = st
    nbackanno++
    if (st != "DEFINITE") n_nondefinite++
  }
  next
}

/^DISCOVERED-INDEX:/ {
  n_disc_lines++
  p = payload($0, "DISCOVERED-INDEX:")
  if (p == "\001") { err("index-malformed", FNR, "DISCOVERED-INDEX: needs exactly one space after the colon"); next }
  if (p == "none" || p == "") next
  nd = split(p, parts, ",")
  for (i = 1; i <= nd; i++) {
    id = trim(parts[i])
    # A P ID here is the mirror of a D ID in BACKANNO-INDEX: both mean the two
    # sets got mixed, and the closure difference silently changes size.
    if (id ~ /^P[0-9]+-[0-9]+$/) { err("id-malformed", FNR, "a P ID belongs in BACKANNO-INDEX, not DISCOVERED-INDEX: " id); continue }
    if (id !~ /^D[0-9]+$/) { err("id-malformed", FNR, "not a D<n> ID: " id); continue }
  }
  next
}

/^BACKANNO-GAP:/ {
  n_gap_lines++
  gap_line = FNR
  p = payload($0, "BACKANNO-GAP:")
  if (p == "\001") { err("index-malformed", FNR, "BACKANNO-GAP: needs exactly one space after the colon"); next }
  gap_seen = 1
  if (p == "none" || p == "") next
  ng = split(p, parts, ",")
  for (i = 1; i <= ng; i++) {
    id = trim(parts[i])
    claimed_gap[id] = 1
    nclaimed++
  }
  next
}

# ------------------------------------------------------------ required sections

which == "p1" && /^#+ *5\./ && /FSM State Register/ { p1_fsm_section = 1 }

which == "p3" && /^## *1\./ { p3_sec[1] = 1 }
which == "p3" && /^## *4\./ { p3_sec[4] = 1 }
which == "p3" && /^## *5\./ { p3_sec[5] = 1 }
which == "p3" && /^## *6\./ { p3_sec[6] = 1 }

# ------------------------------------------------------------- feature table

which == "p4" && /^## / {
  in_feature_table = ($0 ~ /Preliminary Feature List/) ? 1 : 0
}

which == "p4" && in_feature_table && /^\| *[0-9]+ *\|/ {
  feat_rows++
  nf = split($0, cell, "|")
  risk = ""
  blank = 0
  # cell[1] and cell[nf] are the empty strings either side of the outer pipes.
  for (i = 2; i < nf; i++) {
    c = trim(cell[i])
    if (c == "") blank++
    # The risk cell must START with the level; anything after it is the author's
    # reason for choosing it, which is worth keeping. Requiring the cell to be
    # exactly "HIGH" would force that reason out of the document to satisfy the
    # parser. Take the first match only: the risk column precedes the corner-case
    # and sketch columns, either of which may legitimately begin with "HIGH".
    first = c
    sub(/[^A-Za-z].*$/, "", first)
    if (risk == "" && (first == "HIGH" || first == "MEDIUM" || first == "LOW")) risk = first
  }
  if (risk == "") { err("feature-risk", FNR, "feature row has no cell beginning with HIGH, MEDIUM or LOW") }
  else {
    if (risk == "HIGH")   feat_h++
    if (risk == "MEDIUM") feat_m++
    if (risk == "LOW")    feat_l++
    # A HIGH feature is the one a planner acts on first; an empty cell there is
    # a missing corner case or a missing verification sketch.
    if (risk == "HIGH" && blank > 0) err("feature-incomplete", FNR, "HIGH-risk feature row has " blank " empty cell(s)")
  }
}

which == "p4" && /Total: *[0-9]+ +features/ {
  if (match($0, /Total: *[0-9]+ +features/)) {
    s = substr($0, RSTART, RLENGTH); gsub(/[^0-9]/, "", s); stated_total = s + 0
  }
  if (match($0, /[0-9]+ +HIGH/))   { s = substr($0, RSTART, RLENGTH); gsub(/[^0-9]/, "", s); stated_h = s + 0 }
  if (match($0, /[0-9]+ +MEDIUM/)) { s = substr($0, RSTART, RLENGTH); gsub(/[^0-9]/, "", s); stated_m = s + 0 }
  if (match($0, /[0-9]+ +LOW/))    { s = substr($0, RSTART, RLENGTH); gsub(/[^0-9]/, "", s); stated_l = s + 0 }
  total_line = FNR
  have_total = 1
}

# ------------------------------------------------------------------------- END

END {
  if (have_p1) {
    base = "phase1"
    if (!p1_fsm_section) err("section-missing", 0, "no '## 5. ... FSM State Register ...' heading; downstream task 2 reads this catalogue by name")
  }

  if (have_p2) {
    base = "phase2"
    if (n_prelim_lines == 0) err("index-missing", 0, "no PRELIMINARY-INDEX: line")
    else if (n_prelim_lines > 1) err("index-malformed", 0, "PRELIMINARY-INDEX: appears " n_prelim_lines " times; expected exactly one")
  }

  if (have_p3a) {
    base = "phase3a"
    if (nflow == 0)
      err("flow-count", 0, "the Flow Inventory table has no rows the dispatcher can count")
    else if (nflow < 2)
      err("flow-count", 0, "only " nflow " flow discovered; a module has at least a working path and a reset path")
    else if (nflow > 7)
      warn("flow-count-high", 0, nflow " flows; above 7 these are usually variants of one flow rather than structurally different paths")
  }

  # The count check. Phase 3b's own gate asks whether every *dispatched* flow
  # produced a trace, which is silent about a flow that was discovered and then
  # never dispatched — the orchestrator reads the inventory by eye, and a flow
  # missed there is missed everywhere after.
  if (have_p3a && ntrace > 0 && nflow > 0 && ntrace != nflow) {
    base = "phase3b"
    err("flow-untraced", 0, "Phase 3a discovered " nflow " flows but " ntrace " trace file(s) exist; every discovered flow needs one")
  }
  if (!have_p3a && ntrace > 0) {
    base = "phase3b"
    err("flow-untraced", 0, ntrace " trace file(s) but no phase3a_flows.md to say how many flows there should be")
  }

  if (have_p3) {
    base = "phase3"
    for (s = 1; s <= 6; s++) {
      if (s == 2 || s == 3) continue
      if (!(s in p3_sec)) err("section-missing", 0, "no '## " s ".' heading; downstream tasks 0 and 2 read section " s " by number")
    }
    if (n_backanno_lines == 0) err("index-missing", 0, "no BACKANNO-INDEX: line")
    else if (n_backanno_lines > 1) err("index-malformed", 0, "BACKANNO-INDEX: appears " n_backanno_lines " times; expected exactly one")
    if (n_disc_lines == 0) err("index-missing", 0, "no DISCOVERED-INDEX: line (write 'none' when nothing was discovered)")
    else if (n_disc_lines > 1) err("index-malformed", 0, "DISCOVERED-INDEX: appears " n_disc_lines " times; expected exactly one")
    if (nbackanno > 0 && n_nondefinite == 0)
      warn("state-uniform", 0, "every resolution is DEFINITE; Phase 2 classified without a single flow trace, so this is more likely a rubber stamp than a flawless Phase 2")
  }

  # The closure difference, both directions. Only meaningful once both indexes
  # have been read.
  if (have_p2 && have_p3) {
    base = "phase3"
    for (id in prelim)
      if (!(id in backanno)) { computed_gap[id] = 1; ncomputed++; err("backanno-gap", 0, "PRELIMINARY item has no resolution: " id) }
    for (id in backanno)
      if (!(id in prelim)) err("backanno-orphan", 0, "resolved an ID Phase 2 never raised: " id)
  }

  if (have_p4) {
    base = "phase4"
    if (n_gap_lines == 0) err("index-missing", 0, "no BACKANNO-GAP: line")
    else if (n_gap_lines > 1) err("index-malformed", 0, "BACKANNO-GAP: appears " n_gap_lines " times; expected exactly one")

    # Compare as sets, not as strings — the order of a set difference is
    # arbitrary and Phase 4 must not be failed for listing the same IDs
    # in another order.
    if (gap_seen && have_p2 && have_p3) {
      for (id in computed_gap)
        if (!(id in claimed_gap)) err("gap-mismatch", gap_line, "BACKANNO-GAP omits " id ", which has no resolution in Phase 3")
      for (id in claimed_gap)
        if (!(id in computed_gap)) err("gap-mismatch", gap_line, "BACKANNO-GAP claims " id " is unresolved, but Phase 3 resolved it")
    }

    if (feat_rows == 0) err("feature-empty", 0, "Preliminary Feature List has no rows; the downstream VP flow reads this list as its feature source")
    if (!have_total) err("feature-count", 0, "no 'Total: N features, H HIGH / M MEDIUM / L LOW' line")
    else {
      if (stated_total != feat_rows) err("feature-count", total_line, "states " stated_total " features but the table has " feat_rows " rows")
      if (stated_h != feat_h) err("feature-risk", total_line, "states " stated_h " HIGH but the table has " feat_h)
      if (stated_m != feat_m) err("feature-risk", total_line, "states " stated_m " MEDIUM but the table has " feat_m)
      if (stated_l != feat_l) err("feature-risk", total_line, "states " stated_l " LOW but the table has " feat_l)
      if (stated_h + stated_m + stated_l != stated_total)
        err("feature-count", total_line, "risk distribution sums to " (stated_h + stated_m + stated_l) " but the stated total is " stated_total)
    }
  }

  exit (nerr > 0 ? 1 : 0)
}
