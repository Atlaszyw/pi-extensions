"""The exact firing predicate and fix for every lint category.

Prose is the wrong format for a machine-checked pattern, so `explain` prints the
predicate rather than a description of it. The category names are quoted by the
gate criteria and by lint-categories.md; the wording here is what makes them
usable without opening the rule source.
"""

ORDER = [
    "missing-feature-id",
    "bad-feature-id",
    "duplicate-feature-id",
    "missing-sub-feature",
    "mixed-module-prefix",
    "gap-no-coverage",
    "gap-no-tb",
    "defer-no-pointer",
    "formal-code-coverage",
    "static-percentage-coverage",
    "cr-signature-check",
    "basic-deferred",
    "priority-missing",
    "basic-not-covered",
    "test-type-missing",
    "check-without-cover",
    "bad-coverage-name",
    "dangling-coverage-link",
    "orphan-coverage",
    "stale-spec-hash",
    "gen-missing",
    "chk-missing",
    "cov-missing",
    "impl-detail-lang",
    "seam-missing",
]

TEXT = {
    "missing-feature-id": """missing-feature-id  [ERROR]
  fires when : Feature_ID is empty
  fix : Re-add row with add-feature --id.""",
    "bad-feature-id": """bad-feature-id  [ERROR]
  fires when : ID does not match <MOD>.<GROUP>.<ITEM>[.<NN>]
  fix : Uppercase/digits/underscore, 2-4 dot-segments.""",
    "duplicate-feature-id": """duplicate-feature-id  [ERROR]
  fires when : two rows share same Feature_ID
  fix : Suffix .01/.02 or different ITEM segments.""",
    "missing-sub-feature": """missing-sub-feature  [WARN]
  fires when : Feature is set but Sub_Feature is empty and Feature_ID has >=3 segments
  fix : Set Feature to GROUP name, Sub_Feature to ITEM + description.""",
    "mixed-module-prefix": """mixed-module-prefix  [WARN]
  fires when : IDs do not all share first segment
  fix : One MOD prefix per unit vPlan.""",
    "gap-no-coverage": """gap-no-coverage  [ERROR]
  fires when : Coverage_Method in (FC,AC) and Link_to_Coverage empty
  fix : Fill link (Stage 3) or change method.""",
    "gap-no-tb": """gap-no-tb  [WARN]
  fires when : Level in (unit,block,empty) and CM!=N/A and TB empty
  fix : Normal before Stage 4; clean after.""",
    "defer-no-pointer": """defer-no-pointer  [ERROR]
  fires when : Level in (defer,soc,subsystem) and Missing_Coverage empty
  fix : Name receiving level/plan.""",
    "formal-code-coverage": """formal-code-coverage  [WARN]
  fires when : Method=formal and Coverage_Method=Code Coverage
  fix : Use Assertion Coverage or Testcase.""",
    "static-percentage-coverage": """static-percentage-coverage  [WARN]
  fires when : Method=static and CM in (Code,Functional)
  fix : Use Testcase or N/A.""",
    "cr-signature-check": """cr-signature-check  [WARN]
  fires when : Test_Type=CR and Pass_Fail=Signature Check
  fix : Use Check against RM.""",
    "basic-deferred": """basic-deferred  [ERROR]
  fires when : Priority=basic and Level in (defer,soc,subsystem)
  fix : Re-rank or verify here.""",
    "priority-missing": """priority-missing  [WARN]
  fires when : Priority empty and Method/Level set
  fix : Stage 2 skipped ranking.""",
    "basic-not-covered": """basic-not-covered  [WARN]
  fires when : Priority=basic and Coverage_Method=N/A
  fix : Basic features need coverage evidence.""",
    "test-type-missing": """test-type-missing  [WARN]
  fires when : Test_Type empty and Method in (sim,formal,emulation)
  fix : Formal rows take Other.""",
    "check-without-cover": """check-without-cover  [ERROR]
  fires when : assertion/check has no sibling cover row
  fix : Add paired cover row.""",
    "bad-coverage-name": """bad-coverage-name  [WARN]
  fires when : Link_to_Coverage name does not match convention
  fix : Use pkg.x_cg.point format.""",
    "dangling-coverage-link": """dangling-coverage-link  [ERROR]
  fires when : link name not in --covergroups
  fix : Fix name or write covergroup.""",
    "orphan-coverage": """orphan-coverage  [INFO]
  fires when : covergroup not referenced
  fix : Link it or confirm intentional.""",
    "stale-spec-hash": """stale-spec-hash  [WARN]
  fires when : Spec_Hash differs from --spec-hash
  fix : Re-stamp hash.""",
    "gen-missing": """gen-missing  [WARN]
  fires when : Method in (sim,formal,emulation) and Gen empty, and Level not deferred
  fix : Describe stimulus generation.""",
    "chk-missing": """chk-missing  [WARN]
  fires when : Method/Level are assigned and Chk empty, and Level not deferred
  fix : Describe checker/detection mechanism.""",
    "cov-missing": """cov-missing  [WARN]
  fires when : Coverage_Method in (FC,AC) and Cov empty
  fix : List covergroup/coverpoint/bin elements.""",
    "impl-detail-lang": """impl-detail-lang  [WARN]
  fires when : Description/Sub_Feature/Verification_Goal contains
               always_ff/always_comb/assign/wire/reg/logic, _q/_ff/_d register
               naming, [N:M] bit selects, or state_d/next_state
  fix : Is this a behaviour proposition or an implementation detail? If the
        latter, demote it (delete / move to Cov bin description / defer).""",
    "seam-missing": """seam-missing  [WARN]
  fires when : --seams was supplied and the report does not cover every
               C(N,2) group pair of the vPlan's GROUPs
  note : with no --seams flag this check reports as a blind spot, not a WARN
  fix : Run the seam scan; every C(N,2) pair needs a HAS/NO_INTERACTION verdict.
        A NO verdict must state why (no shared signal/state).""",
}
