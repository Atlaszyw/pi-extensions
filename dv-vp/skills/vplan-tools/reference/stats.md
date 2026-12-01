# stats — Canonical distribution summary

## Numbers in a document go stale silently — `stats` is the fix

`validate` lints the vPlan. Nothing lints the *documents* that quote it, and every stage after
Stage 4 produces one: a TB architecture doc, a review report. They restate counts, and a
later stage that edits a single row invalidates them with no error anywhere.

This is not hypothetical. A TB architecture document stated the plan's feature count and its
Method and Priority distributions, correctly, at the moment it was written. The review stage
then added two rows and re-ranked four. Every number in the document was now wrong; the gate
ran `validate`, got `0 ERROR / 0 WARN`, and passed. The document was even edited again
afterwards, for an unrelated typo, by someone who did not notice.

So do not hand-count. Paste the block:

```
$ python3 $VT/vplan.py stats vplan.db
vplan.db                   <N> features

Method
  formal           <a>
  sim              <b>

Level
  unit             <c>
  block            <d>
  subsystem        <e>

Priority
  basic            <f>
  interactive      <g>
  secondary        <h>

Coverage_Method
  Functional Coverage   <i>
  Assertion Coverage    <j>
  N/A                   <k>

  digest 02b93b3f
```

At the gate, re-run `stats` and compare the digest against the one in the document. Equal
means every number in it is still true; different means re-read it before shipping. One
token, exact answer, no arithmetic.
