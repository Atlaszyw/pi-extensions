"""Per-stage dispatch documents: the subagent reads this file, never a paraphrase.

The documents are executed by a weak model, so each one is self-contained. What a stage must not see is
simply never written into its document: stage 1 gets no rtl/env path, the judge (stage 4) gets only the package."""
import json
import os
import re

from . import docs, envcfg, store
from .store import StoreError

BATCH = 15
BATCH_STATUS = {2: "draft", 3: "mapped"}
SKILL = {1: "extracting-checker-rules", 2: "mapping-checker-signals", 3: "writing-behavior-checkers",
         4: "triaging-checker-failures"}
REVIEW_SKILL = "mapping-checker-signals"
TABLE_COLS_S1 = ("Chk_ID", "Spec_Ref", "Spec_Quote", "Category", "Property", "Preconditions", "Switches",
                 "Threshold", "Status")
VERDICT_VALUES = ("DUT_VIOLATES", "DUT_CONFORMS", "RULE_MISREAD", "ENV_VIOLATES_CONTRACT", "UNDECIDABLE")
HEADLESS = ("子 agent 一律同步调用，禁止后台（background）运行；不要以\"等待某个任务\"结束回合。"
            "完成条件检查通过后立即写报告并返回检查结果。")


# ---- batching -----------------------------------------------------------------

def _env_problem(d, rows):
    try:
        cfg = envcfg.load(d)
    except StoreError as e:
        return str(e)
    errs = envcfg.validate(cfg, need_uvm=any(r["Form"] == "uvm_comp" for r in rows))
    return "; ".join(errs)


def batches(d, stage):
    """Stage 1: lists of section ids. Stage 2/3: lists of Chk_IDs, at most BATCH per batch.
    Stage 2 with nothing to map but a missing/invalid env.toml gives one empty batch (an env-only dispatch)."""
    meta = store.load_meta(d)
    if stage == 1:
        return docs.batches(meta)
    rows = store.read_table(d, "checkers")
    ids = [r["Chk_ID"] for r in rows if r["Status"] == BATCH_STATUS[stage]]
    out = [ids[i:i + BATCH] for i in range(0, len(ids), BATCH)]
    if stage == 2 and not out and _env_problem(d, rows):
        return [[]]
    return out


# ---- shared pieces ------------------------------------------------------------

def _skills_root(tool):
    return os.path.dirname(os.path.dirname(os.path.abspath(tool)))


def _ref(tool, skill, *parts):
    return os.path.join(_skills_root(tool), skill, "reference", *parts)


def _json(x):
    return json.dumps(x, ensure_ascii=False, indent=1)


def _load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise StoreError(f"cannot read {path}: {e}")
    return data if isinstance(data, dict) else {}


def _row(d, chk, want, why):
    for r in store.read_table(d, "checkers"):
        if r["Chk_ID"] == chk:
            if r["Status"] not in want:
                raise StoreError(f"{chk} is in Status={r['Status']!r}; {why} needs Status in {sorted(want)}")
            return r
    raise StoreError(f"no checkers row {chk}")


def _tdir(d, chk):
    return os.path.join(d, "triage", chk)


def _verdict(d, chk):
    p = os.path.join(_tdir(d, chk), "verdict.json")
    if not os.path.isfile(p):
        raise StoreError(f"{p} not found; the judge's verdict must exist first")
    return _load_json(p)


def _sec_block(s):
    return f"=== {docs.doc_name(s.doc)} {s.sid} {s.title} ===\n{s.text}\n"


def _pending_cmd(w, d, stage, chk):
    return f"{w} pending --dir={d} --as-stage={stage} --chk={chk} --ref='<Spec_Ref>' --question='<疑问>'"


def _writing_rules(w, d, stage, tables):
    return ["## 写入规则（必须遵守）", "",
            f"1. 所有写入只能通过 `{w} add|set|delete <table> --dir={d} --as-stage={stage} --set=Col=Value ...`"
            f"（本阶段可写：{tables}），每条命令直接写在 bash 调用里执行；同一个 bash 调用内用 for 循环批量执行也可以。"
            "含 `|`、`;`、空格或花括号的值必须整体加单引号，例如 `--set='Map_Keys=req;gnt'`、"
            "`--set='Spec_Quote=第一段 || 第二段'`，否则 shell 会把 `|` 当成管道、把 `;` 当成命令分隔。"
            "值本身含单引号 `'` 时，在单引号包住的值里把它写成 `'\\''`，例如 `--set='Property=不得撤销 '\\''valid'\\'' 信号'`。"
            + (f"待确认的疑问只能用 `pending` 子命令登记（它不带 table 和 `--set`）：`{_pending_cmd(w, d, stage, '<Chk_ID>')}`。"
               if stage in (1, 2, 3) else ""),
            f"2. 不得用编辑器、重定向、csv 脚本、sqlite 或任何其他方式修改 `{d}` 下的 CSV 或 pending.md；"
            "不得把命令先写进脚本文件再执行。" + ("例外：只有 `env.toml` 可以直接写文件。" if stage == 2 else ""),
            f"3. 读取用 `{w} query <table> --dir={d} [--where=Col=Value] [--fields=A,B] [--json]`。", ""]


