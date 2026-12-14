"""Unit tests for the pure-Python parts of covq.py (no pynpi needed)."""
import contextlib
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import covq  # noqa: E402


class ParseList(unittest.TestCase):
    def test_comma_list(self):
        self.assertEqual(covq.parse_list("t_a,t_b"), ["t_a", "t_b"])

    def test_file_skips_blank_lines_and_strips(self):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
            fh.write(" t_a \n\n\tt_b\n")
        try:
            self.assertEqual(covq.parse_list("@" + fh.name), ["t_a", "t_b"])
        finally:
            os.unlink(fh.name)


class Keys(unittest.TestCase):
    def test_make_key(self):
        self.assertEqual(covq.make_key("line", "covfix.u_dut", ["b1", "s2"], "/a/covfix.sv", 27),
                         "line|covfix.u_dut|b1/s2|covfix.sv:27")

    def test_make_key_without_line(self):
        self.assertEqual(covq.make_key("tgl", "u", ["s", "0 -> 1"], "", 0), "tgl|u|s/0 -> 1|:-")

    def test_make_id_is_stable_and_short(self):
        k = covq.make_key("line", "u", ["b"], "f.sv", 3)
        self.assertEqual(covq.make_id(k), covq.make_id(k))
        self.assertEqual(len(covq.make_id(k)), 10)


class Status(unittest.TestCase):
    # status_of(excluded, illegal, ignored, unreachable, coverable, covered)
    def test_excluded_wins(self):
        self.assertEqual(covq.status_of(True, False, True, False, True, True), "excluded")

    def test_ignored_before_covered(self):
        self.assertEqual(covq.status_of(False, False, True, False, True, True), "ignored")

    def test_illegal_before_ignored(self):
        self.assertEqual(covq.status_of(False, True, True, False, True, False), "illegal")

    def test_uncoverable(self):
        self.assertEqual(covq.status_of(False, False, False, False, False, False), "uncoverable")

    def test_uncovered(self):
        self.assertEqual(covq.status_of(False, False, False, False, True, False), "uncovered")

    def test_covered(self):
        self.assertEqual(covq.status_of(False, False, False, False, True, True), "covered")


class BinName(unittest.TestCase):
    def test_uncovered_auto_bin_loses_brackets(self):
        self.assertEqual(covq.bin_name("[auto[1]]"), "auto[1]")
        self.assertEqual(covq.bin_name("[hi|one]"), "hi|one")

    def test_plain_names_unchanged(self):
        self.assertEqual(covq.bin_name("hi"), "hi")
        self.assertEqual(covq.bin_name("auto[0]"), "auto[0]")


class Reasons(unittest.TestCase):
    def _read(self, text):
        with tempfile.NamedTemporaryFile("w", suffix=".tsv", delete=False) as fh:
            fh.write(text)
        try:
            return covq.read_reasons(fh.name)
        finally:
            os.unlink(fh.name)

    def test_reads_id_and_reason(self):
        self.assertEqual(self._read("id\treason\nab\tspec 1.2\n"), [("ab", "spec 1.2")])

    def test_header_required(self):
        with self.assertRaises(SystemExit) as cm:
            self._read("ab\tspec 1.2\n")
        self.assertEqual(cm.exception.code, 1)

    def test_extra_columns_rejected(self):
        with self.assertRaises(SystemExit) as cm:
            self._read("id\treason\nab\tline\tu\tf.sv\n")
        self.assertEqual(cm.exception.code, 1)


class Pct(unittest.TestCase):
    def test_one_decimal(self):
        self.assertEqual(covq.fmt_pct(1, 3), "33.3")

    def test_nothing_coverable(self):
        self.assertEqual(covq.fmt_pct(0, 0), "-")


