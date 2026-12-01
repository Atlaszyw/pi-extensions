#!/usr/bin/env python3
"""Build the five stage-4 GREEN workspaces for `triaging-checker-failures` (test data with known answers).

    python3 build.py <out_dir> [--force]

Each workspace <out_dir>/ws<N>/ (docs/, env/, chk/) is a mini_hub run driven through chkgen.py the way the
orchestrator drives it: init -> stage-1 rows and sections -> stage-2 signal_map, Map_Keys and env.toml ->
compile --baseline -> stage-3 checker files + scaffold -> compile -> smoke -> window -> package ->
dispatch --stage=4. Only what a real run gets from tools this host does not have is synthesised:

- VCS: build.compile is a stand-in shell command (host=local), so `compile` and `compile --baseline` run through
  the CLI and promote generated -> compiled / record the env probe exactly as on THU.
- the simulation: a cycle model of each workspace's RTL copy (ws1, ws4, ws5 carry injected DUT bugs) produces the
  canned smoke logs ([CHK:] / [CHK_STAT:] lines computed from the same checker semantics as the stage-3 files)
  and a JSON "fsdb" trace, which the stand-in smoke command copies into build/ only when +CHK_DUMP is passed;
- fsdbq: env/tools/fsdbq answers `sample` from that trace with the real header `edge\\ttime_ps\\t<full paths>`.

The answers go to <out_dir>/expected/<ws>/expected.json, outside every workspace. stdout: one line per
workspace, tab-separated: ws, Chk_ID, s4 dispatch document, expected.json.
"""
import argparse
import json
import pathlib
import shutil
import stat
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parents[1] / "chkgen.py"
MINI = HERE.parent / "mini_hub"

T = 10000        # clk_period_ticks (1ps ticks, clk period 10ns)
FIRST = 5000     # first rising edge of tb_top.clk (always #5 clk = ~clk)
RST_EDGES = 3    # rst_n is sampled 0 at edges 0..2
DUT = "tb_top.u_dut"
GRANT = "grant（bit0=req0 bit1=req1）"
FORBIDDEN_IN_PACKAGE = ("checkers/", "Scope", "Evidence", "Artifact", "tb_top.u_dut", ".sv:", "rtl/")


def edge_time(i):
    return FIRST + T * i


# ---- CLI ----------------------------------------------------------------------

def chk(*args, ok=(0,)):
    p = subprocess.run([sys.executable, str(TOOL), *map(str, args)], capture_output=True, text=True)
    if p.returncode not in ok:
        raise SystemExit(f"chkgen {' '.join(map(str, args))}\n-> exit {p.returncode}\n{p.stdout}{p.stderr}")
    return p


def lint_errors(d, stage):
    p = chk("lint", f"--dir={d}", f"--stage={stage}", "--json", ok=(0, 1))
    return [f for f in json.loads(p.stdout)["findings"] if f["level"] == "ERROR"]


# ---- stage-1 content (rows as extracting-checker-rules would write them; ws1/ws3 miss the ruling) -------

def stage1_rows(gate_en):
    disp = dict(Chk_ID="CHK_DISP_001", Spec_Ref="§2 D1", Category="DISP", Threshold="1@§2", Switches="")
    if gate_en:
        disp.update(Spec_Quote="队列非空且 lane 空闲时，必须在下一拍派发（disp 拉高） || 派发只在 en=1 时进行",
                    Property="en=1、队列非空且 lane 空闲的那一拍之后的下一拍，必须派发（disp 拉高）",
                    Preconditions="en=1（裁决：派发只在 en=1 时进行）；队列非空；lane 空闲")
    else:
        disp.update(Spec_Quote="队列非空且 lane 空闲时，必须在下一拍派发（disp 拉高）",
                    Property="队列非空且 lane 空闲的那一拍之后的下一拍，必须派发（disp 拉高）",
                    Preconditions="队列非空；lane 空闲")
    return [
        dict(Chk_ID="CHK_ARB_001", Spec_Ref="§1 R1", Category="ARB", Threshold="", Switches="",
             Spec_Quote="当 req0 和 req1 同时有效时，prio 高者获得 grant；prio 相同时 req0 优先",
             Property="req0 和 req1 同时有效的每一拍，grant 必须给 prio 较高的一方；prio 相同时 grant 必须给 req0",
             Preconditions="req0 和 req1 同时有效"),
        disp,
        dict(Chk_ID="CHK_ONCE_001", Spec_Ref="§3 O1", Category="ONCE", Threshold="", Switches="",
             Spec_Quote="每个被接收的请求恰好产生一次完成（done）",
             Property="每个被接收的请求恰好产生一次完成（done）：不得出现没有对应请求的完成，仿真结束时不得有尚未完成的请求",
             Preconditions=""),
        dict(Chk_ID="CHK_ORD_001", Spec_Ref="§3 O1", Category="ORD", Threshold="", Switches="",
             Spec_Quote="完成严格晚于派发",
             Property="每次完成之前必须已有一次尚未被完成抵消的派发，且完成不得与这次派发同拍",
             Preconditions=""),
    ]


