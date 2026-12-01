#!/usr/bin/env awk -f
# dvmas_cover.awk — prove the skill is fully wired:
#   every non-drop section names an owning task,
#   every named owner has a reference/prompt-<owner>-*.md,
#   SKILL.md and reference/ agree on which prompt files exist.
#
# Usage:  awk -v skilldir=<skill root> -f dvmas_cover.awk \
#             <reference/dv-mas-sections.md> <SKILL.md>
# Output: SEV|CATEGORY|KEY|0|MESSAGE then SUMMARY|<n> ERROR
# Exit:   0 no ERROR, 1 at least one ERROR.

function trim(s) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", s); return s }
function issue(sev, cat, key, msg) {
    printf "%s|%s|%s|0|%s\n", sev, cat, key, msg
    if (sev == "ERROR") nerr++
}

BEGIN { nerr = 0; nsec = 0 }

FILENAME ~ /dv-mas-sections\.md$/ {
    if ($0 !~ /^\|/) next
    if ($0 ~ /^\|[[:space:]]*-+/) next
    n = split($0, f, "|")
    if (n < 5) next
    num = trim(f[2]); req = trim(f[3]); owner = trim(f[5])
    if (num == "Sec" || num == "") next
    nsec++
    if (req == "drop") next
    # An owner carrying a shell metacharacter would be interpolated into the
    # ls/test commands below. Reject it here rather than quoting around it —
    # a metacharacter in this column is a malformed table, not a name.
    if (owner == "" || owner == "-" || owner == "—" || owner !~ /^[A-Za-z0-9_-]+$/) {
        issue("ERROR", "owner-missing", num, "section names no usable owning task (owner must match [A-Za-z0-9_-]+)")
        next
    }
    owners[owner] = owners[owner] " " num
    next
}

FILENAME ~ /SKILL\.md$/ {
    s = $0
    while (match(s, /reference\/prompt-[A-Za-z0-9_-]+\.md/)) {
        cited[substr(s, RSTART, RLENGTH)] = 1
        s = substr(s, RSTART + RLENGTH)
    }
    next
}

END {
    # A truncated or reformatted section table would leave owners[] empty and
    # report a clean, fully-wired skill. Fail loud instead — this mirrors the
    # zero-rows guard in dvmas_lint.awk, on the same input file.
    if (nsec == 0) {
        print "ERROR|internal|-|0|section table parsed to zero rows; check " skilldir "/reference/dv-mas-sections.md"
        print "SUMMARY|1 ERROR"
        exit 2
    }

    # every owner must have at least one prompt file
    for (o in owners) {
        p = ""
        cmd = "ls \"" skilldir "/reference/prompt-" o "-\"*.md 2>/dev/null | head -1"
        cmd | getline p
        close(cmd)
        if (p == "")
            issue("ERROR", "prompt-missing", o, \
                  "no reference/prompt-" o "-*.md; sections left with no producer:" owners[o])
    }

    # SKILL.md must not cite a prompt that does not exist
    for (c in cited) {
        if (system("test -f \"" skilldir "/" c "\"") != 0)
            issue("ERROR", "prompt-dangling", c, "cited by SKILL.md but not present on disk")
    }

    # every prompt on disk must be cited by SKILL.md
    cmd = "ls \"" skilldir "/reference/\"prompt-*.md 2>/dev/null"
    while ((cmd | getline p) > 0) {
        rel = p
        sub(".*/reference/", "reference/", rel)
        if (!(rel in cited))
            issue("ERROR", "prompt-unreferenced", rel, \
                  "present on disk but SKILL.md never dispatches it")
    }
    close(cmd)

    printf "SUMMARY|%d ERROR\n", nerr + 0
    exit (nerr > 0 ? 1 : 0)
}