class Verdict(unittest.TestCase):
    def test_never_attempted(self):
        self.assertEqual(covq.assert_verdict("assert", 0, 0, 0, 0), "never_attempted")

    def test_vacuous_only(self):
        self.assertEqual(covq.assert_verdict("assert", 10, 0, 10, 0), "vacuous_only")

    def test_no_success_without_vacuous_count(self):
        self.assertEqual(covq.assert_verdict("assert", 10, 0, None, 0), "no_success")
        self.assertEqual(covq.assert_verdict("assert", 10, 0, 0, 0), "no_success")

    def test_failed(self):
        self.assertEqual(covq.assert_verdict("assert", 10, 3, 0, 1), "failed")

    def test_cover_uncovered_and_ok(self):
        self.assertEqual(covq.assert_verdict("cover_property", 10, 0, None, 0), "uncovered")
        self.assertEqual(covq.assert_verdict("cover_property", 10, 2, None, 0), "ok")


def _row(i, status, metric="line", group="b", item="s"):
    return {"id": i, "metric": metric, "instance": "u", "file": "f.sv", "line": "3",
            "group": group, "item": item, "status": status, "count": "0", "goal": "-"}


class Delta(unittest.TestCase):
    def test_newly_covered_and_new_item(self):
        self.assertEqual(covq.delta([_row("x", "uncovered")], [_row("x", "covered"), _row("y", "uncovered")]),
                         [("x", "newly_covered"), ("y", "new_item")])

    def test_lost_and_gone(self):
        self.assertEqual(covq.delta([_row("x", "covered"), _row("z", "covered")], [_row("x", "uncovered")]),
                         [("x", "lost"), ("z", "gone_item")])

    def test_cross_bin_renamed_auto_is_newly_covered(self):
        old = [_row("x", "uncovered", "group", "x_ab", "[lo|one]"), _row("a1", "covered", "group", "x_ab", "auto")]
        new = [_row("a1", "covered", "group", "x_ab", "auto"), _row("a2", "covered", "group", "x_ab", "auto")]
        self.assertEqual(covq.delta(old, new), [("x", "newly_covered")])


EL_SAMPLE = "\n".join([
    "//==================================================",
    "// This file contains the Excluded objects",
    "// Generated By User: zhangyw",
    "// Format Version: 2",
    "// Date: Wed Dec  9 20:36:18 2026",
    "// ExclMode: default",
    "//==================================================",
    'CHECKSUM: "1836372651 315725111"',          # 8
    "INSTANCE: covfix.u_dut",
    'Fsm st "315725111"',
    'State S_ERR "3"',                            # 11
    'Transition S_RUN->S_ERR "1->3"',             # 12
    'CHECKSUM: "1836372651 648971464"',
    "INSTANCE: covfix.u_dut",
    'Branch 0 "3665271031" "(!rst_n)" (3) "(!rst_n) 0,S_RUN ,-,1"',   # 15
    'CHECKSUM: "2359805894 2302991782"',
    "MODULE: covfix_leaf",
    'Block 3 "1449726307" "q <= (~q);"',          # 18
    'CHECKSUM: "1836372651 1089113957"',
    "INSTANCE: covfix.u_dut",
    'ANNOTATION: "y=2 only in debug mode"',
    "Block 17 \"3928107587\" \"y = 2'd2;\"",      # 22
    'Block 25 "1324430327" "dead <= 1;"',          # 23
    'CHECKSUM: "1836372651 4197024124"',
    "INSTANCE: covfix.u_dut",
    'Toggle 0to1 a [2] "logic a[3:0]"',            # 26
    'Toggle 1to0 tied "logic tied"',               # 27
    'CHECKSUM: "3709936981 1751819096"',
    "covergroup covfix::cg",
    '\tcoveritem "cp_a"',
    '\t\tbins "hi"',                                # 31
    '\tcoveritem "cp_b"',                           # 32
    "INSTANCE: covfix.u_dut",
    'Block 9 "1"',                                  # 34
    "Frobnicate 7",                                 # 35
]) + "\n"