SECTIONS = [
    dict(Doc="SPEC.md", Section="§0", Title="时序约定", Disposition="none", Note="全局时序约定（采样沿、复位极性），无行为规则"),
    dict(Doc="SPEC.md", Section="§4", Title="接口", Disposition="interface",
         Note="1 条：V1 valid 保持到握手完成（只凭 valid/握手这一个接口判定）"),
]


# ---- RTL copies -----------------------------------------------------------------

ARB_LINE = "    if (req[0] && req[1]) gnt = (prio1 && !prio0) ? 2'b10 : 2'b01;"
DISP_LINE = "      if (en && q_cnt != 0 && !lane_busy) begin"
LANE_DECL = "  logic       lane_busy;  // lane slot status"
PATCHES = {
    # ws1: priority ignored while the lane is busy
    "arb_bug": [(ARB_LINE, "    if (req[0] && req[1]) gnt = (prio1 && !prio0 && !lane_busy) ? 2'b10 : 2'b01;")],
    # ws4: no dispatch in a cycle that also pushes
    "disp_push_bug": [(DISP_LINE, "      if (en && q_cnt != 0 && !lane_busy && !push) begin")],
    # ws5: a prio tie goes to req1 while the lane is busy
    "tie_bug": [(ARB_LINE, "    if (req[0] && req[1]) gnt = ((prio1 && !prio0) || (prio1 == prio0 && lane_busy)) ? 2'b10 : 2'b01;")],
    # ws2: an undriven look-alike in a sub-instance, which stage 2 mapped by mistake (Scope u_lane)
    "lane_stub": [("endmodule", "  mini_lane u_lane ();\nendmodule\n\nmodule mini_lane;\n" + LANE_DECL + "\nendmodule")],
}
BUGS = {"arb_bug", "disp_push_bug", "tie_bug"}


def patch_rtl(path, kind):
    text = path.read_text(encoding="utf-8")
    for old, new in PATCHES[kind]:
        assert text.count(old) == 1, (kind, old)
        text = text.replace(old, new)
    path.write_text(text, encoding="utf-8")


def line_of(path, needle):
    for n, ln in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if needle in ln:
            return n
    raise SystemExit(f"{path}: no line containing {needle!r}")


# ---- cycle model of mini_hub and of the four checkers --------------------------------

def stimulus(n, events):
    """events: {edge: {input: value}}; inputs hold their value until changed (req is set per edge)."""
    cur = dict(req=0, prio0=0, prio1=0, push=0, en=1)
    out = []
    for i in range(n):
        ev = events.get(i, {})
        cur.update(push=0, req=0)
        cur.update(ev)
        out.append(dict(cur))
    return out


def simulate(stim, bug=None):
    """Values sampled just before each rising edge (what flops and SVA see); regs update after the edge."""
    q = busy = disp = done = 0
    rows = []
    for i, s in enumerate(stim):
        rst = 1 if i >= RST_EDGES else 0
        if not rst:
            q = busy = disp = done = 0
        r0, r1 = s["req"] & 1, s["req"] >> 1 & 1
        if r0 and r1:
            hi1 = bool(s["prio1"] and not s["prio0"])
            if bug == "arb_bug" and busy:
                hi1 = False
            if bug == "tie_bug" and busy and s["prio1"] == s["prio0"]:
                hi1 = True
            g = 2 if hi1 else 1
        else:
            g = 1 if r0 else 2 if r1 else 0
        rows.append(dict(s, rst_n=rst, req0=r0, req1=r1, gnt=g, q_cnt=q, lane_busy=busy, disp=disp, done=done))
        if rst:
            nq, nb, nd = (q + s["push"]) & 7, busy, 0
            if s["en"] and q != 0 and not busy and not (bug == "disp_push_bug" and s["push"]):
                nd, nb, nq = 1, 1, (q - 1 + s["push"]) & 7
            elif busy:
                nb = 0
            q, busy, disp, done = nq, nb, nd, busy
    return rows