def _render(d, stage_label, skill, task_extra, inputs, fills, rules, report, completion):
    L = [f"# 派发文档 {stage_label} — `{skill}`", "",
         "## 任务", "",
         f"加载 skill `{skill}`，按它的流程完成下面的任务。" + task_extra
         + "你的返回值是本文末尾“完成条件”的检查结果。", "",
         "## 输入", ""] + inputs + ["", "## 你负责填写", ""] + fills + [""] + rules \
        + ["## 报告", "", report, "", "## 完成条件", ""] + completion \
        + ["", "## 无人值守运行", "", HEADLESS, ""]
    return "\n".join(L)


def _lint_done(w, d, stage, scope):
    return [f"运行 `{w} lint --dir={d} --stage={stage}`：ERROR 必须为 0；每条 WARN 在报告中给出书面说明。"
            + scope,
            "不得为了消除 WARN 或绕开 ERROR 而改动与本任务无关的行、伪造引文或证据；"
            "WARN 的唯一出口是书面说明，ERROR 的唯一出口是修正内容本身。"]


def _report_path(d, name):
    """reports/<name>.md; never an existing file (a counter is appended), so a new dispatch cannot be pointed at an
    earlier dispatch's report."""
    name = re.sub(r"[^A-Za-z0-9_.-]", "_", name.replace("§", "s"))
    base = os.path.join(d, "reports", name)
    p, n = base + ".md", 1
    while os.path.exists(p):
        n += 1
        p = f"{base}_{n}.md"
    return p


def _first(ids, default):
    return ids[0] if ids else default


def _report_text(w, d, path, extra="", stats=True):
    text = (f"写到 `{path}`，包含：做了什么、判断依据、没把握或有歧义的地方、开放问题。{extra}"
            "这个报告文件是明确要求的交付物，必须写出来；即使你的通用规则不鼓励创建 .md 文件，这里也照写。")
    if stats:
        text += f"统计块粘贴 `{w} stats --dir={d}` 的原样输出，不手工计数。"
    return text


# ---- stage 1 ------------------------------------------------------------------

def _s1_batch(d, tool, w, b):
    meta = store.load_meta(d)
    bs = docs.batch_sections(meta)
    if not 1 <= b <= len(bs):
        raise StoreError(f"stage 1 has {len(bs)} batch(es); --batch={b} is out of range")
    sections = bs[b - 1]
    have = {(s.doc, s.sid) for s in sections}
    rel, seen = [], set()
    for s in sections:
        for r in docs.related_to(meta, [s]):  # anchored on this spec section, not on every doc's same number
            k = (r.doc, r.sid)
            if k not in have and k not in seen:
                seen.add(k)
                rel.append(r)
    cats = _ref(tool, SKILL[1], "categories.md")
    rw = _ref(tool, SKILL[1], "rule-writing.md")
    rep = _report_path(d, f"s1_b{b}_{_first([s.sid for s in sections], 'x')}")
    inputs = [f"- chk 目录：`{d}`",
              f"- 类别表：`{cats}`；写法指南：`{rw}`",
              f"- 本批小节 {', '.join(s.sid for s in sections)}，原文如下（已内嵌，不需要另找文档）：", "",
              "````text"] + [_sec_block(s) for s in sections] + ["````", "",
              "- 与本批小节相关的其他小节（裁决、全局约定、对本批小节的引用），原文如下：", "", "````text"] \
        + ([_sec_block(s) for s in rel] if rel else ["(无)"]) + ["````", "",
                                                                f"- 需要核对其他小节时：`{w} sections --dir={d} --show=<小节号>`，例如 `--show=§5`"
                                                                "（每个文档里的同号小节都会列出；只看一个文档写 "
                                                                "`--show=<文档名>:<小节号>`）。"]
    fills = ["本批小节里每一条可检查的规则写成 `checkers` 的一行，列：" + "、".join(TABLE_COLS_S1) + "。",
             "- `Spec_Quote` 必须逐字摘自上面的原文；多段引文之间用 ` || `（空格、两条竖线、空格）分隔。",
             "- `Category` 取类别表中的缩写，或 `NEW:<名称>`；`Chk_ID` 写成 `CHK_<类别>_<三位数字>`。",
             "- `Property`、`Preconditions` 用规格的措辞写，不要出现 RTL 信号名。",
             "- `Threshold` 写成 `<n>@§<小节>`、`csr:<NAME>@§<小节>`（NAME 为大写字母、数字、下划线，取自 doc 中的 CSR 名）或 `?`；无阈值留空。",
             "- **每一行都必须带 `--set=Status=draft`**（有疑问的行用 `Status=pending`，并运行 "
             f"`{_pending_cmd(w, d, 1, '<Chk_ID>')}` 登记疑问；不要直接编辑 pending.md）。"
             "Status 为空的行会让阶段 2 无法开始。",
             "- 只凭单个接口的信号就能判定的接口行为规则不写成行：在 `sections` 表加一行，Disposition 填 `interface` 并写 Note。",
             "- 本批每个小节都要有归属，必要时在 `sections` 表加一行（Doc、Section、Title、Disposition、Note）：",
             "  - `rows`：本小节的规则已由 checkers 行体现，包括内容并入了引用别的小节 Spec_Ref 的行的修订小节。"
             "只写 `rows` 这一行就满足覆盖检查，Note 可选（可列出相关 Chk_ID 便于追溯）。",
             "  - `none`：没有行为规则，Note 写理由（必填）。",
             "  - `interface`：含单接口规则（只凭单个接口信号就能判定的，不写成行）；Note 列出这些规则的编号（必填）。"
             "小节同时有行也填 `interface`。",
             "- 规格以外的文档（裁决）优先于规格原文；引用裁决时 `Spec_Quote` 取裁决原文。"]
    rules = _writing_rules(w, d, 1, "`checkers`、`sections`") + [
        "4. 在上面的原文之外，不要读取任何 RTL 或环境文件；规则只来自文档。", ""]
    done = _lint_done(w, d, 1, "只处理与本批小节、本批行有关的 ERROR；其他批次尚未完成造成的 ERROR 不是你的问题，"
                               "在报告中点名注明即可。")
    return os.path.basename(rep)[:-3], f"stage 1 批次 {b}", _render(
        d, f"stage 1 批次 {b}", SKILL[1], "", inputs, fills, rules, _report_text(w, d, rep), done)


