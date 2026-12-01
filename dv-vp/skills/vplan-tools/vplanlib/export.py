"""Markdown group export — one readable .md file per feature group (中文结构).

Splits the vPlan into per-group files so a human can read one feature group at
a time instead of scanning a 20-column CSV. The group is the first two segments
of the Feature_ID (MOD.GROUP); rows whose ID has no group segment fall into an
`_unclassified.md` file.

The document structure is Chinese: headings, column labels, the distribution
labels and the common enum values (Method / Level / Priority / Coverage_Method)
all render in Chinese; Feature_IDs and coverage names stay as the identifiers
they are. The layout is compact: a summary table for a quick scan, then one
short section per feature listing only the non-empty detail fields (Spec_Hash
and anything already in the summary table are omitted), with Description and
Verification_Goal rendered as paragraphs where newlines survive.

The command reads through `Store.open` (a SQLite `.db`) or `Store.load_csv` (a
legacy CSV plan) and never writes the vPlan, so the Iron Law does not reach it —
this is a reader, like `query --json` or `export-csv`.
"""

import os

from .commands import frequency, out, parse, die
from .store import Store, StoreError

# Chinese label for each column, used for summary-table headers and the
# per-feature bullet labels. Feature_ID stays English in headings — it is an
# identifier, not prose.
COL_LABELS = {
    "Feature_ID": "特征ID",
    "Req_Location": "需求位置",
    "Spec_Hash": "规格哈希",
    "Feature": "特征",
    "Sub_Feature": "子特征",
    "Description": "描述",
    "Verification_Goal": "验证目标",
    "Pass_Fail": "通过标准",
    "Test_Type": "测试类型",
    "Method": "方法",
    "Level": "层级",
    "Priority": "优先级",
    "Coverage_Method": "覆盖方法",
    "Link_to_Coverage": "覆盖链接",
    "Cov": "覆盖设计",
    "Missing_Coverage": "缺失覆盖说明",
    "FV_Type": "形式验证类型",
    "Gen": "激励生成",
    "Chk": "检查机制",
    "TB_Component": "TB组件",
}

# Enum values rendered in Chinese in the summary table and distribution line.
# A value not in the map (free text, or a value the schema never met) passes
# through unchanged — the map narrows, never mangles.
ENUM_LABELS = {
    "Method": {
        "formal": "形式验证", "sim": "仿真", "static": "静态",
        "emulation": "仿真加速", "env": "环境",
    },
    "Level": {
        "unit": "单元", "block": "模块", "defer": "延迟",
        "soc": "SoC", "subsystem": "子系统",
    },
    "Priority": {
        "basic": "基础", "interactive": "交互", "secondary": "次要",
    },
    "Coverage_Method": {
        "Testcase": "测试用例", "Functional Coverage": "功能覆盖率",
        "Assertion Coverage": "断言覆盖率", "Code Coverage": "代码覆盖率",
        "N/A": "不适用",
    },
}

# The per-group summary table: enough to scan a group, short enough to stay on
# the page. These columns are NOT repeated in the per-feature sections.
SUMMARY_COLS = (
    "Feature_ID", "Sub_Feature", "Method", "Level", "Priority",
    "Link_to_Coverage", "TB_Component",
)
# Long free-text columns, rendered as paragraphs rather than bullets.
PROSE_COLS = ("Description", "Verification_Goal")
# Noise columns shown only when --fields names them explicitly.
NOISE_COLS = ("Spec_Hash",)


def _label(col):
    return COL_LABELS.get(col, col)


def _display(col, value):
    """A column value with the common enum values translated to Chinese.

    Matches case-insensitively, because the schema is the only authority on
    enum spelling and a plan that drifted deserves a label, not a crash.
    """
    if not value:
        return value
    mapping = ENUM_LABELS.get(col, {})
    lowered = value.lower()
    for key, label in mapping.items():
        if key.lower() == lowered:
            return label
    return value


def _cell(text):
    """Escape a value for a markdown table cell.

    `|` would break the row; a newline would break the row in a different way,
    so both are neutralised. Everything else renders as-is, including `<`, `>`
    and `&`, which markdown does not require escaping inside a table.
    """
    return text.replace("|", "\\|").replace("\r", "").replace("\n", "<br>")


def _bullet_value(text):
    """A value inside a bullet: newlines become <br> so the list survives."""
    return text.replace("\r", "").replace("\n", "<br>")


def _group_key(fid):
    """The file a row belongs to, from the first two Feature_ID segments."""
    segs = fid.split(".")
    if len(segs) >= 2 and segs[0] and segs[1]:
        return "%s.%s" % (segs[0], segs[1])
    return "_unclassified"


def _group_display(key):
    return "未分类" if key == "_unclassified" else key