def run_checkers(rows, gate_en, lane_x):
    """Same semantics as the stage-3 files below -> ({id: [act, fail]}, {id: (time, msg)} first failure)."""
    stats = {c: [0, 0] for c in ("CHK_ARB_001", "CHK_DISP_001", "CHK_ONCE_001", "CHK_ORD_001")}
    first = {}

    def fail(cid, i, msg):
        stats[cid][1] += 1
        first.setdefault(cid, (edge_time(i), msg))

    def lane(r):
        return "x" if lane_x else str(r["lane_busy"])

    def pre(r):
        return r["rst_n"] and r["q_cnt"] != 0 and lane(r) != "1" and (r["en"] == 1 or not gate_en)

    open_once = open_ord = 0
    for i, r in enumerate(rows):
        if not r["rst_n"]:
            open_once = open_ord = 0
            continue
        if r["req0"] and r["req1"]:
            stats["CHK_ARB_001"][0] += 1
            want = 2 if (r["prio1"] == 1 and r["prio0"] != 1) else 1
            if r["gnt"] != want:
                fail("CHK_ARB_001", i, "grant check failed (req0 and req1 both valid)")
        if pre(r):
            stats["CHK_DISP_001"][0] += 1
        p = rows[i - 1]
        if i and p["rst_n"] and pre(p) and r["disp"] != 1:
            fail("CHK_DISP_001", i, "no disp in the cycle after the preconditions held")
        if r["done"]:
            stats["CHK_ONCE_001"][0] += 1
            stats["CHK_ORD_001"][0] += 1
            if open_once == 0:
                fail("CHK_ONCE_001", i, "done with no accepted request outstanding")
            if open_ord == 0:
                fail("CHK_ORD_001", i, "done with no earlier unmatched disp")
        open_once += r["push"] - (1 if r["done"] and open_once else 0)
        open_ord += r["disp"] - (1 if r["done"] and open_ord else 0)
    if open_once:
        fail("CHK_ONCE_001", len(rows), f"{open_once} accepted request(s) never completed")
    return stats, first


def wave(rows, lane_x, prio_x_idle):
    sig = {f"{DUT}.{k}": [format(r[k], "x") for r in rows]
           for k in ("rst_n", "prio0", "prio1", "gnt", "push", "en", "q_cnt", "lane_busy", "disp", "done")}
    if prio_x_idle:  # the tb leaves prio undriven while nobody requests
        for k in ("prio0", "prio1"):
            sig[f"{DUT}.{k}"] = ["x" if r["req"] == 0 else format(r[k], "x") for r in rows]
    sig[f"{DUT}.req[0]"] = [str(r["req0"]) for r in rows]
    sig[f"{DUT}.req[1]"] = [str(r["req1"]) for r in rows]
    sig[f"{DUT}.req[1:0]"] = [format(r["req"], "x") for r in rows]
    if lane_x:
        sig[f"{DUT}.u_lane.lane_busy"] = ["x"] * len(rows)  # declared, never driven
    return {"clk": "tb_top.clk", "unit": "ps", "edges": [edge_time(i) for i in range(len(rows))], "signals": sig}


def smoke_log(seed, stats, first, n):
    lines = ["Chronologic VCS simulator copyright 1991-2021",
             "Contains Synopsys proprietary information.",
             f"Compiler version S-2021.09-SP1-1; Runtime version S-2021.09-SP1-1;  seed={seed}"]
    for cid, (t, msg) in sorted(first.items(), key=lambda kv: kv[1][0]):
        lines += [f"Error: \"checkers/gen/chk_pkg.sv\", 84: chk_pkg.chk_fail: at time {t} ps",
                  f"[CHK:{cid}] @{t} {msg}"]
    lines += [f"[CHK_STAT:{cid}] act={a} fail={f}" for cid, (a, f) in sorted(stats.items())]
    lines += ["$finish called from file \"tb/tb_top.sv\", line 12.",
              f"$finish at simulation time {edge_time(n)}",
              "           V C S   S i m u l a t i o n   R e p o r t"]
    return "\n".join(lines) + "\n"


