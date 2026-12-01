"""The vPlan lint, as SQL.

Every check is one SELECT against the `vrow` view (the table, whitespace
trimmed) plus the two derived tables `fid` and `link_ref`. A rule is a tuple of
severity, category, the query, and a message template; the query names the
columns the template interpolates. That keeps the firing predicate and the text
that explains it in one place -- they used to be a hundred lines apart.

The categories, their severities and their message wording are identical to the
awk implementation. `explain` prints the predicate for any of them, and the gate
criteria quote the category names, so neither is free to drift.
"""

from . import schema as _schema

DEFER_LEVELS = "('defer','soc','subsystem')"
STIM_METHODS = "('sim','formal','emulation')"
PCT_COVERAGE = "('Functional Coverage','Assertion Coverage')"

# Implementation-detail lexemes that a behaviour-proposition feature should
# never contain. RTL identifiers do not get translated when the CSV prose is
# written in Chinese, so these patterns still fire on a Chinese plan.
IMPL_DETAIL_RE = (
    r"\b(always_ff|always_comb|assign|wire|reg|logic)\b"   # mechanism keywords
    r"|\b[a-zA-Z0-9_]*_q\b|\b[a-zA-Z0-9_]*_ff\b|\b[a-zA-Z0-9_]*_d\b"  # register naming
    r"|\[\d+:\d+\]"                                          # bit select
    r"|\bstate_d\b|\bnext_state\b"                           # FSM internals
)


class Rule:
    __slots__ = ("sev", "cat", "sql", "msg")

    def __init__(self, sev, cat, sql, msg):
        self.sev = sev
        self.cat = cat
        self.sql = sql
        self.msg = msg


class Issue:
    __slots__ = ("sev", "cat", "fid", "rown", "msg")

    def __init__(self, sev, cat, fid, rown, msg):
        self.sev = sev
        self.cat = cat
        self.fid = fid
        self.rown = rown
        self.msg = msg

    def record(self):
        return "%s|%s|%s|%d|%s" % (self.sev, self.cat, self.fid, self.rown, self.msg)

    def render(self):
        return "[%-5s] %-22s %-28s (row %d) %s" % (
            self.sev,
            self.cat,
            self.fid,
            self.rown,
            self.msg,
        )


