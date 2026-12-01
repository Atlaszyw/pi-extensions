# Verification Plan Review: Industrial Practice

Backing for the review stage. How real teams run a vPlan review, what the gate looks
like, and what the published evidence says about whether reviews actually catch anything.

**Provenance.** **[A]** traceable to a standard, consortium doc, or published paper with
data; **[B]** a named practitioner's or one company's stated experience; **[C]** disputed
or origin-mismatched — reported as a question, not a rule. Numbers were verified against
primary source text.

---

## Review catches bugs — the public evidence

Most sign-off data is private. OpenHW's CV32E40P is the rare public case: they published
how every RTL issue found before RTL Freeze was actually discovered.

| Found by | Count | Note (their words) |
|---|---:|---|
| Simulation | 18 | *see breakdown below* |
| **Inspection** | **13** | **"Human review of the RTL"** |
| Formal Verification | 13 | "includes both Designer and Verifier use of FV" |
| Lint | 2 | |
| Unknown | 1 | |
| **Total** | **47** | over ~1 year, 2020-02-27 → RTL Freeze |

And the simulation column breaks down further:

| Simulation method | Count |
|---|---:|
| Directed, self-checking test | 10 |
| Step & Compare (vs. ISS) | 6 |
| Constrained-Random | 2 |

— OpenHW Group, CV32E40P User Manual §Verification. **[A]**

**Human inspection found as many issues as formal verification, and more than every
simulation method except directed tests.** For a flow whose whole premise is that escape
bugs come from what the spec never said, this is the strongest available justification for
treating review as a real stage rather than a formality.

**Read the constrained-random number carefully, though.** CR finding only 2 of 47 does
*not* mean CR is ineffective. OpenHW's own account is that directed tests came first and
CR (`corev-dv`) was adopted *later*, specifically because directed stimulus could not
close coverage:

> "Early regressions using our library of human-generated test-programs plus the RISC-V
> architectural test-suite yielded lower than expected coverage results." … "CORE-V-VERIF
> has a set of manually written test-programs which do a reasonable job of exercising all
> major features of the DUT. Closing coverage (both code and functional) requires a lot
> more stimulus."
> — Mike Thompson (OpenHW), Verification Futures UK. **[A]**

So the honest reading is: **directed tests and inspection find bugs early; CR closes
coverage later.** They are sequenced tools, not competitors — and a plan that budgets only
for CR will find its bugs late.

---

## Two review gates, not one

OpenHW mandates a review call before a vPlan may merge, **and a second review of the
coverage-annotated plan after execution**:

> "a similar procedure should be followed for reviewing final vplan annotation after the
> vplan is fully executed."
> — OpenHW Group, *Verification Planning 101*. **[A]**

The second gate is the one most teams skip, and it is the one that catches the plan that
was fine on paper but whose coverage never bound to anything. In this flow those two gates
are **Stage 5** (plan review) and **Stage 7** (closure review of the annotated plan).

## The designer is a required attendee, not an invitee

OpenHW names three mandatory roles on the review call:

> "Add the following people as required attendees: Verificaiton plan owner, Desiger
> responsbile for DUT feature being verified, Verification lead for project" *(typos in
> original)*
> — OpenHW Group, *Verification Planning 101*. **[A]**

The review is tracked as a GitHub Issue and announced on a public channel — the process is
structural, not goodwill.

**Why it is structural:** the verifier/designer spec-divergence failure mode is well
documented, and the mitigation is repeated face-to-face review of *assumptions*, not a
single sign-off meeting:

> "All of the assumptions should be reviewed by the verification team with the designers
> such that there are no surprises late in the project and such that the team has a chance
> to challenge any bad assumptions. For this review to have the best effect face to face
> meetings are crucial and it is common to have several reviews to cover all the
> assumptions before alignment is reached."
> — Ehlers, Vargas (Freescale), Carzola (Cadence), *Best Practices in Verification
> Planning*, DVCon. **[A]**

A concrete instance of the divergence and its resolution:

> "Random combinations of legal constraints on register values can lead to illegal
> configuration sequences causing test failures. This may be due to an ambiguity between
> specification and implementation. The system architects in conjunction with the software
> lead can help define the acceptable behavior and remove ambiguity. Without the review
> team in place, such an issue would take much longer to resolve."
> — Synopsys Professional Services. **[A]**

---

## How to interrogate a feature

Verilab's three-criterion toolbox, applied per planned feature:

> "**Analysis Toolbox — Correctness:** Is this valid? **Precision:** Is this specific?
> **Completeness:** Anything missing?" … "Avoid: Testbench Implementation (the HOW) … Do:
> DUT Mindset (the WHAT and WHY)."
> — Verilab, *Proven Strategies for Better Verification Planning*, DVCon 2022. **[A]**

The second half is the one worth enforcing in the meeting: a review that drifts into *how
the testbench will implement this* has stopped reviewing the plan. Park implementation
questions and return to what the DUT must do and why.

## Brainstorming the feature list