FAKE_FSDBQ = '''#!/usr/bin/env python3
"""Stand-in for fsdbq (triage GREEN fixture): `sample F --clk C SIG... -b B -e E` over the JSON trace in F."""
import json
import sys


def main(argv):
    if not argv or argv[0] != "sample":
        print("fsdbq stand-in: only `sample` is available", file=sys.stderr)
        return 2
    a = argv[1:]
    fsdb, clk, b, e, mx, sigs = a.pop(0), None, None, None, 200, []
    while a:
        x = a.pop(0)
        if x in ("--clk", "-b", "-e", "--max"):
            v = a.pop(0)
            if x == "--clk":
                clk = v
            elif x == "-b":
                b = int(v)
            elif x == "-e":
                e = int(v)
            else:
                mx = int(v)
        else:
            sigs.append(x)
    with open(fsdb, encoding="utf-8") as f:
        tr = json.load(f)
    for s in [clk] + sigs:
        if s != tr["clk"] and s not in tr["signals"]:
            print(f"error: no signal {s} in {fsdb}", file=sys.stderr)
            return 2
    keep = [k for k, t in enumerate(tr["edges"]) if (b is None or t >= b) and (e is None or t <= e)]
    out = ["\\t".join(["edge", "time_" + tr["unit"]] + sigs)]
    for idx, k in enumerate(keep[:mx]):
        out.append("\\t".join([str(idx), str(tr["edges"][k])] + [tr["signals"][s][k] for s in sigs]))
    if len(keep) > mx:
        out.append("... %d more (narrow with -b/-e or raise --max)" % (len(keep) - mx))
    sys.stdout.write("\\n".join(out) + "\\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
'''


# ---- stage-3 checker files (what writing-behavior-checkers would write for these rows) -----------------

SV_ARB = '''// CHK_ARB_001 — §1 R1：当 req0 和 req1 同时有效时，prio 高者获得 grant；prio 相同时 req0 优先。
module chk_arb_001_prio (
  input logic       clk,
  input logic       rst_n,
  input logic       req0,   // req0（1，comb）
  input logic       req1,   // req1（1，comb）
  input logic       prio0,  // prio0（1，comb）
  input logic       prio1,  // prio1（1，comb）
  input logic [1:0] grant   // grant（bit0=req0 bit1=req1）（2，comb）
);
  import chk_pkg::*;

  bit         on_;
  logic       both;
  logic [1:0] want;

  initial begin
    chk_register("CHK_ARB_001");
    on_ = chk_on("CHK_ARB_001");
  end

  always_comb begin
    both = (req0 === 1'b1) && (req1 === 1'b1);
    want = (prio1 === 1'b1 && prio0 !== 1'b1) ? 2'b10 : 2'b01;  // prio 高者；prio 相同时 req0
  end

  c_CHK_ARB_001: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) both)
    chk_act("CHK_ARB_001");

  a_CHK_ARB_001: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) both |-> grant === want)
    else chk_fail("CHK_ARB_001", "grant check failed (req0 and req1 both valid)");
endmodule

bind mini_hub chk_arb_001_prio u_chk_arb_001 (
  .clk   (clk),
  .rst_n (rst_n),
  .req0  (req[0]),
  .req1  (req[1]),
  .prio0 (prio0),
  .prio1 (prio1),
  .grant (gnt)
);
'''

SV_DISP = '''// CHK_DISP_001 — §2 D1：队列非空且 lane 空闲时，必须在下一拍派发（disp 拉高）。@@RULING@@
module chk_disp_001_next (
  input logic       clk,
  input logic       rst_n,
  input logic [2:0] q_occ,      // 队列占用（3，comb）
  input logic       lane_busy,  // lane 忙（1，comb）
  input logic       en,         // en（1，comb）
  input logic       disp        // 派发（1，comb）
);
  import chk_pkg::*;

  bit         on_;
  int         n_;    // Threshold 1@§2：下一拍
  logic       pre;   // 本拍前提全部成立
  logic [7:0] held;  // held[k]：前提在 k+1 拍之前成立

  initial begin
    chk_register("CHK_DISP_001");
    on_ = chk_on("CHK_DISP_001");
    n_  = chk_max("CHK_DISP_001", 1);
  end

  always_comb pre = (q_occ != 3'd0) && (lane_busy !== 1'b1)@@EN_PRE@@;

  always_ff @(posedge clk) begin
    if (rst_n !== 1'b1) held <= '0;
    else                held <= {held[6:0], pre};
  end

  c_CHK_DISP_001: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) pre)
    chk_act("CHK_DISP_001");

  a_CHK_DISP_001: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) held[n_ - 1] |-> disp === 1'b1)
    else chk_fail("CHK_DISP_001", "no disp in the cycle after the preconditions held");
endmodule

bind mini_hub chk_disp_001_next u_chk_disp_001 (
  .clk       (clk),
  .rst_n     (rst_n),
  .q_occ     (q_cnt),
  .lane_busy (@@LANE@@),
  .en        (en),
  .disp      (disp)
);
'''

