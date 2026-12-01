"""Static checks on the skill texts of the behavior-checker family (the orchestrator + the four stage skills).

The skills must run on Claude Haiku and on opencode: frontmatter with only name/description, no Claude-Code-only
tool syntax, every referenced file present. The orchestrator's text must also stay in step with the tool: every
`next` value of `status --json` has a step, every `<CG> <subcommand> --flag` it shows exists, and gate-criteria.md
explains every lint code."""
import pathlib
import re
import unittest

from helpers import run

HERE = pathlib.Path(__file__).resolve().parent
SKILL = HERE.parent  # generating-behavior-checkers
ROOT = SKILL.parent  # the skills directory
ORCH = "generating-behavior-checkers"
STAGES = ["extracting-checker-rules", "mapping-checker-signals", "writing-behavior-checkers",
          "triaging-checker-failures"]
ALL = [ORCH] + STAGES
BANNED = ("Task(", "TodoWrite", "subagent_type", "Skill(")
ORCH_REFS = ("dispatch-protocol.md", "gate-criteria.md", "triage-protocol.md")
VERDICTS = ("DUT_VIOLATES", "DUT_CONFORMS", "RULE_MISREAD", "ENV_VIOLATES_CONTRACT", "UNDECIDABLE")


def _skill_md(name):
    return ROOT / name / "SKILL.md"


def _split(name):
    """-> (frontmatter lines, body text). Fails the test when the file or the frontmatter is missing."""
    p = _skill_md(name)
    if not p.is_file():
        raise AssertionError(f"{p} does not exist")
    text = p.read_text(encoding="utf-8")
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise AssertionError(f"{p}: must start with a '---' frontmatter line")
    try:
        end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    except StopIteration:
        raise AssertionError(f"{p}: frontmatter is not closed by '---'")
    return lines[1:end], "\n".join(lines[end + 1:])


def _front_keys(front):
    """Top-level keys (lines not indented), in order."""
    out = []
    for ln in front:
        m = re.match(r"^([A-Za-z_][\w-]*)\s*:(.*)$", ln)
        if m:
            out.append((m.group(1), m.group(2).strip()))
    return out


def _orch_texts():
    """(label, text) for the orchestrator SKILL.md body and its three reference files."""
    out = [("SKILL.md", _split(ORCH)[1])]
    for n in ORCH_REFS:
        p = SKILL / "reference" / n
        if not p.is_file():
            raise AssertionError(f"{p} does not exist")
        out.append((f"reference/{n}", p.read_text(encoding="utf-8")))
    return out


def _code_fragments(text):
    """Inline code spans and the lines of fenced code blocks."""
    frags, fence = [], False
    for ln in text.splitlines():
        if ln.lstrip().startswith("```"):
            fence = not fence
            continue
        if fence:
            frags.append(ln)
        else:
            frags += re.findall(r"`([^`\n]+)`", ln)
    return frags


_HELP = {}


def _help(sub):
    if sub not in _HELP:
        p = run(sub, "--help")
        _HELP[sub] = p.stdout if p.returncode == 0 else None
    return _HELP[sub]


def _subcommands():
    p = run("--help")
    m = re.search(r"\{([a-z,-]+)\}", p.stdout)
    assert m, p.stdout
    return set(m.group(1).split(","))


class FrontmatterTest(unittest.TestCase):
    def test_only_name_and_description_and_name_is_dir(self):
        for name in ALL:
            with self.subTest(skill=name):
                keys = _front_keys(_split(name)[0])
                self.assertEqual([k for k, _ in keys], ["name", "description"],
                                 f"{name}: frontmatter must have exactly name and description, in that order")
                vals = dict(keys)
                self.assertEqual(vals["name"], name, "name must equal the directory name")
                self.assertTrue(vals["description"], "description must not be empty")

    def test_orchestrator_description(self):
        desc = dict(_front_keys(_split(ORCH)[0]))["description"]
        self.assertTrue(desc.startswith("Use when DUT behavior checkers"), desc)
        self.assertIn("without fitting the checker to the DUT", desc)