class ElParse(unittest.TestCase):
    def _parse(self):
        header, entries = covq.parse_el(EL_SAMPLE)
        return header, entries, {e.line: e for e in entries}

    def test_bom_does_not_defeat_the_header(self):
        header, entries = covq.parse_el(EL_SAMPLE)
        h2, e2 = covq.parse_el("\ufeff" + EL_SAMPLE)
        self.assertEqual([(e.line, e.key) for e in e2], [(e.line, e.key) for e in entries])
        self.assertEqual(h2, header)

    def test_entry_lines_and_header(self):
        header, entries, _ = self._parse()
        self.assertEqual([e.line for e in entries], [11, 12, 15, 18, 22, 23, 26, 27, 31, 32, 34, 35])
        self.assertEqual(header, "".join(ln + "\n" for ln in EL_SAMPLE.split("\n")[:7]))

    def test_state_entry(self):
        _, _, by = self._parse()
        e = by[11]
        self.assertEqual(e.checksum, "1836372651 315725111")
        self.assertEqual(e.scope_kind, "INSTANCE")
        self.assertEqual(e.context, ('CHECKSUM: "1836372651 315725111"', "INSTANCE: covfix.u_dut", 'Fsm st "315725111"'))
        self.assertEqual(e.key, ("fsm", "st", "State", "S_ERR"))

    def test_transition_entry(self):
        _, _, by = self._parse()
        self.assertEqual(by[12].key, ("fsm", "st", "Transition", "S_RUN->S_ERR"))

    def test_branch_entry(self):
        _, _, by = self._parse()
        self.assertEqual(by[15].key, ("branch", "(!rst_n)", "(!rst_n) 0,S_RUN ,-,1"))

    def test_module_scope(self):
        _, _, by = self._parse()
        e = by[18]
        self.assertEqual(e.scope_kind, "MODULE")
        self.assertEqual(e.scope, "covfix_leaf")
        self.assertEqual(e.key, ("line", "q <= (~q);"))

    def test_annotation_attaches_to_next_entry_only(self):
        _, _, by = self._parse()
        e22 = by[22]
        self.assertEqual(e22.annotation, "y=2 only in debug mode")
        self.assertEqual(e22.context[-1], 'ANNOTATION: "y=2 only in debug mode"')
        e23 = by[23]
        self.assertEqual(e23.annotation, "")
        self.assertFalse(any(x.startswith("ANNOTATION:") for x in e23.context))

    def test_toggle_keys(self):
        _, _, by = self._parse()
        self.assertEqual(by[26].key, ("tgl", "0to1", "a", "[2]"))
        self.assertEqual(by[27].key, ("tgl", "1to0", "tied", ""))

    def test_bins_key(self):
        _, _, by = self._parse()
        e = by[31]
        self.assertEqual(e.key, ("group", "covfix::cg", "cp_a", '"hi"'))
        self.assertEqual(e.context[-1], '\tcoveritem "cp_a"')

    def test_coveritem_key(self):
        _, _, by = self._parse()
        self.assertEqual(by[32].key, ("group", "covfix::cg", "cp_b", ""))

    def test_condition_key(self):
        text = ('CHECKSUM: "1836372651 3338126360"\n'
                'INSTANCE: covfix.u_dut\n'
                'Condition 1 "3402830511" "(b && c) 1 -1" (1 "01")\n')
        _, entries = covq.parse_el(text)
        self.assertEqual(entries[0].key, ("cond", "(b && c)"))

    def test_assert_key(self):
        text = ('CHECKSUM: "3255571581"\n'
                'INSTANCE: covfix.u_dut\n'
                'Assert a_vac "assertion"\n')
        _, entries = covq.parse_el(text)
        self.assertEqual(entries[0].key, ("assert", "a_vac", "assertion"))

    def test_block_without_checksum(self):
        _, _, by = self._parse()
        e = by[34]
        self.assertIsNone(e.checksum)
        self.assertIsNone(e.key)
        self.assertEqual(e.metric, "line")

    def test_unknown_kind(self):
        _, _, by = self._parse()
        e = by[35]
        self.assertEqual(e.kind, "Frobnicate")
        self.assertIsNone(e.metric)
        self.assertIsNone(e.key)

    def test_annotation_between_fsm_header_and_child(self):
        text = "\n".join([
            'CHECKSUM: "1836372651 315725111"',
            "INSTANCE: covfix.u_dut",
            'Fsm st "315725111"',
            'ANNOTATION: "a"',
            'State S_ERR "3"',
        ]) + "\n"
        header, entries = covq.parse_el(text)
        self.assertEqual(len(entries), 1)
        e = entries[0]
        self.assertEqual(e.key, ("fsm", "st", "State", "S_ERR"))
        self.assertEqual(e.annotation, "a")
        self.assertEqual(e.context, (
            'CHECKSUM: "1836372651 315725111"',
            "INSTANCE: covfix.u_dut",
            'Fsm st "315725111"',
            'ANNOTATION: "a"',
        ))

    def test_annotation_between_coveritem_header_and_bins(self):
        text = "\n".join([
            'CHECKSUM: "3709936981 1751819096"',
            "covergroup covfix::cg",
            '\tcoveritem "cp_a"',
            'ANNOTATION: "b"',
            '\t\tbins "hi"',
        ]) + "\n"
        header, entries = covq.parse_el(text)
        self.assertEqual(len(entries), 1)
        e = entries[0]
        self.assertEqual(e.key, ("group", "covfix::cg", "cp_a", '"hi"'))
        self.assertEqual(e.annotation, "b")
        self.assertEqual(e.context[-2:], ('\tcoveritem "cp_a"', 'ANNOTATION: "b"'))

    def test_entry_el_text(self):
        header, entries, _ = self._parse()
        e22 = next(e for e in entries if e.line == 22)
        expected = header + "\n".join([
            'CHECKSUM: "1836372651 1089113957"',
            "INSTANCE: covfix.u_dut",
            'ANNOTATION: "y=2 only in debug mode"',
            "Block 17 \"3928107587\" \"y = 2'd2;\"",
        ]) + "\n"
        self.assertEqual(covq.entry_el_text(header, e22), expected)

    def test_crlf_and_trailing_spaces_are_ignored(self):
        header, entries, _ = self._parse()
        orig = [(e.line, e.key, e.context, e.text) for e in entries]
        mangled = "\r\n".join(ln + "  " for ln in EL_SAMPLE.rstrip("\n").split("\n")) + "\r\n"
        header2, entries2 = covq.parse_el(mangled)
        self.assertEqual([(e.line, e.key, e.context, e.text) for e in entries2], orig)


