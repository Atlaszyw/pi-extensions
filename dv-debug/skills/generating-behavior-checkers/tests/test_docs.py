import json
import pathlib
import sys
import unittest

from helpers import Work, run

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from chklib import docs, store  # noqa: E402


class DocsTest(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)

    def init(self, *extra, **kw):
        Work.ok(self.w.init(*extra, **kw))
        return store.load_meta(str(self.w.chk))

    def spec(self):
        return str(self.w.root / "SPEC.md")

    def test_parses_fullwidth_numbered_heading(self):
        sids = [s.sid for s in docs.load_sections(self.spec())]
        self.assertIn("§3", sids)
        self.assertEqual([s for s in sids if s.startswith("§") and not s.startswith("§H")],
                         ["§0", "§1", "§2", "§3", "§4"])

    def test_crlf_and_bom_tolerated(self):
        before = [(s.sid, s.title) for s in docs.load_sections(self.spec())]
        p = self.w.root / "SPEC.md"
        p.write_bytes(b"\xef\xbb\xbf" + p.read_bytes())
        self.assertEqual([(s.sid, s.title) for s in docs.load_sections(str(p))], before)

    def test_quote_found_ignores_markup(self):
        meta = self.init()
        self.assertEqual(docs.quote_found(meta, "prio 高者获得 grant"), [])

    def test_short_quote_pieces_count_as_missing(self):
        meta = self.init()
        self.assertEqual(docs.quote_found(meta, " || "), [" || "])
        self.assertEqual(docs.quote_found(meta, "**"), ["**"])
        self.assertEqual(docs.quote_found(meta, "grant"), ["grant"])  # 5 chars after normalisation

    def test_quote_pieces_reported(self):
        meta = self.init()
        self.assertEqual(docs.quote_found(meta, "prio 高者获得 grant || 不存在的句子"), ["不存在的句子"])
        self.assertEqual(docs.quote_found(meta, "不存在的句子 || prio 高者"), ["不存在的句子"])

    def test_related_finds_ruling_by_chinese_ref(self):
        meta = self.init()
        rel = docs.related(meta, "§2")
        self.assertIn(("RULINGS.md", "§1"), [(pathlib.Path(s.doc).name, s.sid) for s in rel])

    def test_related_includes_globals(self):
        meta = self.init("--global=§0")
        self.assertIn("§0", [s.sid for s in docs.related(meta, "§1")])

    def test_rule_ids_spec_only(self):
        meta = self.init()
        self.assertEqual(docs.rule_ids(meta), {"R1": ["§1"], "D1": ["§2"], "O1": ["§3"], "V1": ["§4"]})
        meta["rule_id_regex"] = ""
        self.assertEqual(docs.rule_ids(meta), {})

    def test_batches_respect_max_chars(self):
        meta = self.init()
        b = docs.batches(meta, max_chars=50)
        self.assertEqual(b, [["§0"], ["§1"], ["§2"], ["§3"], ["§4"]])
        self.assertTrue(all(len(x) == 1 for x in b))
        self.assertEqual(len(docs.batches(meta)), 1)

    def test_sections_show_cli(self):
        self.init()
        p = Work.ok(run("sections", f"--dir={self.w.chk}", "--show=§2"))
        self.assertIn("D1", p.stdout)
        self.assertIn("派发只在 en=1 时进行", p.stdout)
        self.assertIn("RULINGS.md", p.stdout)

    def test_show_lists_every_doc_with_the_number_and_doc_qualified_form(self):
        self.init()
        p = Work.ok(run("sections", f"--dir={self.w.chk}", "--show=§1"))
        self.assertIn("=== SPEC.md §1 仲裁 ===", p.stdout)
        self.assertIn("=== RULINGS.md §1 对第 2 节的修改 ===", p.stdout)  # no longer shadowed by SPEC §1
        self.assertLess(p.stdout.index("=== SPEC.md §1"), p.stdout.index("=== RULINGS.md §1"))
        for ref in ("RULINGS.md:§1", "RULINGS.md:1", f"{self.w.root / 'RULINGS.md'}:§1"):
            p = Work.ok(run("sections", f"--dir={self.w.chk}", f"--show={ref}"))
            self.assertIn("=== RULINGS.md §1 对第 2 节的修改 ===", p.stdout, ref)
            self.assertNotIn("=== SPEC.md §1", p.stdout, ref)
        out = json.loads(Work.ok(run("sections", f"--dir={self.w.chk}", "--show=1", "--json")).stdout)
        self.assertEqual([(s["doc"], s["sid"]) for s in out["sections"]], [("SPEC.md", "§1"), ("RULINGS.md", "§1")])
        self.assertEqual(run("sections", f"--dir={self.w.chk}", "--show=RULINGS.md:§2").returncode, 2)
        self.assertEqual(run("sections", f"--dir={self.w.chk}", "--show=NOPE.md:§1").returncode, 2)

    def test_plain_heading_with_colon_is_not_a_doc_prefix(self):
        meta = self.init()
        self.assertEqual([docs.doc_name(s.doc) for _, s in docs.find_targets(meta, "§H:mini_hub 裁决")], ["RULINGS.md"])

    def test_s1_related_still_anchored_on_the_spec_section(self):
        meta = self.init()
        spec1 = next(s for s in docs.load_sections(self.spec()) if s.sid == "§1")
        self.assertNotIn(("RULINGS.md", "§1"), [(docs.doc_name(s.doc), s.sid) for s in docs.related_to(meta, [spec1])])
        spec2 = next(s for s in docs.load_sections(self.spec()) if s.sid == "§2")
        self.assertIn(("RULINGS.md", "§1"), [(docs.doc_name(s.doc), s.sid) for s in docs.related_to(meta, [spec2])])

    def test_sections_list_json_and_errors(self):
        self.init()
        out = json.loads(Work.ok(run("sections", f"--dir={self.w.chk}", "--json")).stdout)
        self.assertIn("§3", [s["sid"] for s in out])
        out = json.loads(Work.ok(run("sections", f"--dir={self.w.chk}", "--batches", "--json")).stdout)
        self.assertEqual(out[0][0], "§0")
        self.assertEqual(run("sections", f"--dir={self.w.chk}", "--show=§99").returncode, 2)


if __name__ == "__main__":
    unittest.main()