def _s1_reextract(d, tool, w, chk):
    row = _row(d, chk, {"reextract"}, "reextract dispatch")
    quotes = _verdict(d, chk).get("doc_quotes") or []
    rep = _report_path(d, f"s1_re_{chk}")
    cur = {c: row[c] for c in TABLE_COLS_S1}
    inputs = [f"- chk 目录：`{d}`",
              f"- 类别表：`{_ref(tool, SKILL[1], 'categories.md')}`；写法指南：`{_ref(tool, SKILL[1], 'rule-writing.md')}`",
              f"- 这一行（{chk}）当前的内容：", "", "```json", _json(cur), "```", "",
              "- 裁判认为这一行误读了规格，并给出以下文档原文（doc_quotes）作为依据：", ""] \
        + [f"  - {q}" for q in quotes] \
        + ["", f"- 需要看这些引文所在的小节时：`{w} sections --dir={d} --show=<小节号>`。"]
    fills = [f"重写 `checkers` 中 `Chk_ID={chk}` 这一行，使它与上面的 doc_quotes 一致。Chk_ID 和 Category 都不变：重提模式下永远不要改 Category（工具会拒绝与 Chk_ID 不一致的类别）。",
             "- 用 `set` 修改：`--key=Chk_ID=" + chk + "`，可改列为 " + "、".join(TABLE_COLS_S1[1:]) + "。",
             "- `Spec_Quote` 必须逐字摘自文档，多段之间用 ` || ` 分隔。",
             "- 一般情况：**必须带 `--set=Status=draft`**（仍有疑问则 `Status=pending`，并运行 "
             f"`{_pending_cmd(w, d, 1, chk)}` 登记疑问；不要直接编辑 pending.md）。",
             "- 引文表明类别本身错了：Category 保持原值不改；其他列按引文能改对的都改对；`Status=pending`（不能留 draft）；运行 "
             f"`{_pending_cmd(w, d, 1, chk)}`，其中 `--question` 写成“类别应为 <X>（理由），需人工处理”；"
             "并在报告里加一节，标题就写“需要人工处理”，写明 Chk_ID、应改成的类别和理由。不要 delete 再 add。"]
    rules = _writing_rules(w, d, 1, "`checkers`") + [
        "4. 只改这一行；不要读取 RTL、波形或日志，也不要改其他行。", ""]
    done = _lint_done(w, d, 1, f"只处理与 {chk} 有关的 ERROR。")
    return f"s1_re_{chk}", f"stage 1 重提 {chk}", _render(
        d, f"stage 1 重提 {chk}", SKILL[1], "", inputs, fills, rules, _report_text(w, d, rep), done)


# ---- stage 2 ------------------------------------------------------------------

def _rtlq_path():
    """dv-debug's rtlq.py (fsdb-tool next to this skill), or the one beside chkgen in a flat install."""
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(here))))
    for p in (os.path.join(repo, "dv-tools", "fsdb-tool", "rtlq.py"), os.path.join(here, "rtlq.py")):
        if os.path.isfile(p):
            return p
    return None


