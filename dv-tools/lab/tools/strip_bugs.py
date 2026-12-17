#!/usr/bin/env python3
"""Copy a source tree with BUG_* conditionals resolved and answer markers removed.

usage: strip_bugs.py SRC_DIR OUT_DIR [--enable BUG_X]

Only `ifdef/`ifndef/`else/`endif whose macro starts with BUG_ are resolved;
every other preprocessor line is copied verbatim. A `// ANSWER:BUG_X` marker
on a kept line is deleted and reported on stdout as
    ANSWER<TAB><path relative to OUT_DIR><TAB><line number in the output file><TAB><DIV path or ->

Comments inside any BUG_ block (either branch) can describe the bug, so
comment-only lines there are dropped and trailing comments are cut; each is
reported on stdout as
    BUGCOMMENT<TAB><path relative to OUT_DIR><TAB><comment text>
so gen_cases.sh / check_cases.sh can prove none of them reached a case.
"""
import argparse
import os
import re
import sys

COND = re.compile(r"^\s*`(ifdef|ifndef)\s+(BUG_\w+)\s*$")
ELSE = re.compile(r"^\s*`else\b")
ENDIF = re.compile(r"^\s*`endif\b")
OPEN_ANY = re.compile(r"^\s*`(ifdef|ifndef)\b")
MARK = re.compile(r"\s*//\s*ANSWER:(BUG_\w+)(?:\s+DIV:(\S+))?\s*$")
COMMENT_ONLY = re.compile(r"^\s*//(.*)$")
TRAIL = re.compile(r"\s*//(.*)$")


def strip_file(lines, enabled):
    """Return (output lines, [(marker macro, output line no, div signal or '-')],
    [comment text dropped from inside a BUG_ block])."""
    out, answers, comments = [], [], []
    # stack entries: (is_bug_cond, branch_active, parent_active)
    stack = []
    active = True
    for line in lines:
        m = COND.match(line)
        if m:
            on = (m.group(2) in enabled) == (m.group(1) == "ifdef")
            stack.append((True, on, active))
            active = active and on
            continue
        if OPEN_ANY.match(line):
            stack.append((False, None, active))
        elif stack and ELSE.match(line) and stack[-1][0]:
            is_bug, on, parent = stack[-1]
            stack[-1] = (is_bug, not on, parent)
            active = parent and not on
            continue
        elif stack and ENDIF.match(line):
            is_bug, _, parent = stack.pop()
            if is_bug:
                active = parent
                continue
        in_bug = any(e[0] for e in stack)
        mk = MARK.search(line)
        if mk:
            line = MARK.sub("", line.rstrip("\n")) + "\n"
        if in_bug:
            mc = COMMENT_ONLY.match(line)
            if mc:
                comments.append(mc.group(1).strip())
                continue
            mt = TRAIL.search(line)
            if mt:
                comments.append(mt.group(1).strip())
                line = TRAIL.sub("", line.rstrip("\n")) + "\n"
        if not active:
            continue
        if mk:
            answers.append((mk.group(1), len(out) + 1, mk.group(2) or "-"))
        out.append(line)
    return out, answers, comments


def main():
    p = argparse.ArgumentParser()
    p.add_argument("src")
    p.add_argument("out")
    p.add_argument("--enable", action="append", default=[])
    a = p.parse_args()
    enabled = set(a.enable)
    for root, _, files in os.walk(a.src):
        for name in sorted(files):
            src = os.path.join(root, name)
            rel = os.path.relpath(src, a.src)
            dst = os.path.join(a.out, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(src) as fh:
                lines = fh.readlines()
            out, answers, comments = strip_file(lines, enabled)
            with open(dst, "w") as fh:
                fh.writelines(out)
            for macro, ln, div in answers:
                if macro in enabled:
                    print("ANSWER\t%s\t%d\t%s" % (rel, ln, div))
            for text in comments:
                if text:
                    print("BUGCOMMENT\t%s\t%s" % (rel, text))
    return 0


if __name__ == "__main__":
    sys.exit(main())