class Notes(unittest.TestCase):
    def setUp(self):
        covq.NOTES[:] = []
        _, entries = covq.parse_el(EL_SAMPLE)
        by = {e.line: e for e in entries}
        self.e22 = by[22]
        self.e23 = by[23]

    @staticmethod
    def _tmp(text):
        fh = tempfile.NamedTemporaryFile("w", suffix=".tsv", delete=False)
        fh.write(text)
        fh.close()
        return fh.name

    def test_emit_writes_notes_then_rows_and_clears(self):
        covq.note("a\tb")
        covq.note("a\tb")  # duplicate: not added twice
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            covq.emit(["x"], [[1]])
        self.assertEqual(buf.getvalue(), "# note: a b\nx\n1\n")
        self.assertEqual(covq.NOTES, [])

    def test_die_writes_notes_to_stderr(self):
        covq.note("a\tb")
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            with self.assertRaises(SystemExit) as cm:
                covq.die(2, "boom")
        self.assertEqual(cm.exception.code, 2)
        self.assertEqual(buf.getvalue(), "# note: a b\ncovq: boom\n")

    def test_read_items_skips_note_lines(self):
        header = "id\tmetric\tinstance\tfile\tline\tgroup\titem\tstatus\tcount\tgoal\n"
        row = "x\tline\tu\tf.sv\t3\tb\ts\tuncovered\t0\t-\n"
        plain = self._tmp(header + row)
        noted = self._tmp("# note: a\n# note: b\n" + header + row)
        try:
            self.assertEqual(covq.read_items(noted), covq.read_items(plain))
        finally:
            os.unlink(plain)
            os.unlink(noted)

    def test_read_ids_skips_note_lines(self):
        noted = self._tmp("# note: a\nid\nx\ny\n")
        try:
            self.assertEqual(covq.read_ids(noted), ["x", "y"])
        finally:
            os.unlink(noted)

    def test_el_notes_single_stale_checksum(self):
        lines = covq.el_notes("w.el", "simv.vdb", 4, [(self.e22, "stale_checksum", ("1 2", "3 4"))])
        self.assertEqual(lines, [
            'w.el:22 excluded nothing: Block 17 "3928107587" "y = 2\'d2;" (INSTANCE covfix.u_dut): '
            'CHECKSUM stale (file 1 2, design 3 4): RTL changed since the waiver was written',
            "w.el: 1 of 4 entries excluded nothing; `covq remap simv.vdb w.el` shows what they map to now",
        ])

    def test_el_notes_all_failed(self):
        lines = covq.el_notes("w.el", "v", 2, [(self.e22, "no_checksum", None), (self.e23, "no_checksum", None)])
        self.assertEqual(len(lines), 3)
        self.assertEqual(lines[-1],
                         "w.el: none of its 2 entries excluded anything "
                         "(mostly: no CHECKSUM line: pynpi ignores such entries, URG still applies them)")

    def test_el_notes_all_failed_stale_checksum_values(self):
        dropped = [(self.e22, "stale_checksum", ("1 2", "3 4")), (self.e23, "stale_checksum", ("1 2", "3 4"))]
        lines = covq.el_notes("w.el", "v", 2, dropped)
        self.assertEqual(lines[-1],
                         "w.el: none of its 2 entries excluded anything "
                         "(mostly: CHECKSUM stale (file 1 2, design 3 4): RTL changed since the waiver was written)")

    def test_el_notes_all_failed_no_instance_scope(self):
        dropped = [(self.e22, "no_instance", None), (self.e23, "no_instance", None)]
        lines = covq.el_notes("w.el", "v", 2, dropped)
        self.assertTrue(lines[-1].endswith("(mostly: no instance covfix.u_dut in the vdb)"))

    def test_el_notes_all_failed_has_no_placeholders(self):
        for dropped in ([
            (self.e22, "stale_checksum", ("1 2", "3 4")),
            (self.e23, "stale_checksum", ("1 2", "3 4")),
        ], [
            (self.e22, "no_instance", None),
            (self.e23, "no_instance", None),
        ]):
            for line in covq.el_notes("w.el", "v", 2, dropped):
                self.assertNotIn("{", line)
                self.assertNotIn("}", line)

    def test_el_notes_truncation(self):
        dropped = [(self.e22, "no_item", None)] * 25
        lines = covq.el_notes("w.el", "v", 25, dropped)
        self.assertEqual(len(lines), 22)
        self.assertEqual(lines[20], "w.el: ... and 5 more: no_item x5")
        self.assertEqual(lines[21],
                         "w.el: none of its 25 entries excluded anything "
                         "(mostly: CHECKSUM matches but the item no longer exists)")

    def test_el_notes_no_instance_fills_scope(self):
        e = self.e22._replace(scope="covfix.u_nope")
        lines = covq.el_notes("w.el", "v", 2, [(e, "no_instance", None)])
        self.assertIn("(INSTANCE covfix.u_nope): no instance covfix.u_nope in the vdb", lines[0])

    def test_el_notes_no_dropped(self):
        self.assertEqual(covq.el_notes("w.el", "v", 4, []), [])

    def test_el_printable(self):
        self.assertEqual(covq.el_printable("a\udcd6b"), "a\ufffdb")
        self.assertEqual(covq.el_printable("中文"), "中文")

    def test_el_notes_printable_scope(self):
        e = self.e22._replace(scope="covfix.u_dut\udcd6", scope_kind="INSTANCE")
        lines = covq.el_notes("w.el", "v", 2, [(e, "no_instance", None)])
        self.assertIn("covfix.u_dut\ufffd", lines[0])
        self.assertNotIn("\udcd6", "".join(lines))