# ── Check 1: primary key ───────────────────────────────────────────────
RULES = [
    Rule(
        "ERROR",
        "missing-feature-id",
        'SELECT rown, \'\' AS fid FROM vrow WHERE "Feature_ID" = \'\'',
        "Feature_ID is empty — the traceability primary key is missing",
    ),
    Rule(
        "ERROR",
        "bad-feature-id",
        "SELECT v.rown AS rown, v.\"Feature_ID\" AS fid FROM vrow v"
        " JOIN fid f ON f.ord = v.ord"
        " WHERE v.\"Feature_ID\" <> '' AND f.ok = 0",
        "Feature_ID does not match the <MOD>.<GROUP>.<ITEM>[.<NN>] format",
    ),
    Rule(
        "ERROR",
        "duplicate-feature-id",
        'SELECT a.rown AS rown, a."Feature_ID" AS fid,'
        '  (SELECT MIN(b.rown) FROM vrow b WHERE b."Feature_ID" = a."Feature_ID") AS first_rown'
        " FROM vrow a"
        " WHERE a.\"Feature_ID\" <> ''"
        '   AND a.rown > (SELECT MIN(b.rown) FROM vrow b WHERE b."Feature_ID" = a."Feature_ID")',
        "Feature_ID is duplicated (see also row {first_rown})",
    ),
    Rule(
        "WARN",
        "missing-sub-feature",
        'SELECT v.rown AS rown, v."Feature_ID" AS fid, v."Feature" AS feat,'
        "  f.seg2 AS seg2, f.seg3 AS seg3"
        " FROM vrow v JOIN fid f ON f.ord = v.ord"
        " WHERE v.\"Feature_ID\" <> '' AND f.ok = 1"
        "   AND v.\"Feature\" <> '' AND v.\"Sub_Feature\" = '' AND f.nseg >= 3",
        'Feature="{feat}" but Sub_Feature is empty — Feature should name the GROUP'
        ' (e.g. "{seg2}"), Sub_Feature should name the ITEM with its description'
        ' (e.g. "{seg3} - {feat}")',
    ),
    # The majority prefix is the one with the most rows; ties go to the prefix
    # that appears first. The awk version iterated an unordered hash here, so
    # which prefix counted as the majority was not defined on a tie.
    Rule(
        "WARN",
        "mixed-module-prefix",
        "WITH p AS ("
        "  SELECT seg1 AS pfx, COUNT(*) AS cnt, MIN(ord) AS first_ord"
        "  FROM fid WHERE ok = 1 GROUP BY seg1),"
        " top AS (SELECT pfx AS maxpfx, cnt AS maxcnt FROM p ORDER BY cnt DESC, first_ord ASC LIMIT 1),"
        " tot AS (SELECT SUM(cnt) AS total FROM p)"
        " SELECT f.ord + 1 AS rown, f.fid AS fid, p.pfx AS pfx, p.cnt AS cnt,"
        "        top.maxpfx AS maxpfx, top.maxcnt AS maxcnt, tot.total AS total"
        " FROM p, top, tot JOIN fid f ON f.ord = p.first_ord"
        " WHERE p.pfx <> top.maxpfx AND (SELECT COUNT(*) FROM p) > 1",
        "Feature_ID starts with '{pfx}' ({cnt} row(s)) but {maxcnt} of {total} rows"
        " start with '{maxpfx}' — a unit vPlan carries one MOD prefix",
    ),
    # ── Check 2: forward completeness ──────────────────────────────────
    Rule(
        "ERROR",
        "gap-no-coverage",
        'SELECT rown, "Feature_ID" AS fid, "Coverage_Method" AS cm FROM vrow'
        ' WHERE "Coverage_Method" IN %s AND "Link_to_Coverage" = \'\'' % PCT_COVERAGE,
        "Coverage_Method={cm} but Link_to_Coverage is empty",
    ),
    Rule(
        "WARN",
        "gap-no-tb",
        'SELECT rown, "Feature_ID" AS fid FROM vrow'
        " WHERE lower(\"Level\") IN ('unit','block','')"
        "   AND \"Coverage_Method\" <> 'N/A' AND \"TB_Component\" = ''",
        "feature at this level has no TB_Component — no component in the TB produces/checks it",
    ),
    # ── Check 4: lateral consistency ───────────────────────────────────
    Rule(
        "WARN",
        "formal-code-coverage",
        'SELECT rown, "Feature_ID" AS fid FROM vrow'
        " WHERE lower(\"Method\") = 'formal' AND \"Coverage_Method\" = 'Code Coverage'",
        "Method=Formal but uses Code Coverage as the coverage means — semantic mismatch",
    ),
    Rule(
        "WARN",
        "cr-signature-check",
        'SELECT rown, "Feature_ID" AS fid FROM vrow'
        " WHERE \"Test_Type\" = 'Constrained-Random' AND \"Pass_Fail\" = 'Signature Check'",
        "Constrained-Random uses a Signature Check criterion — should usually be Check against RM",
    ),
    Rule(
        "WARN",
        "test-type-missing",
        'SELECT rown, "Feature_ID" AS fid, lower("Method") AS mtd FROM vrow'
        " WHERE \"Test_Type\" = '' AND lower(\"Method\") IN %s" % STIM_METHODS,
        "Method={mtd} is assigned but Test_Type is empty — the engine is chosen"
        " and the stimulus kind is not",
    ),
    Rule(
        "ERROR",
        "defer-no-pointer",
        'SELECT rown, "Feature_ID" AS fid, lower("Level") AS lvl FROM vrow'
        " WHERE lower(\"Level\") IN %s AND \"Missing_Coverage\" = ''" % DEFER_LEVELS,
        "Level={lvl} but Missing_Coverage has no pointer — a gap between levels",
    ),
    Rule(
        "WARN",
        "static-percentage-coverage",
        'SELECT rown, "Feature_ID" AS fid, "Coverage_Method" AS cm FROM vrow'
        " WHERE lower(\"Method\") = 'static'"
        "   AND \"Coverage_Method\" IN ('Code Coverage','Functional Coverage')",
        "Method=static but Coverage_Method={cm} — a static check yields a violation"
        " list, not a percentage; use Testcase or N/A",
    ),
    # ── Check 5: priority ──────────────────────────────────────────────
    Rule(
        "WARN",
        "priority-missing",
        'SELECT rown, "Feature_ID" AS fid FROM vrow'
        " WHERE \"Priority\" = '' AND (\"Method\" <> '' OR \"Level\" <> '')",
        "Method/Level are assigned but Priority is empty — cannot tell whether this"
        " feature gates RTL2",
    ),
    Rule(
        "ERROR",
        "basic-deferred",
        'SELECT rown, "Feature_ID" AS fid, lower("Level") AS lvl FROM vrow'
        " WHERE lower(\"Priority\") = 'basic' AND lower(\"Level\") IN %s" % DEFER_LEVELS,
        "Priority=basic but Level={lvl} — a basic feature deferred upward means this"
        " unit cannot meet its own RTL2 gate",
    ),
    Rule(
        "WARN",
        "basic-not-covered",
        'SELECT rown, "Feature_ID" AS fid FROM vrow'
        " WHERE lower(\"Priority\") = 'basic' AND \"Coverage_Method\" = 'N/A'",
        "Priority=basic but Coverage_Method=N/A — a basic feature with no coverage"
        " evidence cannot be shown to pass",
    ),
    # ── Check 5b: Gen/Chk/Cov completeness ─────────────────────────────
    Rule(
        "WARN",
        "gen-missing",
        'SELECT rown, "Feature_ID" AS fid, lower("Method") AS mtd FROM vrow'
        " WHERE \"Gen\" = '' AND lower(\"Method\") IN %s"
        "   AND lower(\"Level\") NOT IN %s" % (STIM_METHODS, DEFER_LEVELS),
        "Method={mtd} requires stimulus, but Gen is empty — describe how stimulus is"
        " generated (directed/constrained-random/injection)",
    ),
    Rule(
        "WARN",
        "chk-missing",
        'SELECT rown, "Feature_ID" AS fid, lower("Method") AS mtd FROM vrow'
        " WHERE \"Chk\" = '' AND \"Method\" <> ''"
        "   AND lower(\"Method\") NOT IN ('static','env')"
        "   AND lower(\"Level\") NOT IN %s" % DEFER_LEVELS,
        "feature has Method={mtd} but Chk is empty — describe the checker/detection"
        " mechanism (scoreboard/assertion/RM)",
    ),
    Rule(
        "WARN",
        "cov-missing",
        'SELECT rown, "Feature_ID" AS fid, "Coverage_Method" AS cm FROM vrow'
        " WHERE \"Cov\" = '' AND \"Coverage_Method\" IN %s" % PCT_COVERAGE,
        "Coverage_Method={cm} but Cov is empty — list covergroup/coverpoint/bin elements",
    ),
    # ── Check 6: formal check/cover pairing ────────────────────────────
    Rule(
        "ERROR",
        "check-without-cover",
        "WITH ck AS ("
        "  SELECT f.base AS base, MIN(v.ord) AS first_ord"
        "  FROM vrow v JOIN fid f ON f.ord = v.ord"
        "  WHERE v.\"Feature_ID\" <> '' AND lower(v.\"FV_Type\") IN ('assertion','check')"
        "  GROUP BY f.base),"
        " cv AS ("
        "  SELECT DISTINCT f.base AS base"
        "  FROM vrow v JOIN fid f ON f.ord = v.ord"
        "  WHERE v.\"Feature_ID\" <> ''"
        "    AND lower(v.\"FV_Type\") IN ('cover','cover statement'))"
        " SELECT v.rown AS rown, v.\"Feature_ID\" AS fid"
        " FROM ck JOIN vrow v ON v.ord = ck.first_ord"
        " WHERE ck.base NOT IN (SELECT base FROM cv)",
        "has a Check(assert) but no paired Cover — cannot prove the assertion was"
        " ever actually activated",
    ),
    # ── Check 7: naming closure ────────────────────────────────────────
    Rule(
        "WARN",
        "bad-coverage-name",
        'SELECT v.rown AS rown, v."Feature_ID" AS fid, l.name AS name'
        " FROM link_ref l JOIN vrow v ON v.ord = l.ord"
        " WHERE re_match(:cov_re, l.name) = 0",
        "'{name}' does not match " + _schema.COV_RE_DISPLAY + " (the <pkg>.<x>_cg.<point> convention)",
    ),
    # ── Stage 1 extraction quality ──────────────────────────────────────
    Rule(
        "WARN",
        "impl-detail-lang",
        'SELECT v.rown AS rown, v."Feature_ID" AS fid, v."Description" AS col_text'
        ' FROM vrow v'
        ' WHERE (v."Description" <> \'\' OR v."Sub_Feature" <> \'\''
        '        OR v."Verification_Goal" <> \'\')'
        "   AND (re_match(:impl_re, v.\"Description\") = 1"
        "        OR re_match(:impl_re, v.\"Sub_Feature\") = 1"
        "        OR re_match(:impl_re, v.\"Verification_Goal\") = 1)",
        'Description/Sub_Feature/Verification_Goal contains implementation-detail'
        ' lexemes (mechanism keywords / register naming / bit selects / FSM internals)'
        ' — is this a behaviour proposition or an implementation detail?'
        ' Re-check with the Pass 10 judgement test.',
    ),
]