def _open_store(path, sch):
    """Open the truth source: a SQLite .db, or a legacy CSV plan.

    export-groups is a reader, so it accepts a legacy CSV directly instead of
    forcing an `import-csv` migration first. Store.open refuses a non-SQLite
    file with a message that says so; everything else is re-raised.
    """
    try:
        store = Store.open(path, sch)
    except StoreError as exc:
        if "not a SQLite vPlan" not in str(exc):
            raise
        store = Store.load_csv(path, sch)
    return store


def _distribution(rows, idx, col):
    """One distribution line per column, reusing the stats frequency labels."""
    dist = frequency([r[idx[col]] for r in rows])
    if not dist:
        return ""
    parts = []
    for v, c in dist:
        label = _display(col, v)
        if label == "(NULL)":
            label = "(空)"
        elif label.startswith("Other ("):
            label = label.replace("Other (", "其他 (", 1)
        parts.append("%s=%d" % (label, c))
    return "%s: %s" % (_label(col), ", ".join(parts))


def _render_group(key, rows, idx, fields):
    lines = []
    lines.append("# 特征组 %s" % _group_display(key))
    lines.append("")
    lines.append("> %d 个特征" % len(rows))
    dists = [_distribution(rows, idx, c) for c in ("Method", "Level", "Priority")]
    dists = [d for d in dists if d]
    if dists:
        lines.append("> " + " · ".join(dists))
    lines.append("")

    lines.append("| %s |" % " | ".join(_label(c) for c in SUMMARY_COLS))
    lines.append("|%s" % "---|" * len(SUMMARY_COLS))
    for r in rows:
        cells = []
        for c in SUMMARY_COLS:
            v = r[idx[c]]
            if c in ("Method", "Level", "Priority"):
                v = _display(c, v)
            cells.append(_cell(v))
        lines.append("| %s |" % " | ".join(cells))
    lines.append("")

    detail_cols = [
        c for c in fields
        if c not in ("Feature_ID",) + SUMMARY_COLS + PROSE_COLS + NOISE_COLS
    ]
    for r in rows:
        lines.append("## %s" % r[idx["Feature_ID"]])
        lines.append("")
        bullets = [(c, r[idx[c]]) for c in detail_cols if r[idx[c]]]
        for c, v in bullets:
            lines.append("- **%s:** %s" % (_label(c), _bullet_value(v)))
        if bullets:
            lines.append("")
        for c in PROSE_COLS:
            if c in fields and r[idx[c]]:
                lines.append("**%s**" % _label(c))
                lines.append("")
                lines.append(r[idx[c]])
                lines.append("")
        lines.append("")
    return "\n".join(lines) + "\n"


def _render_index(groups, total):
    lines = ["# 特征组", ""]
    lines.append("> %d 个特征，%d 个分组" % (total, len(groups)))
    lines.append("")
    lines.append("| 分组 | 特征数 | 文件 |")
    lines.append("|---|---|---|")
    for key, fname, count in groups:
        lines.append("| %s | %d | `%s` |" % (_group_display(key), count, fname))
    lines.append("")
    lines.append("由 `vplan.py export-groups` 生成。")
    return "\n".join(lines) + "\n"


def cmd_export_groups(argv, sch):
    """Entry point from vplan.py dispatch."""
    pos, flags, rest = parse(argv, values=("--out", "--fields"))
    for a in rest:
        die("ERROR: unknown flag: %s" % a)
    if not pos:
        die("ERROR: usage: export-groups <db|csv> --out=<dir> [--fields=A,B]")
    path = pos[-1]
    out_dir = flags.get("--out", "")
    if not out_dir:
        die("ERROR: --out=<dir> is required")

    field_arg = flags.get("--fields", "")
    if field_arg:
        fields = [f for f in field_arg.split(",") if f]
    else:
        # Default projection drops the noise columns; --fields is the way back
        # in for a reader who actually wants Spec_Hash on the page.
        fields = [c for c in sch.names if c not in NOISE_COLS]
    for f in fields:
        if f not in sch.names:
            die("ERROR: no such column: %s" % f)

    store = _open_store(path, sch)
    try:
        idx = {name: i for i, name in enumerate(sch.names)}
        rows = store.rows()
        if not rows:
            die("ERROR: %s has no rows" % os.path.basename(path))

        groups = {}
        for r in rows:
            groups.setdefault(_group_key(r[idx["Feature_ID"]]), []).append(r)

        os.makedirs(out_dir, exist_ok=True)
        index = []
        for key in groups:
            fname = key + ".md"
            with open(os.path.join(out_dir, fname), "w", encoding="utf-8") as fh:
                fh.write(_render_group(key, groups[key], idx, fields))
            index.append((key, fname, len(groups[key])))

        with open(os.path.join(out_dir, "index.md"), "w", encoding="utf-8") as fh:
            fh.write(_render_index(index, len(rows)))

        out("exported %d features in %d groups to %s" % (len(rows), len(index), out_dir))
        for key, fname, count in index:
            out("  %-28s %4d  %s" % (key, count, fname))
        return 0
    finally:
        store.conn.close()