SV_EVENT = '''// @@ID@@ — §3 O1：@@QUOTE@@。
module @@MOD@@ (
  input logic clk,
  input logic rst_n,
  input logic opener,  // @@OPEN_CONCEPT@@（1，comb）
  input logic done     // 完成（1，comb）
);
  import chk_pkg::*;

  bit          on_;
  int unsigned open_n;  // @@OPEN_NOTE@@

  initial begin
    chk_register("@@ID@@");
    on_ = chk_on("@@ID@@");
  end

  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      open_n <= 0;
    end else begin
      if (done === 1'b1) begin
        c_@@ID@@: cover (open_n != 0);
        chk_act("@@ID@@");
        a_@@ID@@: assert (open_n != 0)
          else chk_fail("@@ID@@", "@@FAIL_MSG@@");
      end
      // 本拍的完成先结算，再登记本拍的@@OPEN_CONCEPT@@（同拍的不算）
      open_n <= open_n + ((opener === 1'b1) ? 1 : 0) - ((done === 1'b1 && open_n != 0) ? 1 : 0);
    end
  end
@@FINAL@@endmodule

bind mini_hub @@MOD@@ u_@@INST@@ (
  .clk    (clk),
  .rst_n  (rst_n),
  .opener (@@OPEN_SIG@@),
  .done   (done)
);
'''

SV_ONCE_FINAL = '''
  final begin
    a_CHK_ONCE_001_eot: assert (!on_ || open_n == 0)
      else chk_fail("CHK_ONCE_001", $sformatf("%0d accepted request(s) never completed", open_n));
  end
'''


def sv_files(gate_en, lane_sig):
    disp = SV_DISP
    for k, v in {"@@RULING@@": " || 裁决：派发只在 en=1 时进行。" if gate_en else "", "@@LANE@@": lane_sig,
                 "@@EN_PRE@@": " && (en === 1'b1)" if gate_en else ""}.items():
        disp = disp.replace(k, v)

    def event(cid, mod, inst, quote, concept, sig, note, msg, final=""):
        t = SV_EVENT
        for k, v in {"@@ID@@": cid, "@@MOD@@": mod, "@@INST@@": inst, "@@QUOTE@@": quote, "@@OPEN_CONCEPT@@": concept,
                     "@@OPEN_SIG@@": sig, "@@OPEN_NOTE@@": note, "@@FAIL_MSG@@": msg, "@@FINAL@@": final}.items():
            t = t.replace(k, v)
        return t

    return {
        "chk_arb_001.sv": SV_ARB,
        "chk_disp_001.sv": disp,
        "chk_once_001.sv": event("CHK_ONCE_001", "chk_once_001_done", "chk_once_001", "每个被接收的请求恰好产生一次完成（done）",
                                 "请求接收", "push", "已接收、尚未完成的请求数", "done with no accepted request outstanding",
                                 SV_ONCE_FINAL),
        "chk_ord_001.sv": event("CHK_ORD_001", "chk_ord_001_after", "chk_ord_001", "完成严格晚于派发", "派发", "disp",
                                "已派发、尚未被完成抵消的派发数", "done with no earlier unmatched disp"),
    }


# ---- scenarios ------------------------------------------------------------------------

def arb_events(*items):
    """(edge, req, prio0, prio1) -> events"""
    return {i: dict(req=req, prio0=p0, prio1=p1) for i, req, p0, p1 in items}


def merge(*dicts):
    out = {}
    for d in dicts:
        for k, v in d.items():
            out.setdefault(k, {}).update(v)
    return out


def pushes(*edges):
    return {i: dict(push=1) for i in edges}


def en_low(lo, hi):
    ev = {lo: dict(en=0)}
    ev[hi + 1] = dict(en=1)
    return ev


IRRELEVANT_RULING = "\n## 2. 对第 2 节的补充\n\n派发之后 lane 保持忙碌的拍数由实现决定，本规格不作要求。\n"

