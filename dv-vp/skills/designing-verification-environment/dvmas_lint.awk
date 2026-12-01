#!/usr/bin/env awk -f
# dvmas_lint.awk — check an assembled DV MAS document against the canonical
# section table and the placeholder-closure rules.
#
# Usage:  awk -v sections=<dv-mas-sections.md> -f dvmas_lint.awk <dv_mas.md>
# Output: SEV|CATEGORY|SECTION|LINE|MESSAGE, one issue per line, then
#         SUMMARY|<n> ERROR / <m> WARN
# Exit:   0 no ERROR, 1 at least one ERROR, 2 the section table is unreadable.

function trim(s) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", s); return s }
function strip_code(s) { gsub(/`/, "", s); gsub(/[<>]/, "", s); return trim(s) }

function issue(sev, cat, sec, ln, msg) {
    printf "%s|%s|%s|%d|%s\n", sev, cat, sec, ln, msg
    if (sev == "ERROR") nerr++; else nwarn++
}

# Compare two dotted section numbers. Returns -1, 0 or 1.
function cmpnum(a, b,   pa, pb, na, nb, i, x, y, m) {
    na = split(a, pa, "."); nb = split(b, pb, ".")
    m = (na > nb ? na : nb)
    for (i = 1; i <= m; i++) {
        x = (i <= na ? pa[i] + 0 : -1)
        y = (i <= nb ? pb[i] + 0 : -1)
        if (x != y) return (x < y ? -1 : 1)
    }
    return 0
}

BEGIN {
    nsec = 0; nseen = 0; nerr = 0; nwarn = 0; cur = ""
    if (sections == "") {
        print "ERROR|internal|-|0|section table not supplied (-v sections=<path>)"
        fatal = 1; exit 2
    }
    while ((getline line < sections) > 0) {
        if (line !~ /^\|/) continue
        if (line ~ /^\|[[:space:]]*-+/) continue
        n = split(line, f, "|")
        if (n < 5) continue
        num = trim(f[2]); req = trim(f[3]); title = trim(f[4])
        if (num == "Sec" || num == "") continue
        if (req == "drop") { dropped[num] = title; continue }
        secreq[num] = req
        # A req title written <like this> names a section that must appear but
        # whose heading text the author supplies. Comparing it would put the
        # template's own fill-in text into the shipped document.
        if (title ~ /^<.*>$/) freetitle[num] = 1
        sectitle[num] = strip_code(title)
        secorder[nsec++] = num
    }
    close(sections)
    if (nsec == 0) {
        print "ERROR|internal|-|0|section table parsed to zero rows: " sections
        fatal = 1; exit 2
    }
}

# Headings open a new section context.
/^#{1,6}[[:space:]]/ {
    hdr = $0
    sub(/^#+[[:space:]]+/, "", hdr)
    if (match(hdr, /^[0-9]+(\.[0-9]+)*[[:space:]]/)) {
        num = substr(hdr, 1, RLENGTH - 1)
        gsub(/[[:space:]]/, "", num)
        cur = num
        inappx = 0
        seen[num] = 1
        seenline[num] = NR
        seentitle[num] = strip_code(substr(hdr, RLENGTH + 1))
        ord[nseen++] = num
        next
    }
    if (hdr ~ /^附录[[:space:]]*A/) { cur = "附录A"; inappx = 1; hasappx = 1; next }
    # A heading with no section number does not change the section context. The
    # prompts prescribe non-numbered sub-headings inside numbered sections —
    # "#### Agent: <name>" under 7.1.3, for one — so ending the section here
    # would drop its entire body and report a correct document as section-empty.
    next
}

{
    if (cur != "" && cur != "附录A") body[cur] = body[cur] $0 "\n"
    if (inappx) { appxln[nappx] = NR; appxtxt[nappx] = $0; nappx++ }

    s = $0
    while (match(s, /\[(NEEDS-[A-Za-z-]*|RTL-[A-Za-z-]*)[^]]*\]/)) {
        tok = substr(s, RSTART, RLENGTH)
        s = substr(s, RSTART + RLENGTH)
        if (tok ~ /^\[(NEEDS-TEAM|NEEDS-DESIGNER|RTL-inferred):[A-Za-z0-9_-]+\]$/) {
            id = tok
            sub(/^\[[A-Za-z-]+:/, "", id)
            sub(/\]$/, "", id)
            # An appendix row naming its own ID in 缺什么 is not a body use.
            # Counting it as one would let every row vouch for itself and
            # appendix-orphan could never fire.
            if (!inappx) {
                bodyid[id] = 1
                if (!(id in bodyidline)) { bodyidline[id] = NR; bodyidsec[id] = cur }
            }
        } else {
            issue("ERROR", "placeholder-malformed", cur, NR, \
                  "expected [NEEDS-TEAM:<id>] / [NEEDS-DESIGNER:<id>] / [RTL-inferred:<id>], got " tok)
        }
    }
}

END {
    if (fatal) exit 2

    # --- appendix A rows: first cell is the placeholder ID ---
    for (i = 0; i < nappx; i++) {
        txt = appxtxt[i]
        if (txt !~ /^\|/) continue
        if (txt ~ /^\|[[:space:]]*-+/) continue
        n = split(txt, f, "|")
        if (n < 3) continue
        id = trim(f[2])
        if (id == "" || id == "ID") continue
        appxid[id] = 1
        appxline[id] = appxln[i]
    }

    # --- template chapters that must not survive into the output ---
    for (num in dropped)
        if (num in seen)
            issue("ERROR", "section-not-dropped", num, seenline[num], \
                  "template-only chapter must be deleted from the produced document")

    # --- which sections have a child present in this document ---
    # A container chapter carries its text in its children: 6, 6.5, 7, 7.1,
    # 7.1.4, 7.2 and 7.2.3 are all headings the prompts describe as containers.
    # Demanding a body under them is the lint's invention, not the template's.
    for (num in seen) {
        parent = num
        if (sub(/\.[0-9]+$/, "", parent) && parent != num) haschild[parent] = 1
    }

    # --- presence, title, body ---
    for (i = 0; i < nsec; i++) {
        num = secorder[i]
        if (!(num in seen)) {
            if (secreq[num] == "req")
                issue("ERROR", "section-missing", num, 0, \
                      "required section absent: " sectitle[num])
            continue
        }
        if (secreq[num] == "req" && !(num in freetitle) && seentitle[num] != sectitle[num])
            issue("ERROR", "section-title-mismatch", num, seenline[num], \
                  "expected \"" sectitle[num] "\", got \"" seentitle[num] "\"")
        b = body[num]
        gsub(/[[:space:]]/, "", b)
        if (b == "" && !(num in haschild)) {
            if (secreq[num] == "req")
                issue("ERROR", "section-empty", num, seenline[num], \
                      "required section has no body; fill it or write NA")
            else
                issue("WARN", "section-empty", num, seenline[num], \
                      "optional section kept but empty; fill it or delete the heading")
        }
    }

    # --- unknown sections and template ordering ---
    prev = ""
    for (i = 0; i < nseen; i++) {
        num = ord[i]
        if (!(num in secreq) && !(num in dropped))
            issue("WARN", "section-unknown", num, seenline[num], \
                  "not in the DV MAS template; allowed by template rule 4, confirm it is intentional")
        if (prev != "" && cmpnum(prev, num) > 0)
            issue("WARN", "section-order", num, seenline[num], \
                  "appears after " prev "; the document must be in template order")
        prev = num
    }

    # --- placeholder closure, both directions ---
    for (id in bodyid) {
        if (!hasappx) {
            issue("ERROR", "appendix-missing", bodyidsec[id], bodyidline[id], \
                  "placeholder " id " used but the document has no 附录 A")
            break
        }
    }
    if (hasappx) {
        for (id in bodyid)
            if (!(id in appxid))
                issue("ERROR", "placeholder-unregistered", bodyidsec[id], bodyidline[id], \
                      "placeholder " id " has no 附录 A entry")
        for (id in appxid)
            if (!(id in bodyid))
                issue("ERROR", "appendix-orphan", "附录A", appxline[id], \
                      "附录 A entry " id " never appears in the body")
    }

    printf "SUMMARY|%d ERROR / %d WARN\n", nerr + 0, nwarn + 0
    exit (nerr > 0 ? 1 : 0)
}
