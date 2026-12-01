# Phase 1: Structural Topology — Subagent Prompt

## Skill to Load
`analyzing-structural-topology`

## Input Files
- Module RTL source: `<file_path>`
- Parent module (if known): `<parent_path>` — read instantiation lines only

## Output File (MANDATORY)
Write to: `docs/ramp-up/<module_name>/phase1_topology.md`

## Parameters
- Available spec fragments: `<spec_summary or "none">`
- SoC top-level: `<top_path or "unknown">`

## Constraints
Focus on structure only — not behavior, not data flow, not FSM transitions.

## Gate-Check Criteria
- Output file exists and is non-empty
- All required sections from the doer skill's output format are present
