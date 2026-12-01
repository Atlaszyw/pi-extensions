# Synopsys Toolchain: HVP Syntax and Coverage Back-Annotation

The vPlan implementation syntax for VCS / Verdi Planner / VC Formal / URG.

> **Authoritative source**: for the complete syntax see `$VCS_HOME/doc/UserGuide/pdf/v_planner.pdf` (Verification Planner User Guide).
> This file is a working quick-reference; for constructs it does not cover, the official manual is authoritative.
> **Do not** use Cadence vManager syntax (`section{}` / `coverage{}` / `items_pattern` / `add_mapping_pattern()`) — that is a different vendor's tool and is incompatible with HVP.

## Contents
- HVP file structure
- The measure source binding syntax
- Attributes, metric, goal
- subplan and hierarchy
- Commands: genxls / annotate / merge / urg
- Working with VC Formal
- How the naming convention determines whether mapping can be automated

## HVP File Structure

HVP uses `plan...endplan` to describe a hierarchical verification plan; `feature` can be nested arbitrarily, and `measure` declares which metric this feature back-annotates from the coverage database.

```
#plan identifier
plan PLAN_NAME;
  #metric-declaration
  metric enum {PASSED, UNKNOWN, FAILED} test_status;
    aggregator = sum;
    goal = ((test_status.FAILED + test_status.UNKNOWN)==0);
  endmetric
  #attribute and annotation declaration
  attribute string prio = "";
  annotation string hky_cg_name = "";

  #feature declaration
  feature Function;
    #sub feature declaration
    feature VO_NAME1;
      owner = "user1";
      description = "......";
      #measure declaration
      measure test_status;
        source = "TESTCASE_PATH1/TESTCASE1";
      endmeasure
      feature COV_NAME1;
        hky_cg_name = "cov_name1";
        measure Group grp;
          source = "group instance: hky_pkg::cov_name1";
        endmeasure
      endfeature
    endfeature
  endfeature
  #subplan declaration
  subplan subplan1;
endplan
```

Key structural rules:
- `feature ... endfeature` nesting = the vPlan's hierarchical skeleton (equivalent to Cadence's `section`, but the syntax is completely different)
- `measure ... endmeasure` hangs under a feature and declares what this feature is measured by
- `feature` can carry `owner` / `description` / any attribute
- Once loaded into Verdi/DVE it displays as a two-dimensional table: attribute/annotation/metric are the columns, and the plan+feature tree is the rows

## The measure source binding syntax

A measure binds to an object in the coverage database with `source =`. Verified forms:

| Binding target | source form |
|---|---|
| Covergroup instance | `source = "group instance: pkg::cg_name";` |
| Covergroup (scope-qualified) | `source = "group : top::cg.cp1";` |
| Module code coverage | `source = "module : module_name";` |
| Testcase status | `source = "TESTCASE_PATH/TESTCASE1";` |
| Multiple tests | `source = "test1", "test3", "test7";` |

A single measure can list multiple sources (comma-separated).

## Attributes, metric, goal

- **attribute**: a named value specified in the plan (such as `prio`, `owner`), written by a human.
- **metric**: a named value back-annotated from the HVP data file (coverage, pass/fail), filled in by the machine.
- **annotation**: a named value used for back-annotating external data (such as `hky_cg_name`, which associates a feature with a specific covergroup name).
- **goal**: the verification goal expression. Example: `goal = ((test_status.FAILED + test_status.UNKNOWN)==0);`
- **aggregator**: how multiple sources are aggregated (such as `sum`).
- **at_least** / **weight**: the pass threshold and weighting of a measure.

metric declaration example (placed at the top level of the plan):
```
metric enum {PASSED, UNKNOWN, FAILED} test_status;
  aggregator = sum;
  goal = ((test_status.FAILED + test_status.UNKNOWN)==0);
endmetric
```

## Commands

```bash
# HVP to Excel (for human review)
hvp genxls -lca -plan planfile.hvp
# produces planfile.hvp.xml

# Back-annotate coverage + external data (regression status, assertion summary) into HVP
hvp annotate -lca -plan planfile.hvp.xml \
  -dir merged_cov.vdb \
  -userdata regression_status.txt assertion_status.txt \
  -plan_out planfile.ann.xml

# Use URG to generate an HTML coverage report with the vPlan
urg -plan planfile.hvp.xml.hvp \
  -dir merged_cov.vdb \
  -userdata regression_status.txt assertion_status.txt \
  -report <output_dir>
```

- `-dir` points to the merged coverage database (`.vdb`)
- `-userdata` feeds in external data not in the coverage database (regression pass rate, assertion summary) — this is the entry point for pulling information from outside simulation into the same vPlan
- URG is the coverage report tool; `-plan` makes it organize the report by the vPlan

## Working with VC Formal

Formal's coverage semantics (proven / bounded / covered) are not percentages; for how they are handled during back-annotation, see [assigning-verification-method] and the main flow's field conventions for formal entries. The core point: VC Formal's results are back-annotated into the same HVP via metric, and a feature — whether covered by simulation or proven by formal — is the same kind of "green" on the same table.

## The naming convention determines whether mapping can be automated

`source = "group instance: pkg::cg_name"` matches by **name**. If covergroup naming is mechanically derivable, one measure pattern can hang a whole swath of coverage points; if naming is chaotic, you can only bind them one by one by hand.

So the covergroup naming convention is not a code-style question, it is the question of whether vPlan mapping is a "batch script" or "hundreds of manual clicks." The convention itself is defined in [planning-coverage-model]; here we only stress: **HVP's source binding is its downstream consumer — naming comes first**.

## Engineering case reference

**"SoC Verification Quantitative Closed-loop Management Based on Automation and DPI-C Library" (Sang, Liu, Zhao, Zhang, Intel Modem Hardware Group, SNUG 2019) — fully verified from source text.** The HVP `plan/feature/measure` syntax above is drawn from this paper's Figure 4. It also shows the full closed loop: an HVP template with `annotation` fields for coverage-model intent → an automation script generates functional/SVA coverage via a DPI-C library (Hawkeye) → tests run → `hvp annotate` back-annotates covergroups to HVP metrics in Verdi. Take-away: at SoC level, put the verification objective + sampled-signal + sampled-value into the covergroup name to make it unique, so the HVP `source` pattern binds automatically.
