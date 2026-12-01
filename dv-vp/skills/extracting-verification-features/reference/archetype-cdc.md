# Archetype: Clock Domain Crossing (CDC)

Domain checklist for the 5th pass. Applies to any module with multiple clock domains where signals cross between domains.

**Stackable**: often stacks with [archetype-reset.md] (RDC is its reset counterpart) and FIFO ([archetype-memory-cache.md], where an async FIFO is a classic CDC structure).

> **Honest scope note**: this checklist's **synchronizer taxonomy + per-type RTL functional checks** come from Litterick, "Full Flow Clock Domain Crossing – From Source to Si" (Verilab, DVCon) — fully verified from source text. But that paper's focus is on **how back-end physical implementation erodes synchronizer MTBF**, and it **does not contain** the core methodology of functional CDC verification (metastability-injection modeling, the CDC coverage model, SVA assertions for reconvergence/jitter). For that part it points to Litterick's DVCon 2006 paper — this skill **has not verified that 2006 paper**, so when you need metastability-injection/coverage details, go to the original source yourself and do not expand on them from this checklist.

## Synchronizer types + per-type functional checks (verifiable verbatim)

A CDC signal must first be classified into some synchronizer structure, and each structure has its own RTL functional checks:

- **2FF synchronizer** (single-bit level):
  - **No combinational logic** allowed on the CDC path
  - **No narrow pulse** allowed on the CDC signal (narrow pulse)
  - Data stability must be **greater than 2 active clock edges**
- **Parallel synchronizer / gray code** (multi-bit):
  - Source-domain data **must be gray-coded** (only one bit changes at a time)
- **Handshake synchronizer**:
  - Every req has an ack
  - Complete handshake req→ack→!req→!ack
  - Source-domain data must **stay stable until ack is seen**
- **Phase detection** (meso/plesiochronous): used for near-same-frequency cases.

## Division of labor across the three check types

1. **Structural checks** (static): identify all clock domains, CDC signals, and CDC paths; catch illegal combinational logic on a CDC path; classify each CDC into one of the synchronizer-protocol groups above.
2. **Functional checks** (simulation/formal): verify the functional items of each type above (data stability, single-bit gray change, handshake completeness).
3. **Formal**: prove CDC properties.

## Key insights

- **Metastability is "unobservable in RTL, gate-level simulation, and formal alike"** — so functional CDC verification relies on **structural correctness + synchronizer-protocol correctness**, not on directly "seeing" metastability. To observe the effect of metastability, you need dedicated **metastability-injection modeling** (details in the 2006 paper).
- Functional CDC verification is normally done **early at RTL** and is "necessary but not sufficient" — the back end must still run netlist-level CDC + STA, because synthesis/P&R/CTS erode synchronizer MTBF.
- The paper does not settle whether CDC should be verified at the unit or the SoC level; in general, verify synchronizer structural correctness at the unit level and leave cross-block CDC to the integration level.

## Reverse-scan hints

A CDC spec usually only states "the signal goes from domain A to domain B" and almost never covers: which synchronizer is used, the data-stability requirement, whether multi-bit is gray-coded, the handshake protocol. **On the 2nd reverse pass, any signal passing between two different-clock `always_ff` blocks, or any combinational logic on a CDC path, is a high-risk feature.** It is highly structural and the best fit for a dedicated CDC tool + formal.
