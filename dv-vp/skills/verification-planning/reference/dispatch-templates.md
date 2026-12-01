# Dispatch Templates

**Generate prompts with the script, not by hand:**

```bash
python3 $VP/dispatch.py --module=<name> --stage=<N> [--spec=...] [--rtl=...]
```

`$VP` is the `verification-planning` skill directory. `$VT` is `vplan-tools` (Python-based CLI).

## Stage 1 — Extract Features

One subagent. The subagent uses its Task tool to fan out internally: scout →
per-group extraction × N (parallel) → merge via `vplan.py merge` → Pass 10 level
audit (first pass) → seam scan (fresh agent) → Pass 10 level audit (second pass,
over the seam-added rows) → extraction report.

```bash
python3 $VP/dispatch.py --module=<m> --stage=1 --spec=<s> --rtl=<r>
```

The generated dispatch doc includes the full fan-out protocol. The subagent handles it.

## Stages 2-5d

| Stage | Dispatch |
|---|---|
| 0 | `--stage=0` (orchestrator checklist) |
| 1 | `--stage=1` → `extracting-verification-features` (internal fan-out) |
| 2 | `--stage=2` → `assigning-verification-method` |
| 3 | `--stage=3` → `planning-coverage-model` |
| 4 | `--stage=4` → `designing-tb-architecture` |
| 5 | `--stage=5` → `reviewing-verification-plan` |
| 5d | `--stage=5d` (orchestrator) — `export-groups` feature-group split |