# Rules that need an optional input. They are appended only when that input is
# supplied, so a run without --covergroups reports nothing here rather than
# reporting everything as dangling.
RULE_DANGLING = Rule(
    "ERROR",
    "dangling-coverage-link",
    'SELECT v.rown AS rown, v."Feature_ID" AS fid, l.name AS name'
    " FROM link_ref l JOIN vrow v ON v.ord = l.ord"
    " WHERE l.name NOT IN (SELECT name FROM covergroup)",
    "Link points to '{name}', but that coverage object does not exist in the list"
    " — dangling binding",
)

RULE_ORPHAN = Rule(
    "INFO",
    "orphan-coverage",
    "SELECT 0 AS rown, '' AS fid, c.name AS name FROM covergroup c"
    " WHERE c.name NOT IN (SELECT name FROM link_ref)",
    "coverage object '{name}' is not referenced by any feature — orphan, confirm"
    " whether intentional",
)

RULE_SPEC_HASH = Rule(
    "WARN",
    "stale-spec-hash",
    'SELECT rown, "Feature_ID" AS fid, substr("Spec_Hash", 1, 8) AS rshort FROM vrow'
    " WHERE \"Spec_Hash\" <> '' AND \"Spec_Hash\" <> :spec_hash",
    "recorded spec hash={rshort} != current={cshort} — spec has changed, re-review needed",
)