class Remap(unittest.TestCase):
    def setUp(self):
        _, entries = covq.parse_el(EL_SAMPLE)
        by = {e.line: e for e in entries}
        self.e22 = by[22]
        self.e23 = by[23]
        self.e18 = by[18]
        self.e34 = by[34]
        self.e35 = by[35]

    @staticmethod
    def _read(text):
        fh = tempfile.NamedTemporaryFile("w", suffix=".tsv", delete=False)
        fh.write(text)
        fh.close()
        try:
            return covq.read_reasons(fh.name)
        finally:
            os.unlink(fh.name)

    def test_remap_result(self):
        self.assertEqual(covq.remap_result([]), "gone")
        self.assertEqual(covq.remap_result(["uncovered"]), "matched")
        self.assertEqual(covq.remap_result(["covered"]), "now_covered")
        self.assertEqual(covq.remap_result(["excluded"]), "already_excluded")
        self.assertEqual(covq.remap_result(["unreachable"]), "not_a_hole")
        self.assertEqual(covq.remap_result(["covered", "covered", "uncovered"]), "ambiguous")
        self.assertEqual(covq.remap_result(["covered", "excluded"]), "no_hole")

    def test_draft_reason_annotation(self):
        self.assertEqual(covq.draft_reason(self.e22, "old.el"), "UNCONFIRMED: y=2 only in debug mode")

    def test_draft_reason_fallback(self):
        self.assertEqual(covq.draft_reason(self.e23, "old.el"),
                         'UNCONFIRMED: migrated from old.el:23 (Block 25 "1324430327" "dead <= 1;")')

    def test_draft_reason_replaces_tabs(self):
        e = self.e22._replace(annotation="a\tb")
        self.assertNotIn("\t", covq.draft_reason(e, "old.el"))

    def test_draft_reason_surrogate_is_printable(self):
        e = self.e22._replace(annotation="a\udcd6")
        self.assertEqual(covq.draft_reason(e, "old.el"), "UNCONFIRMED: a\ufffd")

    def test_unconfirmed(self):
        self.assertTrue(covq.unconfirmed(" unconfirmed: x"))
        self.assertFalse(covq.unconfirmed("confirmed: UNCONFIRMED: x"))

    def test_read_reasons_refuses_unconfirmed(self):
        with self.assertRaises(SystemExit) as cm:
            self._read("id\treason\nabc\tUNCONFIRMED: x\n")
        self.assertEqual(cm.exception.code, 1)

    def test_read_reasons_accepts_checked(self):
        self.assertEqual(self._read("id\treason\nabc\tchecked: x\n"), [("abc", "checked: x")])

    def test_drop_lines(self):
        dropped = [(self.e22, "stale_checksum", ("1", "2")),
                   (self.e34, "no_checksum", None),
                   (self.e35, "unknown", None),
                   (self.e18, "no_module", None)]
        self.assertEqual(covq.drop_lines(dropped), [18, 22])

    def test_remap_cells(self):
        _, entries = covq.parse_el(EL_SAMPLE)
        by = {e.line: e for e in entries}
        self.assertEqual(covq.remap_cells(by[31]), ('bins "hi"', ""))
        e = by[22]._replace(annotation="a\tb")
        self.assertEqual(covq.remap_cells(e), ('Block 17 "3928107587" "y = 2\'d2;"', "a b"))


class NoWhy(unittest.TestCase):
    def test_no_why(self):
        # covq reads the database; judging a hole (static or what it needs) is the reader's
        sub = [a for a in covq.build_parser()._actions if a.dest == "cmd"][0]
        self.assertNotIn("why", sub.choices)
        self.assertNotIn("why", covq.DB_COMMANDS)


if __name__ == "__main__":
    unittest.main()