def _s2_common(d, tool, w, meta, rows, extra_inputs, label, rname, task_extra, env_only=False):
    envtoml = os.path.join(d, "env.toml")
    ref = lambda n: _ref(tool, SKILL[2], n)  # noqa: E731
    inputs = [f"- chk 目录：`{d}`", f"- RTL 目录：`{meta['rtl']}`", f"- 环境目录：`{meta['env']}`",
              f"- env.toml（你写）：`{envtoml}`；格式见 `{ref('env-toml.md')}`；映射方法见 `{ref('mapping-guide.md')}`"]
    rq = _rtlq_path()
    if rq:
        inputs.append(f"- rtlq（只读的 RTL 查询，用法见 mapping-guide.md 第 2 节）：`python3 {rq}`")
    inputs += extra_inputs
    if env_only:
        fills = ["本批没有需要映射的行（no rows to map）；只需要写 env.toml：",
                 f"- 写 `{envtoml}`：`[env]`、`[build]`、`[remote]` 三段，按 env-toml.md 的字段表，从环境目录里的 "
                 "编译脚本、仿真入口和 tb 顶层读出真实值，不要猜。"]
    else:
        fills = ["对本批每一行：",
                 "- 把它的 Map_Keys 里每个 Concept 写进 `signal_map`（已存在的 Concept 不重复写，需要修正才 `set`）。列："
                 "Concept、Scope、Signal、Width、Align、Evidence、Confidence。",
                 "  - `Signal` 只能是信号名或位切片（形如 `name` 或 `name[3:0]`），不能写表达式；组合条件拆成多个 Concept。",
                 "  - `Evidence` 写成 `<rtl 目录下相对路径>:<行号>`，必须真实存在。",
                 "  - `Confidence` 取 `certain`、`inferred`、`ambiguous`；`ambiguous` 的 Concept 不能被行使用，"
                 "该行改为 `Status=pending` 并运行 `" + _pending_cmd(w, d, 2, "<Chk_ID>") + "` 登记问题（不要直接编辑 pending.md）。",
                 "- 在 `checkers` 设置该行的 `Observability`（`port` 或 `internal`）、`Map_Keys`（Concept 名用 `;` 分隔）和 "
                 "`Status=mapped`。",
                 f"- `{envtoml}` 不存在或无效时一并写好（已有且有效的不要改）。"]
    rules = _writing_rules(w, d, 2, "`signal_map`、`checkers` 的 Observability/Map_Keys/Status") + [
        f"4. 本阶段唯一的例外：`{envtoml}` 可以直接写文件，只限这一个文件；其余产物一律走命令。",
        "5. 不要运行 `compile` 或 `smoke`；环境探测由编排器完成，`s2/env-unprobed` 这条 ERROR 是预期的。", ""]
    done = _lint_done(w, d, 2, "只处理与本任务有关的 ERROR；`s2/env-unprobed` 以及其他批次的行尚未映射造成的 ERROR "
                               "不是你的问题，在报告中点名注明即可。")
    return rname, label, _render(d, label, SKILL[2], task_extra, inputs, fills, rules,
                                  _report_text(w, d, _report_path(d, rname)), done)


def _s2_batch(d, tool, w, b):
    meta = store.load_meta(d)
    bs = batches(d, 2)
    if not 1 <= b <= len(bs):
        raise StoreError(f"stage 2 has {len(bs)} batch(es); --batch={b} is out of range")
    ids = bs[b - 1]
    rows = [r for r in store.read_table(d, "checkers") if r["Chk_ID"] in ids]
    inputs = [f"- 本批的行（{len(rows)} 行，JSON）：", "", "```json", _json(rows), "```"] if rows else \
        ["- 本批没有需要映射的行（no rows to map）；env.toml 缺失或无效，所以派发这份只写 env.toml 的任务。"]
    return _s2_common(d, tool, w, meta, rows, inputs, f"stage 2 批次 {b}",
                       f"s2_b{b}_{_first(ids, 'env')}", "", env_only=not rows)


def _s2_fix(d, tool, w, chk):
    meta = store.load_meta(d)
    row = _row(d, chk, {"fix_map"}, "stage-2 fix dispatch")
    rm = (meta.get("remaps") or {}).get(chk)
    # explicit state: remap sets open, stage 2 (mapped/pending) and verdict/review clear it
    if rm and rm.get("open"):
        ex = ["- 要补映射的行（JSON）：", "", "```json", _json([row]), "```", "",
              "- 阶段 3 提出的缺失概念请求（没有裁判结论，这不是分诊修复）：", "",
              f"  - 缺失的 Concept：`{rm['concept']}`", f"  - 原因：{rm['reason']}", "",
              "- 把这个 Concept 按常规方式映射进 `signal_map`（Evidence 写 file:line），并把它加进该行的 `Map_Keys`（已有的 "
              "Concept 保留），再把 `Status` 设回 `mapped`。",
              "  - 在 RTL 里找不到、或有多种读法：Confidence 记 `ambiguous`，该行 `Status=pending`，并运行 "
              f"`{_pending_cmd(w, d, 2, chk)}` 登记问题。",
              "- 不要改规则的语义列。"]
        return _s2_common(d, tool, w, meta, [row], ex, f"stage 2 修复 {chk}", f"s2_fix_{chk}",
                          f"本次只为 {chk} 补映射缺失的概念。")
    v = _verdict(d, chk)
    ex = ["- 要修正的行（JSON）：", "", "```json", _json([row]), "```", "",
          "- 裁判的结论：", "", "```json",
          _json({k: v.get(k) for k in ("verdict", "fix_class", "reason", "evidence") if k in v}), "```"]
    rp = os.path.join(_tdir(d, chk), "review.json")
    if os.path.isfile(rp):
        ex += ["", "- 复核的结果（JSON）：", "", "```json", _json(_load_json(rp)), "```"]
    ex += ["", "- 只改映射：reason 指出哪个 Concept 的映射有误，核对 RTL 后：",
          "  - 映射确有错：用 `set signal_map` 修正，再把该行 `Status` 设回 `mapped`。",
          "  - 核对后映射是对的：不改 signal_map，`Status=pending`，并运行 "
          f"`{_pending_cmd(w, d, 2, chk)}` 登记问题，问题里把双方证据都写上（裁判认为 <概念> 有误的依据，以及 RTL 证据 file:line）；"
          "不要为了让检查器通过而改映射。",
          "- 不要改规则的语义列。"]
    return _s2_common(d, tool, w, meta, [row], ex, f"stage 2 修复 {chk}", f"s2_fix_{chk}",
                      f"本次只修正 {chk} 的映射。")


