# Coverage Closure and Progress Tracking

Backing for **Stage 7**. Check-in is where the plan starts being *used*; this file is
about the loop that runs from there to sign-off — how to read the metrics, how to
classify a coverage hole before spending stimulus on it, and how to tell convergence
from exhaustion.

**Provenance.** Findings are marked by tier per the house convention: **[A]** traceable
to a standard, consortium doc, or published paper with data; **[B]** a named
practitioner's stated experience; **[C]** tool-dependent or disputed — reported as a
question to settle against your own tool, never as a rule. Every number below was
verified against the primary source text, not a search summary.

---

## Classify the hole before you write a test

The default reflex — "coverage is short, write more stimulus" — is wrong most of the
time. Samsung's Memory Division published the breakdown of every hole in one production
IP:

| Category | Count | Share | What it actually is |
|---|---|---|---|
| **Missed exclude bins** | 184 | 72% | Bins defined as coverable that are *not* coverable. They can never fill, so they block 100% forever. |
| **Missing bins** | 36 | 14% | Bins that should exist but were never defined. **Invisible to hole analysis** — nothing reports them. |
| **Uncovered bins** | 35 | 14% | The genuine article: reachable, defined, just not stimulated yet. |
| **Total holes** | 255 | | |

> "Out of 255 total coverage holes, 14 and 22 'missing bins' were detected respectively,
> which represents a proportion of 14.1%. The remainder are … scenario deficiencies, and
> 184 'missed exclude bins' required exclusion."
> — Lee, George, Park, An, Cheong, Yoo (Samsung Memory Division), *Tackling Missing Bins*,
> DVCon. **[A]** — one IP, one team; the *magnitude* may not generalize, the *categories* do.

**Only ~14% of the holes were a stimulus problem.** The other 86% were defects in the
coverage model itself — either over-defined (bins that cannot fill) or under-defined
(bins that were never written). This is the published corroboration of the flow's
standing position: a coverage gap is a **model defect until proven otherwise**.

So the first question at a hole is never "which test do I write?" but:

1. **Is it reachable at all?** If not, it is an exclusion — and an exclusion is a claim
   that needs review, not a checkbox (see *Waivers* below).
2. **Is it even defined?** If the scenario has no bin, the report shows no hole. This is
   the dangerous class, because the metric looks *better* the worse the model is.
3. **Only then**: is it defined, reachable, and un-stimulated? That is the one case where
   more or better-biased stimulus is the answer.

### The invisible class

A model that is not *collectively exhaustive* produces no hole at all:

> "The most important part of MECE from a verification point of view is to be
> collectively exhaustive… If something is missing from the model, it does not appear as
> a coverage hole, it's simply invisible. That's a serious flaw, as a bug may slip through
> as a result of functionality not being hit."
> — Sprott & Marriott (Verilab), *Navigating the Functional Coverage Black Hole*, DVCon. **[B]**

Nothing in the coverage report can surface this class. The only instruments that can are
upstream: the pass-2 RTL reverse scan (behaviour with no spec origin), the code-vs-functional
asymmetry (see [SKILL.md] §Feedback Loop), and human review of the model.

### Making the invisible visible

One published technique inverts the problem: instead of declaring exclusions statically
in the tool, encode the exclusion as a **function evaluated before sampling**, so that
when excluded data actually arrives the tool can report it.

> "This new functionality provides detailed log information when missing bins occur. This
> saves the verification engineer's time in determining whether 'missing bins' are
> reachable."
> — Samsung, *Tackling Missing Bins*. **[A]**

The value is that a wrong exclusion becomes a runtime event instead of a silent
subtraction from the denominator. Given that 72% of that team's holes were wrong
exclusions, this is the highest-yield instrumentation in the whole loop.

---

## Diminishing returns are measurable, not a feeling

Re-running an unchanged regression has a published cost curve. Samsung Electronics and
Cadence measured it on a production SoC interconnect:

| Regression effort | Runs | CPU-hours | Coverage reached |
|---|---|---|---|
| First 20 iterations | 5,480 | 33,751 | 94.84% |
| **+4 more iterations** | +1,096 | +7,408 | **+1.43 pp** (→ 96.27%) |
| Total brute force | 6,576 | 41,158 | 96.27%, plateaued |
| ML-guided targeting instead | 772 | 8,362 | **100%** |

> "the first 20 iterations (5,480 runs, 33,751 CPU hours) covered 94.84 % of the bins, and
> the additional four iterations (1,096 runs, 7,408 CPU hours) newly covered only 1.43 % of
> the bins."
> — Kwon, Ha, Kim, Choi, Cha, Kim, Kang *et al.* (Samsung + Cadence), *Functional Coverage
> Closure in SoC Interconnect Verification with Iterative Machine Learning*, DVCon. **[A]**

The transferable lesson is **not** "use ML." It is that the last few percent cost
disproportionately, and that the money is better spent *aiming* than *repeating*: 20% of
the CPU time, spent on targeted stimulus, beat the brute-force plateau outright.

**The operational rule:** track the *incremental* coverage contribution of each regression
separately from the cumulative number. When increments approach zero, more seeds of the
same distribution will not close the gap — that is the signal to bias the constraints or
write directed stimulus, not to extend the run. Adjust the constraint knobs before
resorting to fully directed tests:

> "Run tests with multiple random seeds until cumulative coverage flattens off" /
> "adjust the knobs used in the constraints to tighten up random distributions rather than
> resorting to very specific directed tests."
> — Doulos, CDV methodology guide. **[B]**

This is exactly why Stage 7 treats the biasing loop as the routine rather than the
exception.

---

## Test grading / ranking

Coverage grading ranks tests by unique coverage contribution, so a regression can be
pruned to the subset that actually carries the metric (VCS: `urg -dir <*.vdb> -grade
-metric group`; Cadence vManager has an equivalent run-ranking).

**The pitfall that matters:** grading results are only meaningful against a *stable*
testbench and DUT. Change the constraints and the seed→stimulus mapping changes, so a
previously "good" seed is no longer good:

> "if your test bench is constantly in development and changing, using the same seed that
> gave you good coverage before may not do so again since the randomization may have been
> affected by the changes."
> — art-of-verification (practitioner blog). **[B]**

Practical consequence: grade **late**, re-grade after any constraint change, and never
let a graded subset become the only regression that runs — it is optimised for the
coverage you already have, which by construction excludes the holes you have not yet
modelled.

*Not verified:* commonly-quoted prune ratios ("grading removes N% of a suite") could not
be traced to a primary source. Measure it on your own suite rather than budgeting against
a number from a slide.

---

## Waivers and exclusions

**Carrying waivers across an RTL revision has no general rule.** The practitioners
disagree, explicitly:

> "You might be able to use all, some or none of the code coverage waivers. It is difficult
> to give a generic answer to this." — Dave Rich (Siemens), Verification Academy forum. **[C]**

Treat waiver carry-forward as a per-revision review item scoped by how much the RTL moved,
not as a migration script.

**Every waiver is a claim.** Two review questions that catch the common abuses:

- Coverage collected but *not* in the verification plan — why is it not in the plan?
- A plan entry with coverage but **no corresponding check** — the coverage is decorative.

> "Coverage that is implemented or collected that is NOT part of the verification plan
> should be reviewed in so far as understanding WHY it's not part of the verification plan."
> / "Capturing statistics about features exercised in the device is useless if there is no
> corresponding check to determine if the device operated correctly in response to the
> stimulus."
> — Verilab, *Navigating the Functional Coverage Black Hole*. **[B]**

The second is the same principle the coverage-code library enforces at the code level
(`sampling-and-selfcheck.md` §Sample with the check): coverage without a paired checker
records that stimulus *arrived*, never that the design was *right*.

---

## Reading the metrics

**Coverage is a sign-off criterion and deserves the same scrutiny as the RTL** — it is
not a soft metric that gets a lighter review:

> "Coverage is part of the signoff criteria for the device, and should be given equal
> scrutiny to the RTL and verification environment code." — Verilab. **[B]**

**Register/bitfield coverage is the classic false-green.** It comes free from register
generators, fills easily, and measures nothing about the logic the registers control:

> "It's this author's experience that this can often lead to a very false sense of
> security… Register coverage is typically not related to the functionality of the blocks
> the registers themselves are connected to." — Verilab. **[B]** *(explicitly flagged by its
> author as personal experience — weigh accordingly)*

**Debug, not test-writing, is the growing cost.** Across the industry, verification has
held at roughly half of project time while the debug share of it has risen:

> "The average total project time spent in verification in 2018 was 53 percent, which did
> not change significantly between 2012 through 2018." / "we found that the time spent in
> debugging grew significantly between 2016 (39%) and 2018 (44%)."
> — Wilson Research Group study, published by Harry Foster (Siemens). **[A]** *(large-N
> survey, but vendor-sponsored and self-reported — the standard caveat applies)*

The planning consequence: a closure strategy that generates more failing runs without
improving triage throughput can make the project slower. Triage capacity is part of the
plan, not an afterthought.

---

## Regression and triage

**Do not bin failures by error message alone.** Message text conflates distinct root
causes and splits single ones:

> "Note that if binning was done purely based on the failure messages there would have been
> four bins where at least two bug sources would have gone unidentified, and another bin
> would have presented a duplicate error."
> — *Failure Triage: The Neglected Debugging Problem*, DVCon (Vennsa Technologies + Univ. of
> Toronto). **[A]** for the failure mode; the case study is small and bug-injected, so treat
> the magnitude as illustrative.

**Seed strategy for nightly regression is genuinely contested** — two named practitioners
argue opposite policies:

> "bug hunting process with random seeds should be carried out mainly by the verification
> engineer who wrote the test by running locally many random seeds, and only to a small
> extent by the nightly regression." *vs.* "I would run as many additional random seeds as
> your resources allow. My opinion is that any machine/license not being used is wasted."
> — Verification Academy forum. **[C]**

This is a real fork, not a settled practice. It turns on whether your bottleneck is
compute or triage capacity: if every extra failing seed costs an engineer-hour to triage,
the first position is right; if the farm is idle overnight and triage is automated, the
second is. Decide it explicitly and write the decision down, because the default (nobody
decides) silently picks the second and then drowns the mornings.

---

## Sources

- Lee *et al.* (Samsung Memory Division), *Tackling Missing Bins: Refining Functional
  Coverage in SystemVerilog for Deterministic Coverage Closure*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/1062.pdf
- Kwon, Ha, Kim *et al.* (Samsung + Cadence), *Functional Coverage Closure in SoC
  Interconnect Verification with Iterative Machine Learning*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/1096.pdf
- Sprott & Marriott (Verilab) with Graham (Cadence), *Navigating The Functional Coverage
  Black Hole*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
- *Failure Triage: The Neglected Debugging Problem*, DVCon —
  https://dvcon-proceedings.org/wp-content/uploads/failure-triage-the-neglected-debugging-problem.pdf
- Harry Foster (Siemens), 2018 Wilson Research Group Functional Verification Study, Part 8 —
  https://blogs.sw.siemens.com/verificationhorizons/2019/01/29/part-8-the-2018-wilson-research-group-functional-verification-study/
- Doulos, Coverage-Driven Verification Methodology (Easier UVM) —
  https://www.doulos.com/knowhow/systemverilog/uvm/easier-uvm/easier-uvm-deeper-explanations/coverage-driven-verification-methodology/
- OpenHW Group, core-v-verif documentation — https://docs.openhwgroup.org/projects/core-v-verif/

**See also:** [SKILL.md] §Stage 7 and §Feedback Loop (the metric-reading order and the
code-vs-functional asymmetry table) · [writing-coverage-code] `reference/bins-and-closure.md`
§Closure diagnosis · [reviewing-verification-plan] (the sign-off sheet).