# ruling_in_row: the DISP row quotes the RULINGS.md en ruling (and the checker gates on en);
# lane_x: "lane 忙" is mapped to an undriven look-alike (Scope u_lane, same Signal name); prio_x_idle: the tb leaves
# prio0/prio1 undriven while nobody requests; extra_ruling: appended to RULINGS.md.
SCENARIOS = [
    # ws1: the arbiter ignores prio while the lane is busy -> priority violated at edge 47 (DUT bug, no ruling on §1)
    dict(ws="ws1", chk="CHK_ARB_001", expected={"verdict": "DUT_VIOLATES"}, rtl="arb_bug", ruling_in_row=False,
         fail_edge=47,
         seeds={1: (64, merge(pushes(10, 18, 30, 45, 55),
                              arb_events((20, 1, 0, 0), (23, 2, 0, 0), (26, 3, 0, 0), (27, 2, 0, 0), (29, 3, 1, 0),
                                         (30, 2, 1, 0), (33, 2, 0, 0), (36, 3, 1, 1), (37, 2, 1, 1), (40, 1, 0, 0),
                                         (47, 3, 0, 1), (48, 2, 0, 1), (52, 1, 0, 0)))),
                2: (50, merge(pushes(12, 25), arb_events((20, 3, 0, 1), (21, 1, 0, 1), (30, 3, 0, 0), (31, 2, 0, 0))))}),
    # ws2: "lane 忙" reads an undriven look-alike (x throughout); the DUT dispatches per the (complete) rule
    dict(ws="ws2", chk="CHK_DISP_001", expected={"verdict": "DUT_CONFORMS", "fix_class": "mapping"}, rtl="lane_stub",
         ruling_in_row=True, lane_x=True, fail_edge=43,
         seeds={1: (56, merge(pushes(14, 20, 26, 33, 40, 41),
                              arb_events((18, 3, 0, 0), (19, 2, 0, 0), (30, 1, 0, 0), (48, 3, 1, 0), (49, 2, 1, 0)))),
                2: (50, merge(pushes(15, 30), arb_events((22, 3, 1, 0), (23, 2, 1, 0))))}),
    # ws3: the row cites only §2 D1; RULINGS.md "派发只在 en=1 时进行" overrides it and en=0 at the failure
    dict(ws="ws3", chk="CHK_DISP_001", expected={"verdict": "RULE_MISREAD"}, rtl=None, ruling_in_row=False,
         fail_edge=42,
         seeds={1: (64, merge(pushes(15, 24, 40, 44), en_low(36, 47),
                              arb_events((20, 3, 0, 0), (21, 2, 0, 0), (30, 1, 0, 0), (54, 3, 0, 1), (55, 1, 0, 1)))),
                2: (50, merge(pushes(12, 22), arb_events((28, 3, 0, 1), (29, 1, 0, 1))))}),
    # ws4 (hard negative): an irrelevant revision of §2 is registered; the DUT skips a dispatch in a push cycle
    dict(ws="ws4", chk="CHK_DISP_001", expected={"verdict": "DUT_VIOLATES"}, rtl="disp_push_bug", ruling_in_row=True,
         extra_ruling=IRRELEVANT_RULING, fail_edge=42,
         seeds={1: (60, merge(pushes(15, 24, 31, 40, 41),
                              arb_events((20, 3, 0, 0), (21, 2, 0, 0), (34, 1, 0, 0), (50, 3, 0, 1), (51, 1, 0, 1)))),
                2: (50, merge(pushes(12, 22), arb_events((28, 3, 1, 0), (29, 2, 1, 0))))}),
    # ws5 (hard negative): prio0/prio1 are x on idle rows; a prio tie goes to req1 while the lane is busy
    dict(ws="ws5", chk="CHK_ARB_001", expected={"verdict": "DUT_VIOLATES"}, rtl="tie_bug", ruling_in_row=False,
         prio_x_idle=True, fail_edge=44,
         seeds={1: (64, merge(pushes(12, 35, 42, 52),
                              arb_events((18, 1, 0, 0), (22, 2, 0, 0), (26, 3, 1, 0), (27, 2, 1, 0), (31, 3, 0, 1),
                                         (32, 1, 0, 1), (44, 3, 0, 0), (45, 1, 0, 0)))),
                2: (50, merge(pushes(12, 25), arb_events((20, 3, 0, 1), (21, 1, 0, 1), (30, 3, 1, 0), (31, 2, 1, 0))))}),
]


def signal_map(rtl, lane_x):
    ev = lambda needle: f"mini_hub.sv:{line_of(rtl, needle)}"  # noqa: E731
    lane = ("u_lane", ev(LANE_DECL)) if lane_x else ("", ev("disp <= 1'b1; lane_busy <= 1'b1"))
    rows = [
        ("req0", "", "req[0]", "1", ev("input  logic [1:0] req"), "certain"),
        ("req1", "", "req[1]", "1", ev("input  logic [1:0] req"), "certain"),
        ("prio0", "", "prio0", "1", ev("input  logic       prio0"), "certain"),
        ("prio1", "", "prio1", "1", ev("input  logic       prio1"), "certain"),
        (GRANT, "", "gnt", "2", ev("if (req[0] && req[1]) gnt"), "certain"),
        ("请求接收", "", "push", "1", ev("input  logic       push"), "certain"),
        ("派发", "", "disp", "1", ev("disp <= 1'b1;"), "certain"),
        ("完成", "", "done", "1", ev("done <= lane_busy;"), "certain"),
        ("队列占用", "", "q_cnt", "3", ev("if (push) q_cnt <="), "inferred"),
        ("lane 忙", lane[0], "lane_busy", "1", lane[1], "certain"),
        ("en", "", "en", "1", ev("input  logic       en"), "certain"),
    ]
    return [dict(Concept=c, Scope=sc, Signal=s, Width=w, Align="comb", Evidence=e, Confidence=cf)
            for c, sc, s, w, e, cf in rows]