# ---- stage 3 ------------------------------------------------------------------

def _smap_rows(d, rows):
    keys = []
    for r in rows:
        for k in r["Map_Keys"].split(";"):
            k = k.strip()
            if k and k not in keys:
                keys.append(k)
    smap = {r["Concept"]: r for r in store.read_table(d, "signal_map")}
    return [smap[k] for k in keys if k in smap]


def _s3_common(d, tool, w, meta, rows, extra, label, rname, task_extra, fills=None):
    """fills=None: the batch wording; the fix dispatch passes its own (implementation fix or pending, R31)."""
    ref = _ref(tool, SKILL[3])
    inputs = [f"- chk 目录：`{d}`", f"- 环境目录：`{meta['env']}`；生成的 .sv 文件写在 `{os.path.join(meta['env'], 'checkers', 'gen')}` 下",
              f"- env.toml：`{os.path.join(d, 'env.toml')}`",
              f"- 参考资料目录：`{ref}`（先读 conventions.md；patterns/ 下是各类别的写法样例）",
              f"- 基础设施文件（chk_pkg.sv 等）由命令生成，生成前先运行：`{w} scaffold --dir={d}`",
              f"- 要处理的行（JSON）：", "", "```json", _json(rows), "```", "",
              "- 这些行用到的 signal_map 行（JSON）：", "", "```json", _json(_smap_rows(d, rows)), "```"] + extra
    fills = fills or ["对每一行写出 SystemVerilog 检查器，并在 `checkers` 登记：",
             "- 断言标签 `a_<Chk_ID>`，前提覆盖 `c_<Chk_ID>`，并调用 `chk_register(\"<Chk_ID>\")`；"
             "失败一律通过 chk_pkg 的接口上报，不要自己写 `[CHK:` 字样。",
             "- 不使用 `s_eventually` 和 `##[m:$]`。",
             "- 用 `set checkers` 写 `Form`、`Artifact`（相对环境目录的 .sv 路径，多个文件用 `;` 分隔）和 `Status=generated`。",
             "- `Status=pending` 的行只留一行 `TODO(pending:<Chk_ID>)` 注释，不写有效断言。",
             "- 某一行不改规则语义就写不出来，或它的映射不可用：不要猜着实现；对该行 `set Status=pending`，并运行 "
             f"`{_pending_cmd(w, d, 3, '<Chk_ID>')}` 登记问题（写清缺什么、为什么写不出来）。",
             "- 需要的概念不在这一行的 Map_Keys 里（不管 signal_map 里有没有）：对该行运行 "
             f"`{w} remap --dir={d} --as-stage=3 --chk=<Chk_ID> --concept=<概念名> --reason='<为什么需要>'`"
             "（每行只能 remap 一次；第二次缺概念就走 pending）。remap 之后这一行不要再写代码。",
             "- 行的 Property/Preconditions 用了文档里定义的术语或条件，但这一行自己的列里没有写明定义（阶段 1 缺口）："
             "不要去查文档补定义；对该行 `set Status=pending` 并运行 "
             f"`{_pending_cmd(w, d, 3, '<Chk_ID>')}`，问题里写明是哪个术语。",
             "- 只允许读派发文档列出的文件，以及用 `" + f"{w} sections --dir={d} --show=<SID>" + "` 查看已登记的文档；"
             "不得读 TRIAGE.md、README、SPEC_QUESTIONS*、设计笔记、参考模型、RTL 判定逻辑或任何未登记文档。",
             "- 写完检查器文件后，**重新运行** "
             f"`{w} scaffold --dir={d}`（checkers.f 只列出运行 scaffold 时已经存在的文件），然后运行 "
             f"`{w} lint --dir={d} --stage=3`。"]
    rules = _writing_rules(w, d, 3, "`checkers` 的 Form/Artifact/Status") + [
        f"4. .sv 文件只写在 `{os.path.join(meta['env'], 'checkers', 'gen')}` 下；不要改 RTL 和环境里的其他文件。", ""]
    done = _lint_done(w, d, 3, "只处理与本任务有关的 ERROR；其他批次的行尚未生成造成的 ERROR 不是你的问题，"
                               "在报告中点名注明即可。")
    return rname, label, _render(d, label, SKILL[3], task_extra, inputs, fills, rules,
                                  _report_text(w, d, _report_path(d, rname)), done)