RULE_SEAM_MISSING = Rule(
    "WARN",
    "seam-missing",
    "",  # not a SQL rule; load_seam_report computes the fires
    "seam_scan_report.md does not cover group pair {pair} — a cross-group"
    " interaction may have been missed; run the seam scan",
)


def load_seam_report(store, path):
    """Return (pairs_covered, missing). Groups come from the vPlan's GROUP
    segment (fid.seg2); pairs come from the seam_scan_report.md markdown table
    (one row per group pair, first two columns are Group A / Group B).

    A pair is covered only when a verdict row names both groups. Group pairs
    never appear in the report (missing) are the defect seam-scan must catch.
    """
    groups = sorted(
        r[0]
        for r in store.conn.execute(
            "SELECT DISTINCT seg2 FROM fid WHERE ok = 1 AND seg2 <> ''"
        )
    )
    if len(groups) < 2:
        return set(), []
    want = {
        (a, b) for i, a in enumerate(groups) for b in groups[i + 1 :]
    }
    covered = set()
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line.startswith("|") or line.startswith("|--"):
                continue
            cells = [c.strip() for c in line.strip("|").split("|")]
            if len(cells) < 2:
                continue
            a, b = cells[0], cells[1]
            if a in groups and b in groups and a != b:
                covered.add((a, b) if a < b else (b, a))
    return covered, sorted(want - covered)


def load_covergroups(store, path):
    """One name per line; `#` starts a comment."""
    names = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.split("#", 1)[0].strip()
            if line:
                names.append((line,))
    store.conn.executemany("INSERT OR IGNORE INTO covergroup VALUES (?)", names)
    return len(names)


def run(store, covergroups=None, spec_hash=None, seams=None):
    """Return (issues, blindspots) -- both already ordered for printing."""
    rules = list(RULES)
    if covergroups:
        n = load_covergroups(store, covergroups)
        if n:
            rules.append(RULE_DANGLING)
        rules.append(RULE_ORPHAN)
    if spec_hash:
        rules.append(RULE_SPEC_HASH)

    params = {
        "cov_re": _schema.COV_RE,
        "spec_hash": spec_hash or "",
        "impl_re": IMPL_DETAIL_RE,
    }
    cshort = (spec_hash or "")[:8]

    issues = []
    for rule in rules:
        for row in store.conn.execute(rule.sql, params):
            fields = {k: row[k] for k in row.keys()}
            fields["cshort"] = cshort
            issues.append(
                Issue(rule.sev, rule.cat, row["fid"], row["rown"], rule.msg.format(**fields))
            )

    if seams:
        try:
            _covered, _missing = load_seam_report(store, seams)
        except (OSError, UnicodeDecodeError) as exc:
            issues.append(
                Issue("WARN", "seam-missing", "", 0,
                      "cannot read seam report: %s" % exc)
            )
        else:
            for pair in _missing:
                issues.append(
                    Issue("WARN", "seam-missing", "", 0,
                          RULE_SEAM_MISSING.msg.format(pair="%s x %s" % pair))
                )

    # The awk implementation reached this order through `sort -t'|' -k1,1 -k4,4n`
    # with the whole record as the last-resort key. ERROR sorts before INFO
    # before WARN, which is severity order by accident of the alphabet, and the
    # gate has read it that way long enough to be a contract.
    issues.sort(key=lambda i: (i.sev, i.rown, i.cat, i.fid, i.msg))
    return issues, blindspots(store, covergroups, spec_hash, seams)