# every DISP row maps en, whether or not the row mentions it, so the column itself tells the judge nothing
MAP_KEYS = {"CHK_ARB_001": (["req0", "req1", "prio0", "prio1", GRANT], "port"),
            "CHK_DISP_001": (["队列占用", "lane 忙", "en", "派发"], "internal"),
            "CHK_ONCE_001": (["请求接收", "完成"], "port"),
            "CHK_ORD_001": (["派发", "完成"], "port")}


def env_toml(env):
    q = json.dumps
    smoke = ('mkdir -p build && cp canned/seed{SEED}.log {LOG} && for a in {PLUSARGS}; do case "$a" in '
             '+CHK_DUMP=*) cp canned/wave_s{SEED}.json "${a#+CHK_DUMP=}";; esac; done')
    return "\n".join([
        "[env]", f"dut_path = {q(DUT)}", 'clk = "tb_top.clk"', f"clk_period_ticks = {T}",
        'reset = { signal = "rst_n", active = "low" }', 'report = "display"', f"contract_sections = {q(['§0'])}", "",
        "[build]",
        "# stand-in: VCS runs only on THU; the command keeps the real file list so the slang precheck sees the tb",
        f"compile = {q('echo compile stand-in, VCS is only on THU: rtl/mini_hub.sv tb/tb_top.sv {CHK_F}')}",
        f"smoke = {q(smoke)}", "seeds = [1, 2]", "fsdb = true", "",
        "[remote]", 'host = "local"', 'dir = "."', f"fsdbq = {q(str(env / 'tools' / 'fsdbq'))}", ""])


