# Placeholder Conventions

The DV MAS is produced unattended, from RTL analysis and a vPlan, with no
designer and no team wiki in the loop. Anything the inputs cannot answer is
marked, never guessed and never silently omitted. Every marker is then
collected into 附录 A so one person can answer a whole column in one sitting.

## The three markers, and nothing else

| Marker | ID prefix | Means | Typical origin |
|---|---|---|---|
| `[NEEDS-TEAM:T<nn>]` | `T` | Organisational fact nobody can derive from the design | VIP release version, VIP folder path, component vendor, macro naming convention, print-switch naming |
| `[NEEDS-DESIGNER:D<nn>]` | `D` | Design intent that only the designer knows | `phase4_audit.md` Synthesis / Known Unknowns, PRELIMINARY items Phase 3 back-annotation could not settle |
| `[RTL-inferred:R<nn>]` | `R` | Stated by this document but inferred from RTL, with no spec confirming it | Every assumption in 6.3 in a legacy run, by default |

Do not invent a fourth type. `dvmas_lint.awk` reports anything else as
`placeholder-malformed`, including a bare `[NEEDS-TEAM]` with no ID.

`[RTL-inferred:*]` is not "missing information" in the way the other two are —
the document does state a value. It is still a 附录 A entry, because the
designer is the only party who can promote it from inference to fact, and an
inference nobody was ever asked to confirm is how a wrong assumption reaches
tape-out.

## ID rules

- Prefix by type, then a zero-padded two-digit counter: `T01`, `D07`, `R12`.
- Unique across the whole document. Counters do not restart per chapter.
- Reuse the same ID when the same question blocks several sections — one
  question, one 附录 A row, several occurrences in the body. The lint checks
  set membership, not occurrence count.

## ID bands: who may mint which numbers

Five subagents mint IDs in parallel, each writing its own `_work/` file, none
able to see the others. If they all counted from `01` they would collide, and
nothing downstream could tell a collision from the deliberate reuse the previous
rule mandates. So the counter space is partitioned. Mint only inside your band:

| Task | Band | Example |
|---|---|---|
| task 0 — interface contracts | `01`–`09` | `D03` |
| task 1a — boundary | `10`–`19` | `T12` |
| task 1b — checking | `20`–`29` | `R21` |
| task 1c — stimulus | `30`–`39` | `D34` |
| task 1d — standalone | `40`–`79` | `R58` |
| task 2 — convergence | `80`–`89` | `D81` |
| task 3 — assembly | `90`–`99` | `T95` |

The three types share the partition rather than each having their own: `T12`,
`D12` and `R12` are three different questions, and all three belong to task 1a.
Task 1d gets the widest band because 6.3 marks every assumption it records.

Because the bands are disjoint, **an ID that appears in two `_work/` files is
never a collision — it is always a carry-forward**: one task minted it and
another quoted the field it marks. Reuse it, never renumber. An out-of-band ID
means the task that minted it broke this rule; report it, do not repair it.

## Who writes the 附录 A row

Every task that writes a `_work/` file — task 0, 1a, 1b, 1c, 1d and task 2 —
ends it with a `## 占位符待汇总` section: one row per ID **it** minted, in the
附录 A column format below, and the heading with an empty table when it minted
none. Task 3 has no `_work/` file; it merges those six sections into 附录 A and
adds its own rows there directly. It cannot invent 缺什么, 找谁 or 为什么需要 for
a placeholder it did not create, and a body placeholder with no 附录 A row fails
the lint with `placeholder-unregistered`.

A task that only *quotes* an ID another task minted writes no row for it — one
question, one row, written by whoever minted it.

The heading is `## 占位符待汇总`, not `## 附录 A 片段`: the lint matches the real
appendix by the prefix `附录 A`, so a fragment named that way would be silently
absorbed into the appendix it is only a source for.

## 附录 A format

A single `## 附录 A 出征清单` heading, followed by one table:

| ID | 层 | 缺什么 | 找谁 | 为什么需要 | 阻塞哪一节 |
|---|---|---|---|---|---|
| T01 | 边界层 | (what is missing, one line) | (which role answers it) | (what breaks without it) | 7.1.2 |
| D04 | 检查层 | (what is missing, one line) | (which role answers it) | (what breaks without it) | 7.1.5 |

The rows above are illustrative placeholders, not content to copy.

**Order rows by 层, not by chapter number.** The point of the appendix is to
finish one interlocutor in one conversation. Sorting by chapter number scatters
the same person's questions across nine chapters and guarantees a second round
trip. The 阻塞哪一节 column preserves the chapter link for anyone who needs it.

## What the lint checks

- Every `[TYPE:ID]` in the body has a 附录 A row with that ID
  (`placeholder-unregistered`).
- Every 附录 A row's ID occurs at least once in the body (`appendix-orphan`).
- A body placeholder with no 附录 A heading at all (`appendix-missing`).
- Any marker not matching the three exact forms (`placeholder-malformed`).

Run it with `bash dvmas.sh lint <dv_mas.md>`.