def _exists(store, where):
    return bool(store.conn.execute("SELECT EXISTS(SELECT 1 FROM vrow WHERE %s)" % where).fetchone()[0])


def blindspots(store, covergroups, spec_hash, seams=None):
    """Categories that could not have fired, and why.

    Silence has two causes -- the rule looked and found nothing, or the rule had
    nothing to look at. A gate that cannot tell them apart reads the second as
    the first.
    """
    n = store.count()
    out = []
    if n == 0:
        out = [
            "  defer-no-pointer, basic-deferred  no feature is deferred upward (every Level is unit/block/empty)",
            "  check-without-cover  no feature carries an FV_Type",
            "  gap-no-coverage  no feature claims Functional or Assertion Coverage",
            "  formal-code-coverage  no feature uses Method=formal",
            "  static-percentage-coverage  no feature uses Method=static",
            "  cr-signature-check  no feature carries a Test_Type (the whole column is empty)",
            "  gen-missing  no feature needs stimulus (all static/env/deferred)",
            "  chk-missing  no feature needs a checker (all static/env/deferred)",
            "  cov-missing  no feature claims Functional or Assertion Coverage",
        ]
    else:
        if not _exists(store, 'lower("Level") IN %s' % DEFER_LEVELS):
            out.append(
                "  defer-no-pointer, basic-deferred  no feature is deferred upward"
                " (every Level is unit/block/empty)"
            )
        if not _exists(store, "lower(\"FV_Type\") IN ('assertion','check','cover','cover statement')"):
            out.append("  check-without-cover  no feature carries an FV_Type")
        if not _exists(store, '"Coverage_Method" IN %s' % PCT_COVERAGE):
            out.append("  gap-no-coverage  no feature claims Functional or Assertion Coverage")
        if not _exists(store, "lower(\"Method\") = 'formal'"):
            out.append("  formal-code-coverage  no feature uses Method=formal")
        if not _exists(store, "lower(\"Method\") = 'static'"):
            out.append("  static-percentage-coverage  no feature uses Method=static")
        if not _exists(store, "\"Test_Type\" <> ''"):
            out.append(
                "  cr-signature-check  no feature carries a Test_Type (the whole column is empty)"
            )
        if not _exists(store, "\"Gen\" = '' AND lower(\"Method\") IN %s" % STIM_METHODS):
            out.append("  gen-missing  no feature with sim/formal/emulation has empty Gen")
        if not _exists(
            store, "\"Chk\" = '' AND \"Method\" <> '' AND lower(\"Method\") NOT IN ('static','env')"
        ):
            out.append("  chk-missing  no feature with a Method has empty Chk")
        # The awk version read an uninitialised variable here, so this line
        # appeared or not according to the last row's Cov value.
        if not _exists(store, "\"Cov\" = '' AND \"Coverage_Method\" IN %s" % PCT_COVERAGE):
            out.append(
                "  cov-missing  no feature with Functional/Assertion Coverage has empty Cov"
            )

    if not covergroups:
        out.append(
            "  dangling-coverage-link, orphan-coverage  --covergroups was not supplied"
        )
    if not spec_hash:
        out.append("  stale-spec-hash  --spec-hash was not supplied")
    if not seams:
        out.append("  seam-missing  --seams was not supplied")
    else:
        groups = [
            r[0]
            for r in store.conn.execute(
                "SELECT DISTINCT seg2 FROM fid WHERE ok = 1 AND seg2 <> ''"
            )
        ]
        if len(groups) < 2:
            out.append("  seam-missing  fewer than 2 feature groups — nothing to cross")
    return out
