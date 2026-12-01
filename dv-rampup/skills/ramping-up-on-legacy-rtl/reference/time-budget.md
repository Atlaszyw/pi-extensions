# Time Budget

For a module of ~2000 lines:

| Phase | Time | Accumulated understanding | Feature output |
|-------|------|--------------------------|----------------|
| 1: Topology | 30 min | Every port, parameter, clock, and FSM register located | — |
| 2: Patterns (structural) | 30-45 min | Every design pattern classified structurally; behavioral-dependent items flagged PRELIMINARY; corner cases enumerated | Feature candidates per pattern |
| 3a: Flow Discovery | 15-20 min | Candidate flows identified with entry conditions and RTL regions | Flow inventory, PRELIMINARY resolution plan |
| 3b: Parallel Flow Tracing | 15-30 min wall-clock (N agents in parallel) | Each flow traced end-to-end; PRELIMINARY evidence collected | Per-flow trace files |
| 3c: Aggregation + Back-Annotation | 45-75 min | Cross-flow synthesis; backpressure/pipeline/handshake/role analysis; all Phase 2 classifications back-annotated | phase3_behavior.md with §8 |
| **Phase 3 total** | **1.5-2.5 hours** | | |
| 4: Audit + Feature List | 45-90 min | All claims verified against RTL; back-annotation gaps documented; structured feature list ready for VP ingestion | Structured Preliminary Feature List |

Phase 3 is three serial steps but the fan-out in 3b is parallel — wall-clock for 3b is the slowest single flow trace (~15-30 min for a complex flow), not the sum. The orchestrator dispatches all N trace agents in one message and waits for all to complete.

Total wall-clock: ~3-5.5 hours, with the distribution shifted toward behavior (which now carries back-annotation synthesis and benefits from parallel flow tracing).
