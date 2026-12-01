# Column Schema — 20 columns and their legal values

`Stage` is the stage that normally fills the column. Values are exact strings — the
case-sensitive ones are rejected on any other spelling.

**`add-feature` and `set-field` accept the same flags.** They used to disagree: four
columns had a short spelling on one and a long spelling on the other, and this file
carried `(a)`/`(s)` markers to document the split. Both spellings now work on both
subcommands, with the short ones kept as aliases.

The mechanical part of the table — column, flag, stage, legal values — is derived from
`vplan_schema.tsv` and checked against it by `test_schema.sh`. The prose in the last
column is not, and is why this file exists rather than just `vplan.py columns`.

| Column | Flag | Aliases | Stage | Legal values |
|---|---|---|---|---|
| `Feature_ID` | `--feature-id=<id>` | `--id` | 1 | Format `<MOD>.<GROUP>.<ITEM>[.<NN>]` — MOD: uppercase+digits only; GROUP/ITEM/NN: also allow underscores. 2–4 segments, e.g. `ARB.REQ.GRANT_ONEHOT.01`. On `set-field` this flag selects the row; renaming the key is `rename-id`'s job |
| `Req_Location` | `--req-location=<s>` | `--req-loc` | 1 | Free text (spec section/anchor). `--rtl-only` writes the literal `[RTL-only]` and is mutually exclusive with this flag |
| `Spec_Hash` | `--spec-hash=<h>` | — | 1 | Free text (git hash of the spec revision the feature was read from) |
| `Feature` | `--feature=<s>` | — | 1 | Free text — should name the GROUP segment from Feature_ID, e.g. `"Read Operations (RD)"` |
| `Sub_Feature` | `--sub-feature=<s>` | — | 1 | Free text — should name the ITEM + its description, e.g. `"READ_FULL_ITERATION - multi-cycle row iteration"`. The lint fires `missing-sub-feature` when Feature is set but Sub_Feature is empty on a row with ≥3 ID segments. |
| `Description` | `--description=<s>` | `--desc` | 1 | Free text |
| `Verification_Goal` | `--verification-goal=<s>` | `--goal` | 1 | Free text |
| `Pass_Fail` | `--pass-fail=<value>` | — | 1 | **Case-sensitive**: `Self-Checking` `Signature Check` `Check against RM` `Assertion Check` `Other` |
| `Test_Type` | `--test-type=<value>` | — | 2 | **Case-sensitive**: `Directed Self-Checking` `Directed Non-Self-Checking` `Constrained-Random` `ENV capability not specific test` `Other` |
| `Method` | `--method=<value>` | — | 2 | Case-insensitive: `sim` `formal` `static` `emulation` `env` |
| `Level` | `--level=<value>` | — | 2 | Case-insensitive: `unit` `block` `defer` `soc` `subsystem` |
| `Priority` | `--priority=<value>` | — | 2 | Case-insensitive: `basic` `interactive` `secondary` |
| `Coverage_Method` | `--coverage-method=<value>` | — | 2 | **Case-sensitive**: `Testcase` `Functional Coverage` `Assertion Coverage` `Code Coverage` `N/A` |
| `Link_to_Coverage` | `--link-to-coverage=<value>` | — | 3 | A single name matching `<pkg>.<x>_cg.<point>`, e.g. `arbcov.arb_req_cg.cp_grant`. Use one Link_to_Coverage entry per feature row; separate multiples with space, comma, or semicolon (but note the lint validates each name individually) |
| `Cov` | `--cov=<value>` | — | 3 | Free text — describe the coverage elements for this feature: covergroup/coverpoint/bins/cover-property names, what signals are sampled, what value spaces are binned |
| `Missing_Coverage` | `--missing-coverage=<value>` | — | 2 | Free text — **required** whenever `Level` is `defer`/`soc`/`subsystem` (names where the feature is verified instead) |
| `FV_Type` | `--fv-type=<value>` | — | 3 | Case-insensitive: `assertion` `cover` `assumption` `check` `cover statement` `observation` `observation coverage` |
| `Gen` | `--gen=<value>` | — | 4 | Free text — describe how stimulus is generated for this feature: directed test / constrained-random / error-injection / BFM-driven / formal assumption |
| `Chk` | `--chk=<value>` | — | 4 | Free text — describe how correctness is detected: scoreboard compare / reference model / SVA assertion / self-checking / signature check |
| `TB_Component` | `--tb-component=<value>` | — | 4 | Free text (the agent/monitor/scoreboard that produces or checks it) |

> `Coverage_Method` is listed under Stage 2 because that is where `stage-columns` — and
> therefore the gate — accounts for it. This file used to say Stage 3, which reads better
> against the stage names ("plan coverage model"), and the disagreement went unnoticed
> because nothing compared the two. If Stage 3 is the intended ownership, change it in
> `vplan_schema.tsv`; that moves the gate as well as the docs.

Empty is always legal — the lint decides when a blank becomes a defect, and it is
stage-aware, so a half-filled plan mid-flow does not drown you in warnings.

`Test_Type` has no formal-specific value: all five describe simulation stimulus. Record a
formal row as `Other` and let `Method` and `FV_Type` carry the engine.

Two columns are worth knowing about specifically:

- **`Priority`** is set in Stage 2 alongside Method and Level. It is the only mechanically
  queryable basis for the RTL2 gate ("the basic-function regression list passes 100%"). The
  lint rejects `Priority=basic` combined with `Level=defer` — a basic feature deferred
  upward means the unit can never meet its own gate.
- **`Method`** includes `static`, for CDC/RDC/lint-style engines: no stimulus, no coverage
  percentage, and a violation list rather than a score. The lint warns if a `static` row
  claims a percentage-style `Coverage_Method`.
