"""Write the runtime infrastructure under <env>/checkers/gen/: chk_pkg.sv, chk_report.sv, chk_dump.sv, checkers.f.

Every checkers.f line is either `+define+CHK_FSDB` (first, unless [build] fsdb=false) or a path relative to the env root (the compile cwd)."""
import os

from . import envcfg, store

TEMPLATES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "templates")
INFRA = ("chk_pkg.sv", "chk_report.sv", "chk_dump.sv")
GEN_REL = "checkers/gen"


def gen_dir(env_dir):
    return os.path.join(env_dir, *GEN_REL.split("/"))


def _tpl(name):
    with open(os.path.join(TEMPLATES, name), encoding="utf-8") as f:
        return f.read()


def filelist(gen):
    """Ordered checkers.f entries (relative to the env root) for the files now in gen."""
    have = sorted(n for n in os.listdir(gen) if n.startswith("chk_") and n.endswith(".sv"))
    fixed = set(INFRA) | {"chk_uvm_pkg.sv"}
    names = ["chk_pkg.sv"] + (["chk_uvm_pkg.sv"] if "chk_uvm_pkg.sv" in have else []) \
        + [n for n in have if n not in fixed] + ["chk_report.sv", "chk_dump.sv"]
    return [f"{GEN_REL}/{n}" for n in names]


def fsdb_enabled(cfg):
    return cfg.get("build", {}).get("fsdb", True)


def scaffold(chk_dir):
    meta = store.load_meta(chk_dir)
    cfg = envcfg.load(chk_dir)
    env = cfg.get("env", {})
    dut, report = env.get("dut_path"), env.get("report")
    if not (isinstance(dut, str) and dut) or report not in ("uvm", "display"):
        raise store.StoreError("env.toml needs env.dut_path and env.report ('uvm' or 'display')")
    env_dir = meta["env"]
    gen = gen_dir(env_dir)
    os.makedirs(gen, exist_ok=True)
    os.makedirs(os.path.join(env_dir, "checkers", "user"), exist_ok=True)
    has_uvm_pkg = os.path.exists(os.path.join(gen, "chk_uvm_pkg.sv"))
    out = {
        "chk_pkg.sv": _tpl("chk_pkg.sv").replace("@@UVM_DEFINE@@", "`define CHK_UVM" if report == "uvm" else ""),
        "chk_report.sv": _tpl("chk_report.sv").replace("@@UVM_PKG_IMPORT@@",
                                                        "  import chk_uvm_pkg::*;" if has_uvm_pkg else ""),
        "chk_dump.sv": _tpl("chk_dump.sv").replace("@@DUT_TOP@@", dut.split(".")[0]),
    }
    for n, text in out.items():
        with open(os.path.join(gen, n), "w", encoding="utf-8") as f:
            f.write(text)
    with open(os.path.join(gen, "checkers.f"), "w", encoding="utf-8") as f:
        f.write("\n".join((["+define+CHK_FSDB"] if fsdb_enabled(cfg) else []) + filelist(gen)) + "\n")
    return gen