The "yellow sticky" session, from Peet James's *Verification Plans: The Five-Day
Verification Strategy* via the Siemens Coverage Cookbook, with concrete mechanics:

> "you give post-it notes to a team who take 20 min to extract out requirements onto yellow
> stickies and then stick them all up on a white board for grouping into further
> categories" … "It is best if this is done by a series of meetings each of which targets a
> particular design area… and lasts for a fixed length of time (1 hour, every morning next
> week at 9am) and with a goal (50 requirements)."
> — Siemens/Mentor Coverage Cookbook. **[A]**

And the team must be cross-functional:

> "it is best if this is done by a cross functional team staffed by architects, designers,
> firmware and verification engineers" — absent which "various subsets of the design intent
> are easily missed." **[A]**

Note the shape: **short, repeated, time-boxed, with a numeric target** — not one long
meeting. That structure is what makes the exercise generative rather than a document
walkthrough.

---

## What the plan review costs and returns

> "In our experience, a meaningful verification planning process may add 10% to 20% to the
> verification frontend. But in return the verification planning investment can save 10% to
> 40% in the overall verification schedule, plus recover the planning costs, plus provide
> reduced direct effort around verification implementation and closure by at least 20%."
> — Ehlers, Vargas, Carzola, DVCon. **[B]** — explicitly prefaced *"In our experience"*;
> this is one company's figure, not an industry measurement. Quote it as Freescale's
> experience or not at all.

---

## Sign-off gates

**OpenHW's RTL Freeze** used three parallel GitHub-tracked checklists (Design,
Documentation, Simulation Verification), each individually signed off, with explicit
closure language — "This issue can be closed when all items in the Checklist are
signed-off by you or your delegate." Verification checklist items included:

> "Ensure all cover-properties attributed to a Vplan item," "Ensure all cover-groups
> attributed to a Vplan item," "All RISC-V Compliance tests run and passing."
> — OpenHW Group, cv32e40p issues #590/#591/#593. **[A]**

Two of three items are **traceability** assertions, not coverage percentages —
the same claim this flow's lint checks mechanically (`gap-no-coverage`, orphan detection).

**Intel's formal-only sign-off**, four criteria:

