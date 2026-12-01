# Downstream Integration Pipeline

`phase4_audit.md` is the entry point for downstream verification planning skills:

```
phase4_audit.md  Synthesis / Preliminary Feature List
    │
    ├── Feature candidates from Phase 2 pattern tables (Phase 3 back-annotation verified)
    ├── Suspected defects from Phase 2 §14 (Phase 3 verified/refined)
    ├── Design rationale from Phase 2 §15 (Phase 3 behavioral evidence)
    └── Known unknowns from Phase 4 Synthesis / Known Unknowns ([NEEDS-DESIGNER] features)
    │
    ▼
extracting-verification-features
    │  Reads the audit document. Applies its own RTL reverse-scan to catch
    │  behaviors the four ramp-up phases missed. Structures each feature
    │  into a vPlan row with Feature_ID, Description, Verification_Goal.
    │  Every feature is tagged [RTL-only] unless spec fragments exist.
    ▼
assigning-verification-method (sim vs formal, unit vs higher level)
    ▼
planning-coverage-model (covergroups, SVA assertions — informed by pattern classification)
    │  Phase 2's pattern types (verified by Phase 3 back-annotation) directly inform Coverage_Method choice.
    │  Phase 2's corner case taxonomy directly maps to coverpoint bins.
    ▼
designing-tb-architecture (agent partitioning, checker strategy — informed by role + protocols)
    │  Phase 3's role classification informs agent partitioning.
    │  Phase 1's port groups inform interface agents.
    │  Fills Gen/Chk/Cov columns.
    ▼
auditing-vplan-traceability (cross-stage consistency check)
```

## Key downstream-read mapping

The VP flow reads specific sections of the ramp-up output for specific purposes:

| Ramp-up source | VP flow stage | What it provides |
|---|---|---|
| Phase 4 Synthesis / Preliminary Feature List | `extracting-verification-features` (all passes) | Primary feature source — each row becomes one or more vPlan rows |
| Phase 2 §1-§13 — Feature Candidates column (Phase 3 back-annotation verified) | `extracting-verification-features` (Pass 6: destructive questioning) | Corner case catalog from structurally-classified patterns, verified against observed behavior |
| Phase 2 §14 — Suspected Defects (Phase 3 verified) | `extracting-verification-features` (Pass 2: RTL reverse-scan cross-check) | Defects verified or discovered during behavior tracing |
| Phase 2 §15 — Design Rationale (Phase 3 behavioral evidence) | `assigning-verification-method` (static candidates) | Static-check candidates for parameter relations, now with behavioral evidence |
| Phase 3c §1-§7 — Module role, pipeline, backpressure, handshake | `designing-tb-architecture` (agent partitioning) | Role classification and protocol behavior inform TB structure |
| Phase 3c §8 — Back-annotation corrections | `reviewing-verification-plan` (review checklist) | Phase 2 corrections needed; items to confront with designer |
| Phase 4 Pass 3 — Cross-Phase Mismatches | `reviewing-verification-plan` (review checklist) | Items to confront with designer |
| Phase 4 Synthesis / Known Unknowns | `extracting-verification-features` (Pass 3: ambiguity marking) | Features tagged `[NEEDS-DESIGNER]` |
