# Annotation Vocabulary and Item IDs

The single source of truth for every marker the four phases exchange. Nothing
else in this skill restates a state name or an index format; where a prompt and
this file disagree, this file wins.

It exists because the chain has one closure property worth checking
mechanically — **every PRELIMINARY item Phase 2 raises is resolved by Phase 3** —
and that check is impossible unless the items have IDs and the resolutions have a
fixed vocabulary. Prose can say "all items were resolved" whether or not they
were; a set difference cannot.

---

## Part A: Item IDs

Every `[PRELIMINARY]` item Phase 2 raises gets an ID:

```
P<section>-<n>
```

`<section>` is the Phase 2 section number the item lives in; `<n>` counts from 1
**within that section**. So `P5-1` is the first item in §5, `P13-6` the sixth in
§13. Numbering restarts per section, which is what makes an ID stable when
another section grows a row.

**The `P` prefix is load-bearing.** A bare `13-6` collides with a bit range
(`[13:6]`), a line span, and a date — a grep for it returns noise from three
other kinds of text. `P13-6` matches nothing else in an RTL analysis document.

Phase 3 may raise patterns Phase 2 missed. Those are **not** `P` IDs — they were
never in Phase 2's set, and merging them in would corrupt the closure check
below. They get:

```
D<n>
```

counted globally from 1 across the whole document.

---

## Part B: Index lines

Each phase writes **one line per index**, as the last lines of its output file:

| File | Line | Written by |
|---|---|---|
| `phase2_patterns.md` | `PRELIMINARY-INDEX: <id>,<id>,...` | Phase 2 |
| `phase3_behavior.md` | `BACKANNO-INDEX: <id>=<state>,<id>=<state>,...` | Phase 3c |
| `phase3_behavior.md` | `DISCOVERED-INDEX: <id>,<id>,...` | Phase 3c |
| `phase4_audit.md` | `BACKANNO-GAP: none` or `BACKANNO-GAP: <id>,<id>,...` | Phase 4 |

Format rules, all four lines:

- The line starts at column 1 with the exact prefix, including the colon.
- One space after the colon, then comma-separated entries with **no spaces**
  inside the list.
- An empty list is written `none`. It is never written as an absent line.
- The line appears exactly once per file.

**Why a line and not a table.** These are read by `rampup_lint.awk`. A table's
column count, alignment, bold markers and header wording all drift between runs
— every drift is a parser change. A fixed-prefix comma list does not drift, so
the lint stays twenty lines of awk instead of a Markdown parser, and a subagent
that gets the surrounding prose wrong still produces a checkable artifact.

---

## Part C: The four resolution states

`BACKANNO-INDEX` values are exhaustively one of:

| State | Means |
|---|---|
| `DEFINITE` | Behavioral evidence confirms Phase 2's classification; the item is settled |
| `REFINED` | Phase 2 was partly right; §8.2 carries the correction |
| `REJECTED` | Phase 2 was wrong; §8.2 carries the replacement |
| `NEEDS-HUMAN` | No flow trace can settle it; it becomes a question for Phase 4 |

There is no fifth state and no compound state. In particular there is no
`CONFIRMED` — an earlier version of this skill listed `CONFIRMED` as a state but
showed `✅ CONFIRMED → DEFINITE` in its example, and the example won: real output
used `DEFINITE` 61 times and `CONFIRMED` twice. One name per state, and the
examples below use exactly the names in this table.

`REJECTED`, not `REFUTED`, deliberately: `REFINED` and `REFUTED` share their
first three letters, so a careless grep for `REF` sweeps up both and a careless
reader conflates them. `REJ` and `REF` do not collide.

`DISCOVERED` is **not** in this value set. It is not a resolution — it marks an
item Phase 2 never raised, so it cannot resolve one. It lives in
`DISCOVERED-INDEX`, and mixing it into `BACKANNO-INDEX` breaks the set
difference in Part D by adding IDs the left-hand side never contained.

---

## Part D: The closure check

Phase 4's Pass 3h computes, over the ID sets:

```
BACKANNO-GAP = PRELIMINARY-INDEX  minus  keys(BACKANNO-INDEX)
```

and writes the result. `none` means every item Phase 2 raised has a resolution.
A non-empty result names exactly which items Phase 3 dropped.

Pass 3h **states no counts of its own**. A self-reported "all 23 resolved" is
unfalsifiable — it is the auditor grading its own arithmetic, and it reads
identically whether the audit counted or guessed. The set difference is
reproducible by anyone with the two files.

The reverse direction is checked too: an ID in `BACKANNO-INDEX` that is not in
`PRELIMINARY-INDEX` means Phase 3 resolved something Phase 2 never raised — a
typo'd ID, or a `D` item filed as a `P` item. The lint reports both directions.

---

## Part E: Phase 4 pass verdicts

Each audit pass in `phase4_audit.md` opens with one of:

| Marker | Means |
|---|---|
| `[PASS]` | Re-verified against RTL, matches the prior phase's claim |
| `[MISMATCH]` | RTL contradicts a prior phase's claim; the correction follows |
| `[CORRECTION]` | A prior phase's wording is imprecise; the rewording follows |

`[MISMATCH]` and `[CORRECTION]` differ in what a reader must do: a mismatch
means the earlier claim was **false** and anything derived from it is suspect; a
correction means the claim was true but stated in a way that misleads. Collapsing
them loses that, and a DV engineer reading the audit downstream needs it — a
false claim invalidates the features built on it, an imprecise one does not.

---

## Examples

Fictional module, one item per state, exactly the format above:

```markdown
### §5 Flow Control Classification

| ID | Pattern | Classification | Behavior Confirmation |
|---|---|---|---|
| P5-1 | `rx_credit` backpressure | Credit-Based `[PRELIMINARY]` | [PENDING Phase 3] |
| P5-2 | `tx_stall` backpressure | Busy-Gated `[PRELIMINARY]` | [PENDING Phase 3] |
```

Phase 2 ends with:

```
PRELIMINARY-INDEX: P5-1,P5-2,P10-1,P14-1
```

Phase 3c §8:

```markdown
| ID | Phase 2 Classification | State | Behavioral Evidence | Refinement |
|---|---|---|---|---|
| P5-1 | Credit-Based | DEFINITE | Credit decrements at foo_arb.sv:210, backpressure at credits==0; seen in Flows 1,2 | — |
| P5-2 | Busy-Gated | REFINED | Gate is the FIFO occupancy, not the FSM state (foo_arb.sv:88) | §8.2 row 1 |
| P10-1 | Error output is sticky | REJECTED | Cleared every cycle by foo_arb.sv:145; not sticky at all | §8.2 row 2 |
| P14-1 | `depth_p` dual-use | NEEDS-HUMAN | No flow reaches the second use; needs the designer | — |
```

Phase 3c ends with:

```
BACKANNO-INDEX: P5-1=DEFINITE,P5-2=REFINED,P10-1=REJECTED,P14-1=NEEDS-HUMAN
DISCOVERED-INDEX: D1,D2
```

Phase 4 ends with:

```
BACKANNO-GAP: none
```

---

## What this file does not do

It does not tell a subagent what to conclude, and it is not a shortcut for
reading the RTL. Every state above still has to be earned with behavioral
evidence and a line number; the vocabulary only fixes how the earned conclusion
is written down, so the next phase can find it and the lint can count it.

A subagent that cannot fit an item into these four states has found something
worth reporting in prose — not a reason to invent a fifth name.