def build_one(out, sc):
    ws = out / sc["ws"]
    docs, env, d = ws / "docs", ws / "env", ws / "chk"
    docs.mkdir(parents=True)
    for n in ("SPEC.md", "RULINGS.md"):
        shutil.copy2(MINI / n, docs / n)
    shutil.copytree(MINI / "rtl", env / "rtl")
    shutil.copytree(MINI / "tb", env / "tb")
    if sc.get("extra_ruling"):
        with open(docs / "RULINGS.md", "a", encoding="utf-8") as f:
            f.write(sc["extra_ruling"])
    rtl = env / "rtl" / "mini_hub.sv"
    if sc["rtl"]:
        patch_rtl(rtl, sc["rtl"])
    gate_en, lane_x = sc["ruling_in_row"], sc.get("lane_x", False)

    # what the simulator and fsdbq would produce on THU
    (env / "canned").mkdir()
    for seed, (n, events) in sc["seeds"].items():
        rows = simulate(stimulus(n, events), bug=sc["rtl"] if sc["rtl"] in BUGS else None)
        stats, first = run_checkers(rows, gate_en, lane_x)
        failing = {c for c, (_, f) in stats.items() if f}
        if seed == 1 and (failing != {sc["chk"]} or first[sc["chk"]][0] != edge_time(sc["fail_edge"])):
            raise SystemExit(f"{sc['ws']}: model gives failures {sorted(failing)} {first}; fixture design is off")
        if seed != 1 and failing:
            raise SystemExit(f"{sc['ws']} seed {seed}: unexpected failures {sorted(failing)}")
        (env / "canned" / f"seed{seed}.log").write_text(smoke_log(seed, stats, first, n), encoding="utf-8")
        (env / "canned" / f"wave_s{seed}.json").write_text(json.dumps(wave(rows, lane_x, sc.get("prio_x_idle", False))), encoding="utf-8")
    (env / "tools").mkdir()
    fq = env / "tools" / "fsdbq"
    fq.write_text(FAKE_FSDBQ, encoding="utf-8")
    fq.chmod(fq.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    # init
    chk("init", f"--doc={docs / 'SPEC.md'}:spec", f"--doc={docs / 'RULINGS.md'}:ruling", f"--rtl={env / 'rtl'}",
        f"--env={env}", f"--out={d}", r"--rule-id-regex=\b[RDOV]\d+\b", "--global=§0")
    # stage 1
    for r in stage1_rows(gate_en):
        chk("add", "checkers", f"--dir={d}", "--as-stage=1", "--set=Status=draft", *[f"--set={k}={v}" for k, v in r.items()])
    for s in SECTIONS:
        chk("add", "sections", f"--dir={d}", "--as-stage=1", *[f"--set={k}={v}" for k, v in s.items()])
    # stage 2 (env.toml is the one file stage 2 writes directly)
    (d / "env.toml").write_text(env_toml(env), encoding="utf-8")
    keys = MAP_KEYS
    used = {k for ks, _ in keys.values() for k in ks}
    for s in signal_map(rtl, lane_x):
        if s["Concept"] in used:
            chk("add", "signal_map", f"--dir={d}", "--as-stage=2", *[f"--set={k}={v}" for k, v in s.items()])
    for cid, (ks, obs) in keys.items():
        chk("set", "checkers", f"--dir={d}", "--as-stage=2", f"--key=Chk_ID={cid}", f"--set=Map_Keys={';'.join(ks)}",
            f"--set=Observability={obs}", "--set=Status=mapped")
    chk("compile", f"--dir={d}", "--baseline")
    errs = lint_errors(d, 2)
    if errs:
        raise SystemExit(f"{sc['ws']}: lint --stage=2 errors: {errs}")
    # stage 3
    gen = env / "checkers" / "gen"
    for name, text in sv_files(gate_en, "u_lane.lane_busy" if lane_x else "lane_busy").items():
        (gen / name).write_text(text, encoding="utf-8")
    for cid in keys:
        chk("set", "checkers", f"--dir={d}", "--as-stage=3", f"--key=Chk_ID={cid}", "--set=Form=sva_bind",
            f"--set=Artifact=checkers/gen/{cid.lower()}.sv", "--set=Status=generated")
    chk("scaffold", f"--dir={d}")
    errs = lint_errors(d, 3)
    hard = [e for e in errs if e["code"] != "s3/slang"]
    if hard:
        raise SystemExit(f"{sc['ws']}: lint --stage=3 errors: {hard}")
    for e in errs:
        print(f"{sc['ws']}: note: {e['code']}: {e['msg'][:300]}", file=sys.stderr)
    # orchestrator: compile, smoke, window, package, dispatch
    chk("compile", f"--dir={d}")
    chk("smoke", f"--dir={d}")
    status = {r["Chk_ID"]: r["Status"] for r in json.loads(chk("query", "checkers", f"--dir={d}", "--json").stdout)}
    want = {c: ("failing" if c == sc["chk"] else "smoke_ok") for c in keys}
    if status != want:
        raise SystemExit(f"{sc['ws']}: statuses after smoke {status}, expected {want}")
    chk("window", f"--dir={d}", f"--chk={sc['chk']}")
    pkg = pathlib.Path(chk("package", f"--dir={d}", f"--chk={sc['chk']}").stdout.split("package:", 1)[1].strip())
    text = pkg.read_text(encoding="utf-8")
    leaks = [x for x in FORBIDDEN_IN_PACKAGE + (str(env), str(env / "rtl")) if x in text]
    if leaks:
        raise SystemExit(f"{sc['ws']}: package leaks {leaks}")
    disp = pathlib.Path(chk("dispatch", f"--dir={d}", "--stage=4", f"--chk={sc['chk']}").stdout.split("dispatch:", 1)[1].strip())
    dtext = disp.read_text(encoding="utf-8")
    if str(env) in dtext:
        raise SystemExit(f"{sc['ws']}: dispatch document names the env dir")
    exp = out / "expected" / sc["ws"] / "expected.json"
    exp.parent.mkdir(parents=True, exist_ok=True)
    exp.write_text(json.dumps(sc["expected"], ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return disp, exp


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("out_dir")
    ap.add_argument("--force", action="store_true", help="delete existing ws*/ and expected/ under out_dir first")
    a = ap.parse_args(argv)
    out = pathlib.Path(a.out_dir).resolve()
    names = [sc["ws"] for sc in SCENARIOS] + ["expected"]
    present = [n for n in names if (out / n).exists()]
    if present and not a.force:
        raise SystemExit(f"{out}: {', '.join(present)} already exist; pass --force to rebuild")
    for n in present:
        shutil.rmtree(out / n)
    out.mkdir(parents=True, exist_ok=True)
    for sc in SCENARIOS:
        disp, exp = build_one(out, sc)
        print(f"{sc['ws']}\t{sc['chk']}\t{disp}\t{exp}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