def _s3_batch(d, tool, w, b):
    meta = store.load_meta(d)
    bs = batches(d, 3)
    if not 1 <= b <= len(bs):
        raise StoreError(f"stage 3 has {len(bs)} batch(es); --batch={b} is out of range")
    rows = [r for r in store.read_table(d, "checkers") if r["Chk_ID"] in bs[b - 1]]
    return _s3_common(d, tool, w, meta, rows, [], f"stage 3 批次 {b}",
                       f"s3_b{b}_{_first(bs[b - 1], 'x')}", "")


def _s3_fix(d, tool, w, chk):
    meta = store.load_meta(d)
    row = _row(d, chk, {"fix_code"}, "stage-3 fix dispatch")
    v = _verdict(d, chk)
    ex = ["", "- 裁判的结论：", "", "```json",
          _json({k: v.get(k) for k in ("verdict", "fix_class", "reason", "evidence") if k in v}), "```"]
    win = os.path.join(_tdir(d, chk), "window.tsv")
    if os.path.isfile(win):
        ex += ["", f"- 失败附近的信号值窗口：`{win}`"]
    ex += ["", f"- 修复模式的要求见 `{_ref(tool, SKILL[3], 'fix-mode.md')}`。只允许改 {chk} 的 Artifact 文件；"
               "改动其他文件会被 lint 判为 `s3/out-of-scope-edit`。"]
    setst = f"{w} set checkers --dir={d} --as-stage=3 --key=Chk_ID={chk} --set=Status="
    pend = f"{w} pending --dir={d} --as-stage=3 --chk={chk} --ref='<Spec_Ref>' --question="
    fills = [f"裁判已判定 DUT 合规、{chk} 的检查器是错的。按 fix-mode.md 先用窗口复现失败、对照规则找出差异，然后二者选一：",
             f"- **实现修复**（复位、disable、建模 bug、对齐写错、连接写错）：只改 {chk} 的 Artifact 文件；改完用新代码把窗口"
             "再推一遍，确认失败消失正是因为这个实现错误；然后运行 "
             f"`{setst}generated`（Form、Artifact 不变）。",
             "- **不是实现修复**（要让检查通过只能改语义：放宽条件、加例外、改阈值、改 Switches 的读法、关掉检查；"
             "或者问题其实在映射）：不要猜着实现，也不要为了让检查通过而改代码。依次：",
             f"  1. 把 {chk} 的检查器代码删到只剩一行 `// TODO(pending:{chk}) <一句话原因>`"
             "（chk_uvm_pkg.sv 里只删它自己的 tracker 类和 chk_env 中属于它的行，在原处留这一行注释）；",
             f"  2. 对 {chk} `set Status=pending`：`{setst}pending`（Form、Artifact 不变）；",
             f"  3. 登记问题：语义问题运行 `{pend}'需要语义修改：<要改什么、为什么>'`，"
             f"映射问题运行 `{pend}'映射疑似错误：<哪个 Concept、窗口里哪一拍的哪个值说明它不对>'`。",
             "- 两种情况都在报告里写明归类和证据（拍号、Concept、取值）。",
             f"- 改完或删完后，**重新运行** `{w} scaffold --dir={d}`，然后运行 `{w} lint --dir={d} --stage=3`。"]
    return _s3_common(d, tool, w, meta, [row], ex, f"stage 3 修复 {chk}", f"s3_fix_{chk}",
                      f"本次只处理 {chk}（fix_class=code）：做实现修复，或者转 pending。", fills=fills)


# ---- stage 4 and review ---------------------------------------------------------

VERDICT_TEMPLATE = {
    "chk_id": "<Chk_ID>",
    "verdict": "DUT_VIOLATES | DUT_CONFORMS | RULE_MISREAD | ENV_VIOLATES_CONTRACT | UNDECIDABLE",
    "evidence": [{"time": 12345, "signal": "<package 里的 Concept 名>", "value": "<取值>", "note": "<这个值说明什么>"}],
    "reason": "<一段话，说明为什么是这个结论>",
    "override_checked": True,
    "fix_class": "mapping | code",
    "doc_quotes": ["<文档原文，逐字>"],
}


