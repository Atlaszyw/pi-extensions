"""Unit tests for the pure-Python parts of covq.py (no pynpi needed)."""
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


if __name__ == "__main__":
    unittest.main()