class BodyTest(unittest.TestCase):
    def test_no_claude_code_tool_syntax(self):
        for name in ALL:
            with self.subTest(skill=name):
                body = _split(name)[1]
                for tok in BANNED:
                    self.assertNotIn(tok, body, f"{name}/SKILL.md body contains {tok!r}")
        for label, text in _orch_texts()[1:]:
            with self.subTest(file=label):
                for tok in BANNED:
                    self.assertNotIn(tok, text, f"{ORCH}/{label} contains {tok!r}")

    def test_orchestrator_bans_rtl_author_notes(self):
        body = _split(ORCH)[1]
        hits = [ln for ln in body.splitlines()
                if re.search(r"SPEC_QUESTIONS|RTL 作者", ln) and re.search(r"不得|禁止|不登记|一律不|不要", ln)]
        self.assertTrue(hits, "orchestrator SKILL.md must forbid registering RTL-author notes (SPEC_QUESTIONS / RTL 作者)")

    def test_stage_skills_have_forbidden_table(self):
        for name in STAGES:
            with self.subTest(skill=name):
                self.assertTrue(_has_forbidden_table(_split(name)[1]),
                                f"{name}/SKILL.md needs a 禁止 table (a heading with 禁止 followed by a table, "
                                "or a table whose header row contains 禁止)")

    def test_referenced_files_exist(self):
        for name in ALL:
            with self.subTest(skill=name):
                body = _split(name)[1]
                refs = sorted({r.rstrip(".") for r in re.findall(r"reference/[A-Za-z0-9_./*-]*", body)})
                if name == ORCH:
                    for n in ORCH_REFS:
                        self.assertIn(f"reference/{n}", refs, f"orchestrator SKILL.md must point to reference/{n}")
                for r in refs:
                    base = ROOT / name
                    found = list(base.glob(r)) if "*" in r else ([base / r] if (base / r).exists() else [])
                    self.assertTrue(found, f"{name}/SKILL.md mentions {r}, which does not exist")


def _is_row(ln):
    s = ln.strip()
    return s.startswith("|") and s.endswith("|") and s.count("|") >= 3


def _is_sep(ln):
    return _is_row(ln) and re.fullmatch(r"\|(\s*:?-{3,}:?\s*\|)+", ln.strip()) is not None


def _table_at(lines, i):
    """A markdown table (header, separator, >= 1 data row) starts at line i."""
    return (i + 2 < len(lines) and _is_row(lines[i]) and _is_sep(lines[i + 1]) and _is_row(lines[i + 2])
            and not _is_sep(lines[i + 2]))


def _has_forbidden_table(body):
    lines = body.splitlines()
    for i, ln in enumerate(lines):
        if _table_at(lines, i) and "禁止" in ln:
            return True
        if re.match(r"^#+\s.*禁止", ln):
            j = i + 1
            while j < len(lines) and not lines[j].strip():
                j += 1
            if _table_at(lines, j):
                return True
    return False


class OrchestratorVsToolTest(unittest.TestCase):
    def test_every_next_value_has_a_step(self):
        src = (SKILL / "chklib" / "report.py").read_text(encoding="utf-8")
        values = set()
        for ln in src.splitlines():
            if ln.strip().startswith("nxt ="):
                values |= set(re.findall(r'"(\w+)"', ln))
        self.assertGreaterEqual(values, {"blocked", "done", "stage1", "stage2", "probe", "stage3", "compile",
                                         "smoke", "triage"})
        body = _split(ORCH)[1]
        for v in sorted(values):
            with self.subTest(next=v):
                self.assertRegex(body, rf"\|\s*`{v}`\s*\|", f"the main-loop table has no row for next={v}")

    def test_commands_and_flags_exist(self):
        subs = _subcommands()
        seen = 0
        for label, text in _orch_texts():
            for frag in _code_fragments(text):
                for part in frag.split("<CG>")[1:]:
                    toks = part.split()
                    if not toks or toks[0].startswith("<"):
                        continue
                    sub = toks[0]
                    seen += 1
                    with self.subTest(file=label, command=f"<CG>{part}"):
                        self.assertIn(sub, subs, f"{label}: chkgen.py has no subcommand {sub!r}")
                        h = _help(sub) or ""
                        for flag in re.findall(r"(?<![\w-])--[a-z][a-z-]*", part):
                            self.assertRegex(h, rf"(?<![\w-]){re.escape(flag)}(?![\w-])",
                                             f"{label}: `chkgen.py {sub}` has no option {flag}")
        self.assertGreater(seen, 20, "expected the orchestrator texts to show <CG> commands")

    def test_gate_criteria_explains_every_lint_code(self):
        src = (SKILL / "chklib" / "lint.py").read_text(encoding="utf-8")
        codes = set(re.findall(r'\b[EW]\("([a-z0-9]+/[a-z0-9-]+)"', src))
        self.assertGreater(len(codes), 30)
        text = (SKILL / "reference" / "gate-criteria.md").read_text(encoding="utf-8")
        for c in sorted(codes):
            with self.subTest(code=c):
                self.assertRegex(text, rf"(?<![\w/-]){re.escape(c)}(?![\w-])", f"gate-criteria.md does not explain {c}")

    def test_triage_protocol_covers_every_verdict(self):
        text = (SKILL / "reference" / "triage-protocol.md").read_text(encoding="utf-8")
        for v in VERDICTS:
            with self.subTest(verdict=v):
                self.assertIn(f"`{v}`", text)
        for st in ("mapping_review", "fix_map", "fix_code", "reextract", "env_issue", "pending", "stuck", "dut_bug"):
            with self.subTest(status=st):
                self.assertIn(st, text)


if __name__ == "__main__":
    unittest.main()