def _s4(d, tool, w, chk):
    _row(d, chk, {"failing"}, "stage-4 dispatch")
    pkg = os.path.join(_tdir(d, chk), "package.md")
    if not os.path.isfile(pkg):
        raise StoreError(f"{pkg} not found; run `{w} package --dir={d} --chk={chk}` first")
    out = os.path.join(_tdir(d, chk), "verdict.json")
    verd = _ref(tool, SKILL[4], "verdicts.md")
    rep = _report_path(d, f"s4_{chk}")
    inputs = [f"- 分诊包：`{pkg}`（这是你唯一的材料，先完整读一遍）",
              f"- 结论输出路径：`{out}`",
              f"- 判定标准：`{_ref(tool, SKILL[4], 'verdicts.md')}`",
              f"- 查文档（包里的 Searchable docs 一节列出了文档）：`{w} sections --dir={d} --show=<小节号>`"
              "（每个文档里的同号小节都会列出，各带 `=== <文档名> <小节号> <标题> ===`；只看一个文档写 "
              "`--show=<文档名>:<小节号>`）",
              f"- 提交结论：`{w} verdict --dir={d} --chk={chk} --file={out}`"
              "（分诊包写着“no window for this round”时加 `--no-wave`，此时只能给 UNDECIDABLE 或 ENV_VIOLATES_CONTRACT；"
              "包里有窗口时不能加 `--no-wave`）"]
    fills = ["读分诊包，判断这次失败是 DUT 的问题还是检查器的问题，写出结论 JSON 到上面的输出路径。结论取值只有五个：",
             "- `DUT_VIOLATES`：DUT 确实违反规则。必须 `override_checked: true`（已核对没有裁决或覆盖条款让这次行为合法）。",
             "- `DUT_CONFORMS`：DUT 合规，检查器写错了。必须 `fix_class`：`mapping`（信号映射错）或 `code`（检查器代码错）。",
             "- `RULE_MISREAD`：规则本身读错了规格。必须 `doc_quotes`，其中至少一段是规则所在小节之外、这一行 Spec_Quote 里还没有的修订或裁决原文"
             "（只漏了规则自己 Spec_Quote 里的条件时，改用 `omitted` 字段，见判定标准）。",
             "- `ENV_VIOLATES_CONTRACT`：环境违反了接口契约。必须 `doc_quotes`，其中至少一段来自分诊包里的环境契约小节。",
             "- `UNDECIDABLE`：材料不足以判断（写清缺什么）。",
             "", "JSON 格式（字段必须齐全；只保留你的结论需要的可选字段，其余删去）：", "", "```json",
             _json(VERDICT_TEMPLATE), "```", "",
             "- `evidence` 必须是非空列表；每项含整数 `time`、非空 `signal`、`value`、非空 `note`。有窗口时工具逐项核对："
             "`time` 必须是窗口某一行的 time_ps，`signal` 必须是窗口表头里的 Concept 名，`value` 必须等于那一格的值；"
             "`DUT_VIOLATES` 和 `fix_class=code` 至少要有一条 `time` 在失败时刻前两拍之内（含失败时刻）。",
             "- `reason` 为非空字符串。`doc_quotes` 的每一段必须逐字出现在已登记的文档里，否则会被拒收。",
             "- JSON 必须合法：不能有多余的逗号，不能有注释。"]
    rules = ["## 写入规则（必须遵守）", "",
             f"1. 你只写一个文件：`{out}`，以及报告。",
             f"2. 只能读三样东西：分诊包 `{pkg}`、判定标准 `{verd}`，以及运行 `{w} sections --dir={d} --show=<小节号>` 的输出"
             f"（不带 `--show` 的 `{w} sections --dir={d}` 只列出小节号和标题，可以用来决定还要读哪几节）。",
             "3. **禁止读取** `checkers.csv`、`signal_map.csv`、环境目录下 `checkers/` 里的任何文件、任何 RTL、"
             "仿真日志和波形；你要判断的是这个检查器本身，这些材料会让你偏向检查器。",
             f"4. 运行命令只限 `{w} verdict` 和 `{w} sections`。", ""]
    done = [f"运行 `{w} verdict --dir={d} --chk={chk} --file={out}`，退出码必须为 0。"
            "退出码为 2 时按它打印的原因修改结论 JSON 后重新运行；不要为了通过而编造证据或引文。"]
    return f"s4_{chk}", f"stage 4 分诊 {chk}", _render(
        d, f"stage 4 分诊 {chk}", SKILL[4], "", inputs, fills, rules,
        _report_text(w, d, rep, "报告只写结论、依据和仍有的疑问。", stats=False), done)


def _fsdb(d, meta, chk):
    from . import triage
    rel = None
    try:
        fl = triage._first_failure(d, meta, chk)
        rounds = meta.get("rounds") or []
        rel = (rounds[-1].get("dumps", {}).get(str(fl["first_seed"])) if rounds else None) \
            or f"build/chk_dump_s{fl['first_seed']}.fsdb"
    except StoreError:
        return "(本轮没有失败记录，找不到 fsdb；在报告中说明)"
    try:
        cfg = envcfg.load(d)
        base = envcfg.remote_dir(cfg, meta["env"])
        host = cfg.get("remote", {}).get("host", "")
        return f"`{os.path.join(base, rel)}`（host={host}；相对 remote.dir 的路径 `{rel}`）"
    except StoreError:
        return f"`{rel}`（相对 remote.dir）"


