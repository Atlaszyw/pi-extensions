# Archetype: Reset / Reset Domain (Reset / Reset Domain)

Domain checklist for the 5th pass. Applies to any module with reset distribution — multiple reset sources, asynchronous reset, reset interacting with clock domains.

**Stackable**: nearly every sequential module has a reset, so this checklist often stacks with other archetypes. It complements [rtl-reverse-scan.md] (the 2nd pass already caught "registers left uninitialized after reset") and [archetype-control-arbiter.md] (reset is a deadlock escape path) — this checklist fills in the **upstream structural causes**.

## Contents
- The four attributes of a reset domain
- Three-stage verification (structure / X-propagation / formal)
- Concrete checks
- Reverse-scan hints

## The four attributes of a reset domain

For each reset signal, first fix these four attributes (a mismatch on any attribute is its own class of feature):
- **Type**: synchronous / asynchronous
- **Polarity**: active-high / active-low
- **Reset value**: set (→1) / reset (→0)
- **Top-level reset source**: which top-level signal drives this reset

## Three-stage verification (engine division of labor)

Source: Kwok/Viswanathan/Yeung, "Addressing the Challenges of Reset Verification in SoC Designs" (Mentor, DVCon) — fully verified from source text. The methodology part is trustworthy; its results section is a Questa tool advertisement, so strip it out.

1. **Static analysis** (RTL only): synthesize the reset tree and classify each reset's sync/async, polarity, set/reset. Finds structural errors — needs no stimulus.
2. **X-propagation simulation** (silicon-accurate X semantics): catch uninitialized elements, covering X-pessimism and X-optimism in `if`/`case`/conditional assignments. This stage corresponds to the "uninitialized register → X propagation" of the 2nd reverse pass.
3. **Formal**: prove reset-source-to-destination connectivity, X-pessimism/optimism, and whether a reset unit gets contaminated by X.

## Concrete checks (each is one feature)

**Structural class (statically checkable)**:
- The same reset signal is synchronous to clk1 but asynchronous to clk2 — mixed use
- A reset is both active-high and active-low / both synchronous and asynchronous / spec conflicts with usage
- A reset signal used as data

**Functional class (needs simulation/formal)**:
- **Asynchronous reset release** missing a synchronizer → violates recovery time → metastability
- **Asynchronous set + reset overlap** race condition
- **RDC (Reset Domain Crossing)**: source and destination in the **same clock domain** but in **different reset domains** — still goes metastable. This is the most hidden case; a pure CDC check cannot catch it (real customer design: 25766 same-clock RDCs)
- CDC with wrong polarity/clock (a CDC structural check with the wrong polarity will miss it)
- **Reset release/de-assertion sequencing**: when resetting in phases to avoid a power surge, the reset pulse must be ≥3 cycles, otherwise the DFF gets contaminated
- Synchronizer reconvergence, glitch on reset release

## Reverse-scan hints

A reset spec usually only states "registers return to their initial value after reset" and almost never covers: the interaction of multiple reset sources, RDC, synchronization of asynchronous reset release, the timing requirements of reset release/de-assertion sequencing. **RDC is especially a spec blind spot** — on the 2nd reverse pass, any signal passing across reset domains, or multiple `always_ff @(... or negedge rst_x)` using different rst, should be listed as a high-risk feature. The "reset-in-flight" of the 6th destructive-questioning pass expands here into a full checklist.

## Engineering case references

**"Multi-Domain Verification: When Clock, Power and Reset Domains Collide" (Yeung, Marschner, Mentor; Kaowen Liu, MediaTek — DVCon US 2015) — fully verified from source text (3 real MediaTek blocks, 4 named bugs).** The high-value case: bugs that a single-domain (CDC-only or RDC-only) flow provably **misses** because clock, power, and reset interact:

- An **isolation/gating control signal from a different clock domain injects its own CDC** — the control signal is itself a crossing bug.
- A **reset tree crossing a power domain** leaves a domain unresettable when that power domain is off; a reset-disable control from another power domain means reset can't re-init after a power cycle.
- A **CDC reconvergence gated by a power-domain on/off state** — the check that applies depends on power state.
- Gating insight: a clock-gated / retention register is stable, so its CDC/RDC is a non-issue — power state changes *which checks even apply*. Verify in 3 phases: structure → control → crossing.

**"A Specification-Driven Methodology for the Design and Verification of Reset Domain Crossing Logic" (Viswanathan, Takara, Kwok, Ahmed, Mentor — DVCon) — verified from source text (vendor methodology; case data thin).** Precise RDC definition: data-dependent registers in the **same clock domain** driven by **different reset signals** — "if rstn1 is asserted while rstn2 is not, the async output of dff1 causes metastability on dff2." Turns reset verification into a requirements-traceable, coverage-closed flow (DO-254 / ISO 26262): map each structural RDC check to a UCDB covergroup bin; 100% testplan items = requirement done. Reset pulse must be ≥3 cycles or dff2 is corrupted before dff1 resets.