> "1. 100% functional coverage reached. No assertion failures evaluated in any functional
> cover trace. 2. 100% COI and Reachability coverage reached with waivers (for dead code,
> etc.) 3. All assertions are either fully proven or bounded proven with sufficient bounds.
> 4. No conflict in FV constraints."
> — Intel, *A Coverage-Driven Formal Methodology for Verification Sign-off*, DVCon US 2019.
> **[A]** *(these are the four already in this skill's sign-off sheet)*

**Google** requires a five-layer formal coverage stack before calling a block tape-out
worthy, and explicitly rejects proof pass/fail as sufficient:

> "The COI coverage is only a structural check… it is not sufficiently accurate to make the
> call."
> — Google, DVCon Taiwan 2023. **[A]**

**A flattened coverage curve is a formal trigger, not a waiver.** When coverage plateaus
below 100%, the move is to prove the remainder unreachable rather than quietly excluding
it. **[B]** *(reported secondhand via analyst coverage of Cadence vManager, not a primary
vendor doc)*

---

## Clean sign-off still lets bugs through

Two documented cases where coverage-driven sign-off passed and silicon did not:

> "UVM Bench: Bug escaped! | Formal Bench: Found bug the first day" — Google, DVCon Taiwan
> 2023 (formal bench used 9.5× fewer lines and ran 286× faster on that block). **[A]**

> "a unique corner case bug had escaped verification and was seen on silicon in the lab…
> The whole process of reproducing the post-silicon bug [in formal] completed in under an
> hour."
> — Faraday/Mentor, *Every Cloud — Post-Silicon Bug Spurs Formal Verification Adoption*,
> DVCon. **[A]**

Industry-wide context, from the longest-running survey:

> "only 14% of ASIC/SoC projects achieved first-silicon success — the lowest figure in more
> than twenty years of tracking this data."
> — Wilson Research Group study (2024 data), published by Siemens. **[A]** *(large-N but
> vendor-sponsored and self-reported)*

Earlier editions name the root causes: "design errors are the leading cause of functional
flaws… In addition, problems associated with changing, incorrect, and incomplete
specifications are a common theme." Incomplete specification is precisely what pass-2
RTL reverse-scan and the `[RTL-only]` confrontation exist to attack.

---

## Review failure modes — and an honest caveat about the data

The quantified inspection literature everyone cites in EDA training is **software-origin**
(Fagan at IBM, 1976, and its successors). No hardware-verification replication was found.
Use it as a prior, not as evidence about RTL:

- Fagan reported design/code inspection located **82%** of all errors in one product; a
  later study reported **93%**. **[C]** *(software-origin — flag whenever citing)*
- The classic recipe: ~4-person team, ≥1 hour individual preparation, meeting capped near
  **2 hours** because "longer durations tend to reduce the efficiency of the team."
- A measured yield collapse when rushed: "defects found per thousand lines of code dropped
  from **50 to 15** when the pace of inspections increased from **150 to 450 lines per
  hour**." **[C]** *(software-origin)*
- Named dysfunctions: "Inspection meetings lose their focus, wander into interesting
  discussions about technical solutions, and fail to cover the scheduled material." /
  "Participants do not prepare adequately prior to the inspection meeting." / "The project
  schedule doesn't leave room for inspections, so they are cut when time pressures mount."
  — Wiegers. **[B]**

**Genuinely disputed: does the meeting find the defects, or does the preparation?** A field
study found "90% of the defects were found during the preparation phase, leaving only 10%
discovered during the meeting," and a controlled experiment found meeting-based review
"was significantly more costly… but… did not find significantly more defects [though it]
was significantly better at reducing the level of false positives." **[C]**

This fork has a practical consequence worth deciding explicitly: if most detection happens
in preparation, then **circulating the plan with a mandatory prep window matters more than
lengthening the meeting**, and the meeting's real job is resolving disagreements and
killing false positives. That is consistent with what OpenHW does structurally — the
artifact is public and reviewable asynchronously; the call exists to reach alignment.

Verification-specific practitioner opinion puts the blame upstream of meeting mechanics
anyway:

> "That comes down to the number one problem is this – it's poor verification planning.
> It's that simple." — Harry Foster (then Chief Verification Scientist, Mentor). **[B]**

---

## What industry does *not* publish (verified absent)

Recording these so future work does not re-search them or, worse, invent them:

- **No stage-by-stage escape breakdown** ("% of gaps caught at plan review vs. simulation
  vs. post-silicon"). The Wilson data gives overall respin root causes only.
- **No Accellera standard governs vPlan review or sign-off.** UCIS covers coverage *data
  interchange between tools*, not review process, reviewer roles, or thresholds.
- **No hardware-specific numeric regression-pass-rate sign-off criterion** (e.g. "≥95% for
  N consecutive runs") was found in any hardware source. Figures of that shape circulate
  only in generic software-QA content.
- **No published description of distributed/multi-site review governance** — who holds
  approval authority across time zones, async review tooling. Only vendor marketing claims.
- **No named sign-off approval authority** (verification manager vs. chief architect vs.
  program manager) described as a formal role-based gate; sources describe dashboards, not
  who holds the pen.
- Percentages circulating for "action items with no owner die" trace to content-marketing
  blogs with no primary study. **Excluded as folklore.**

---

## Sources

- OpenHW Group, *Verification Planning 101* —
  https://github.com/openhwgroup/core-v-verif/blob/master/docs/VerifPlans/VerificationPlanning101.md
- OpenHW Group, CV32E40P User Manual §Verification (the 47-issue breakdown) —
  https://docs.openhwgroup.org/projects/cv32e40p-user-manual/en/latest/verification.html
- OpenHW Group, RTL Freeze checklists — github.com/openhwgroup/cv32e40p issues #590, #591, #593
- Ehlers, Vargas (Freescale), Carzola (Cadence), *Best Practices in Verification Planning*,
  DVCon — https://dvcon-proceedings.org/wp-content/uploads/best-practices-in-verification-planning.pdf
- Verilab, *Proven Strategies for Better Verification Planning*, DVCon 2022 —
  https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf
- Intel, *A Coverage-Driven Formal Methodology for Verification Sign-off*, DVCon US 2019 —
  https://dvcon-proceedings.org/wp-content/uploads/a-coverage-driven-formal-methodology-for-verification-sign-off.pdf
- Google, *Formal Sign-off Methodology for IP Blocks*, DVCon Taiwan 2023 —
  https://dvcontaiwan.org/wp-content/uploads/2023/08/Paper-2.5-Formal-Sign-off-methodology-for-IP-blocks_paper.pdf
- Faraday/Mentor, *Every Cloud: Post-Silicon Bug Spurs Formal Verification Adoption*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/every-cloud-post-silicon-bug-spurs-formal-verification-adoption.pdf
- Siemens/Mentor Coverage Cookbook (Peet James brainstorming method) — Verification Academy
- Synopsys Professional Services, functional verification white paper —
  https://www.synopsys.com/apps/docs/pdfs/sps/functional_verification_wp.pdf
- Wilson Research Group / Siemens, first-silicon success data —
  https://blogs.sw.siemens.com/verificationhorizons/2025/09/03/why-first-silicon-success-is-getting-harder-for-system-companies/
- Fagan-lineage inspection data (**software-origin**), CMU/SEI-93-EM-7 —
  https://www.sei.cmu.edu/documents/1561/1993_011_001_16127.pdf

**See also:** [SKILL.md] §Sign-off criteria (the fillable sheet) and §I Priority alignment ·
[verification-planning] `reference/coverage-closure.md` (the annotated-plan review at Stage 7) ·
[auditing-vplan-traceability] (what the machine checks before the humans meet).
