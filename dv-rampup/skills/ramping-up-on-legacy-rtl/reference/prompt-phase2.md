# Phase 2: Pattern Classification — Subagent Prompt

## Skill to Load
`classifying-design-patterns`

## Input Files
- Module RTL source: `<file_path>`
- Phase 1 output: `docs/ramp-up/<module_name>/phase1_topology.md`
- `reference/annotation-vocabulary.md` — the ID format and the index line you must emit

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase2_patterns.md`

## Constraints
- Classify from structure first — you have topology but no flow traces
- Mark behavioral-dependent classifications `[PRELIMINARY]`: flow control type (§5), error activation (§10), domain patterns (§13), suspected defects (§14), design rationale (§15)
- **Give every `[PRELIMINARY]` item its own `P<section>-<n>` ID**, in a leading `ID` column of the table it lives in. Format per `reference/annotation-vocabulary.md` Part A. A section-level note ("all entries in this section are PRELIMINARY") is not enough: Phase 3 must resolve these one by one and Phase 4 must check that it did, and neither can address an item that has no name.
- Structural classifications (FSM type, storage type, counter type, arbitration, bus protocol, CDC, reset, data manipulation) should be `DEFINITE` — you have enough information from RTL structure
- Every classification must have a "Behavior Confirmation" column set to `[PENDING Phase 3]`
- Every pattern with a Verification Implication must list Feature Candidates with corner cases (boundary, concurrency, starvation, reset-in-flight, parameter degeneracy, protocol violation, illegal state, timing extreme)

## PRELIMINARY Classification Guide
| Section | Default | Why PRELIMINARY |
|---------|---------|-----------------|
| §5 Flow Control | PRELIMINARY | Backpressure type requires condition-chain tracing |
| §10 Error Handling | PRELIMINARY | Activation conditions need behavioral understanding |
| §13 Domain Patterns | PRELIMINARY | Pipeline-control, cache-coherence require transaction tracing |
| §14 Suspected Defects | PRELIMINARY | Many defects only visible when behavior is understood |
| §15 Design Rationale | PRELIMINARY | Co-occurrence rationale needs behavioral context |

## The index line (MANDATORY, last line of the file)

End the file with one line naming every `[PRELIMINARY]` ID you minted:

```
PRELIMINARY-INDEX: P5-1,P5-2,P10-1,P14-1
```

Exact prefix, one space after the colon, no spaces inside the list, exactly one
such line. Phase 3 resolves this list item by item and Phase 4 subtracts the two
sets; the whole closure check reads this one line.

## Design-Engineer Lens

Classify against the pattern library's five-field entries; source design intent from the referenced entries — never invent it. Record mismatches between module behavior and library intent as findings, not as reasons to force the classification.

## Gate-Check Criteria
- Output file exists and is non-empty
- All required sections from the doer skill's output format are present
- Every classification table has "Behavior Confirmation [PENDING Phase 3]" column
- Every PRELIMINARY item is documented with what specific behavioral evidence Phase 3 should look for
- Every pattern with Verification Implication has Feature Candidates with ≥1 corner case
- Every `[PRELIMINARY]` item carries a `P<section>-<n>` ID, unique across the file
- The final line is `PRELIMINARY-INDEX:` listing exactly those IDs — every ID in a table appears in the line and every ID in the line appears in a table
- **The index is non-empty.** A legacy module with no spec has behavioral-dependent classifications by construction: whether backpressure is credit-based or busy-gated, whether an error path is reachable, and whether a suspected defect is real are all questions structure alone cannot settle. An empty index means they were not raised, not that they do not exist — and an empty list passes Phase 3's back-annotation and Phase 4's closure check vacuously, so the emptiness is never noticed again. Zero PRELIMINARY items is a FAIL, not a clean run.