def _review(d, tool, w, chk):
    meta = store.load_meta(d)
    row = _row(d, chk, {"mapping_review"}, "review dispatch")
    v = _verdict(d, chk)
    keys = [k.strip() for k in row["Map_Keys"].split(";") if k.strip()]
    smap = {r["Concept"]: r for r in store.read_table(d, "signal_map")}
    srows = [smap[k] for k in keys if k in smap]
    out = os.path.join(_tdir(d, chk), "review.json")
    rep = _report_path(d, f"review_{chk}")
    ref = _ref(tool, SKILL[2], "review-mode.md")
    inputs = [f"- chk 目录：`{d}`", f"- RTL 目录：`{meta['rtl']}`", f"- 波形（fsdb）：{_fsdb(d, meta, chk)}",
              f"- 复核模式说明：`{ref}`",
              f"- 要复核的行 `{chk}`：", "", "```json", _json(row), "```", "",
              f"- 它的 Map_Keys 对应的完整 signal_map 行（{len(srows)} 行）：", "", "```json", _json(srows), "```", "",
              "- 裁判给出的证据（evidence）：", "", "```json", _json(v.get("evidence", [])), "```", "",
              f"- 结论输出路径：`{out}`",
              "- 需要的 skill：`fsdb-tool`（查波形）和 `debugging-with-waveforms`（读波形的方法）。"]
    fills = ["裁判认为 DUT 违反了规则。动手之前要确认：这次失败不是映射错误造成的。逐个核对 Map_Keys 里的每个 Concept：",
             "- 在 RTL 里找到驱动该 Signal 的语句，确认它确实是 Concept 描述的东西；",
             "- 在波形里核对上面 evidence 的时间点，看值是否与 RTL 的驱动一致。",
             "", "把结果写成 JSON 到上面的输出路径：", "", "```json",
             _json({"chk_id": chk, "result": "pass | fail",
                    "rows": [{"concept": "<Map_Keys 里的 Concept>", "ok": True, "driver": "<文件>:<行号>",
                              "note": "<核对了什么>"}]}), "```", "",
             "- `rows` 必须覆盖 Map_Keys 的每个 Concept；`ok=true` 的行 `driver` 必须是 `文件:行号`。",
             "- 每一行都 `ok=true` 时 `result` 才能是 `pass`（映射无误，DUT 确有 bug）；任何一行有问题就写 `fail`。"]
    rules = ["## 写入规则（必须遵守）", "",
             f"1. 你只写 `{out}` 和报告；不得修改任何 CSV、RTL 或环境文件。",
             f"2. 读取用 `{w} query <table> --dir={d} [--where=Col=Value] [--json]`。", ""]
    done = [f"运行 `{w} review --dir={d} --chk={chk} --file={out}`，退出码必须为 0。"
            "退出码为 2 时按它打印的原因修改 JSON 后重新运行；不要为了通过而编造 driver。"]
    return f"review_{chk}", f"复核 {chk}", _render(
        d, f"复核 {chk}", REVIEW_SKILL, "使用它的复核模式。", inputs, fills, rules,
        _report_text(w, d, rep, stats=False), done)


# ---- entry --------------------------------------------------------------------

def render(d, tool, stage=None, batch=None, fix=None, reextract=None, chk=None, review=False):
    """Write one dispatch document and return its path. Exactly one form must be selected."""
    d = os.path.abspath(d)
    tool = os.path.abspath(tool)
    w = f"python3 {tool}"
    store.load_meta(d)
    if review:
        if stage is not None or chk is None or batch is not None or fix or reextract:
            raise StoreError("--review takes only --chk=ID")
        name, _, text = _review(d, tool, w, chk)
        fname = f"dispatch_review_{chk}.md"
    else:
        if stage not in (1, 2, 3, 4):
            raise StoreError("dispatch needs --stage=1|2|3|4 or --review")
        forms = [x is not None for x in (batch, fix, reextract, chk)]
        if sum(forms) != 1:
            raise StoreError("choose exactly one of --batch, --fix, --reextract, --chk")
        if stage == 4:
            if chk is None:
                raise StoreError("--stage=4 needs --chk=ID")
            name, _, text = _s4(d, tool, w, chk)
            fname = f"dispatch_s4_{chk}.md"
        elif batch is not None:
            if batch < 1:
                raise StoreError("--batch must be 1 or more")
            if stage == 1:
                name, _, text = _s1_batch(d, tool, w, batch)
            elif stage == 2:
                name, _, text = _s2_batch(d, tool, w, batch)
            else:
                name, _, text = _s3_batch(d, tool, w, batch)
            fname = f"dispatch_s{stage}_b{batch}.md"
        elif reextract is not None and stage == 1:
            name, _, text = _s1_reextract(d, tool, w, reextract)
            fname = f"dispatch_s1_re_{reextract}.md"
        elif fix is not None and stage in (2, 3):
            fn = _s2_fix if stage == 2 else _s3_fix
            name, _, text = fn(d, tool, w, fix)
            fname = f"dispatch_s{stage}_fix_{fix}.md"
        else:
            raise StoreError(f"--stage={stage} does not take that form")
    os.makedirs(os.path.join(d, "reports"), exist_ok=True)
    out = os.path.join(d, fname)
    with open(out, "w", encoding="utf-8") as f:
        f.write(text)
    return out
