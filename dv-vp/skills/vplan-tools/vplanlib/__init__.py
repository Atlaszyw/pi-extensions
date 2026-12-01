"""SQLite-backed vPlan operations.

schema    -- the column set, read from vplan_schema.tsv (shared with vplan.sh)
store     -- the persistent SQLite store (WAL), the content digest
lint      -- the 25 lint categories, one SELECT each
commands  -- the subcommands the CLI dispatches to
explain   -- the firing predicate and fix for each lint category
scan      -- RTL reverse-scan (replaces scan_rtl.sh)
gencov    -- coverage-code skeleton generator (replaces gen_cov.sh)
export    -- per-group Chinese Markdown export (read-only)
"""
