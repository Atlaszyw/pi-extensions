# env.toml

`<chk>/env.toml` 告诉工具：DUT 在 tb 里的位置、时钟和复位、报错方式、怎样编译和运行这个环境、在哪台机器上跑、doc 的环境契约在哪几节。阶段 2 写它，它是阶段 2 **唯一可以直接写的文件**。之后编排器运行 `compile --baseline`：不带 checker 编译一次环境，验证编译命令能用；你不运行它。

每个值都要从环境里读出来，不要猜。报告的"env.toml 来源"一节写出每个字段取自哪个文件的哪一行。

---

## 1. 先读哪些文件

1. **DUT 顶层模块名**：RTL 目录里没有被别的模块实例化的那个 `module`（`grep -rn "^\s*module" <rtl>`）。
2. **tb 顶层**：环境里实例化了 DUT 顶层模块的文件（`grep -rn "<DUT 模块名>" <env> --include=*.sv`），通常还有时钟发生器、`run_test(...)`。
3. **编译和运行方式**：环境目录里的运行脚本、Makefile、filelist（`ls <env>`、`ls <env>/run <env>/sim`，找 `*.sh`、`Makefile`、`*.f`）。脚本常常一次做"编译 + 跑多个 seed"，不能整个拿来用：从里面拆出**一次编译命令**和**一次运行命令**。
4. **UVM 环境**：定义 `extends uvm_env` 的类和它所在的 package，以及 test 里创建它的那一行。
5. **doc 的小节列表**：`python3 <chkgen> sections --dir=<chk>`。

## 2. 字段表

`[env]`

| 字段 | 必填 | 从哪里读、怎么写 |
|---|---|---|
| `dut_path` | 是 | `<tb 顶层模块名>.<DUT 实例名>`，取自 tb 顶层里实例化 DUT 的那一行。第一段必须是 tb 顶层模块名（工具从这里开始 dump 波形） |
| `clk` | 是 | tb 顶层里**接到 DUT 时钟端口的那个信号**的全路径：`<tb 顶层模块名>.<信号名>`。例如 `.aclk (sys_clk)` 写 `top_tb.sys_clk`。接的是 interface 成员（`.clk (vif.clk)`）就写 `top_tb.vif.clk` |
| `clk_period_ticks` | 是 | 一个时钟周期是多少个仿真 tick（正整数），算法见第 3 节 |
| `reset` | 是 | `{ signal = "<DUT 顶层模块的复位端口名>", active = "low" }` 或 `"high"`。端口名取自 RTL 的端口声明（不是 tb 里那根线的名字）；极性取自 doc 的时序约定，并用 RTL 核对（`negedge rst_n`、`if (!rst_n)` 为 low） |
| `report` | 是 | 环境用 UVM（tb 顶层 `import uvm_pkg::*`、调用 `run_test`）写 `"uvm"`，否则写 `"display"` |
| `env_class` | UVM 时写 | test 的 `build_phase` 里 `<类名>::type_id::create("<实例名>", this)` 创建的、`extends uvm_env` 的那个类名 |
| `env_pkg` | UVM 时写 | 定义 `env_class` 的 `package` 名 |
| `monitors` | UVM 时写 | monitor 的 analysis port 列表，每项是从 test 往下的组件路径：`<env 实例名>.<monitor 实例名>[.<子组件>…].<端口成员名>`。实例名取自各层 `create("<名字>", this)` 的第一个参数，端口成员名取自 monitor 类里 `uvm_analysis_port #(...) <名字>;`。只列直接采样 DUT 接口、把观察到的事务写出去的 monitor 的端口；scoreboard、参考模型、对齐器转发出的端口不列 |
| `contract_sections` | 是 | doc 中规定**环境对 DUT 的义务**的小节号列表（标题含"环境契约""环境约定"，以及它们的"补充"小节），照 `sections --dir=<chk>` 第二列原样写，例如 `["§14", "§22"]`。拿不准时 `--show` 读一下内容。doc 没有这样的小节写 `[]`（字段本身必须有） |

`[build]`

| 字段 | 必填 | 从哪里读、怎么写 |
|---|---|---|
| `compile` | 是 | 一条编译命令，必须含 `{CHK_F}`。拼法见第 4 节 |
| `smoke` | 是 | 一次运行一个 seed 的命令，必须含 `{SEED}`、`{PLUSARGS}`、`{LOG}`。拼法见第 5 节 |
| `seeds` | 是 | 整数列表，例如 `[1, 2, 3, 4]`。默认取环境运行脚本默认跑的 seed；**建议**不超过 4 个（THU 没有调度器、多人共享，工具每轮 smoke 逐个 seed 串行跑），环境默认更多时可以只取前 4 个，并在报告中写明。脚本没有默认值写 `[1, 2, 3, 4]`。派发文档另有规定时照它 |
| `fsdb` | 否 | 不写（默认 true：工具把 `+define+CHK_FSDB` 写进 checkers.f，打开 FSDB dump）。只有编译器不是 VCS（没有 `$fsdbDumpfile`）时写 `fsdb = false` |
| `precheck` | 否 | 字符串列表，相对环境目录的文件路径：本地 slang 预检额外带上的文件（例如 RTL 目录之外的 package）。不写时默认取 `compile` 里 `{CHK_F}` 之前的 `.sv/.svh/.v` 参数 |
| `compile_timeout`、`smoke_timeout` | 否 | 秒数，默认 3600。一般不写 |

`[remote]`

| 字段 | 必填 | 从哪里读、怎么写 |
|---|---|---|
| `host` | 是 | VCS 和 UVM 只在 THU 服务器上（见 thu-remote-eda skill），写 `"THU"`。只有派发文档说仿真器在本机时才写 `"local"` |
| `dir` | 是 | 工具把环境目录 rsync 到这里，并在这里编译、运行。THU 上写一个本流程专用的目录 `"~/Projects/chkgen_<DUT 模块名>"`，不要指向别人的工作目录或环境在 THU 上已有的检出。`host = "local"` 时可以写相对路径，它相对环境目录解析，`"."` 就是环境目录本身 |
| `fsdbq` | 否 | THU 上 fsdbq 的路径，默认 `~/Tools/fsdb_tool/fsdbq`。一般不写 |

## 3. clk_period_ticks

工具用它把日志里的时间（`%0t`）和 FSDB 时间换算成拍数。tick 是**整个仿真的时间精度**。

1. 找时钟发生器：tb 顶层里驱动 `clk` 那根线的语句，例如 `always #5 clk = ~clk;`、`forever #(HALF) sys_clk = ~sys_clk;`（`HALF` 去读它的 `localparam`）。周期 = 2 × 半周期，单位是该文件的时间单位。
2. 该文件的时间单位：文件里（或编译顺序上它前面的文件里）有 `` `timescale <单位>/<精度> `` 时用它，否则用编译命令的 `-timescale=<单位>/<精度>`。
3. 仿真精度：`grep -rn "timescale" <env> <rtl>` 列出的全部 `` `timescale `` 和编译命令的 `-timescale` 中，**最小的那个精度**。
4. `clk_period_ticks = 周期 × 单位 ÷ 精度`。

例：`always #5 clk = ~clk;`，源文件里没有 `` `timescale ``，编译命令带 `-timescale=1ns/1ps` → 周期 10 ns，精度 1 ps → `10000`。
例：`forever #2 sys_clk = ~sys_clk;`，tb 文件 `` `timescale 1ns/100ps ``，其他文件都没有更细的精度 → 周期 4 ns，精度 100 ps → `40`。

## 4. 编译命令

工具在 `remote.dir`（环境目录的副本）里执行它，所以路径都相对环境目录。正式编译时 `{CHK_F}` 被换成 `-f checkers/gen/checkers.f`（checker 模块、bind 语句和工具自己的 chk_pkg、chk_report、chk_dump），`compile --baseline` 时换成空串。

1. 从环境的编译脚本里拿出那条编译命令，把变量展开成真实内容（`$FILES` 换成文件列表，Makefile 变量换成值），文件顺序不变。环境用 filelist（`-f sim/files.f`）的就保留 `-f`。逐个确认命令里的源文件和 filelist 在环境目录下真实存在。
2. **保留**：`-full64 -sverilog`、UVM 选项（`-ntb_opts uvm-1.2`）、`-timescale=...`、`+define+...`、`+incdir+...`。环境靠源文件里的 `` `timescale `` 而命令里没有 `-timescale` 时，加上与源文件相同的 `-timescale=<单位>/<精度>`：checker 文件不带 `` `timescale ``，没有默认值就得不到时间单位。
3. **加上**（没有时）：`-debug_access+all`。FSDB dump 需要它。复核模式用 fsdbq 的 `drivers` 追溯驱动语句，读的是 VCS 写出的 `<simv>.daidir/vcs_rebuild`（再用 slang 展开设计），不需要 `-kdb`。
4. **放 `{CHK_F}`**：放在环境全部源文件之后（checker 的 package 要 import 环境的 package，bind 要在 DUT 之后）。
5. **去掉 `-top <模块>`**。工具的 `chk_report`、`chk_dump` 是独立的顶层模块；带 `-top` 时 VCS 只展开指定的顶层，它们会被丢掉，smoke 日志里就没有统计行。不带 `-top` 时 VCS 把所有没被实例化的模块都当顶层，tb 顶层也在其中。
6. **不要加** `+define+CHK_FSDB`（工具写在 checkers.f 第一行），也不要自己写 `-f checkers/gen/checkers.f`（那是 `{CHK_F}` 的事）。
7. **输出位置**：`-Mdir=build/chk.csrc -o build/chk.simv -l build/chk.comp.log`，与环境自己的编译产物分开，免得互相覆盖。simv 放在 `build/` 下，波形也 dump 在 `build/` 下，复核时 KDB 就在 `build/chk.simv.daidir`。命令开头加 `mkdir -p build && `（工具同步时不带 `build/` 目录）。

## 5. smoke 命令

一次只跑一个 seed。工具把 `{SEED}` 换成 seed，`{PLUSARGS}` 换成它要加的 plusarg（关某个 checker、uvm 类型替换、dump 波形），`{LOG}` 换成它要读的日志文件名。

```
timeout <秒> build/chk.simv <seed plusarg>={SEED} +UVM_TESTNAME=<test> +UVM_NO_RELNOTES +UVM_MAX_QUIT_COUNT=0,NO <环境其他运行 plusarg> {PLUSARGS} -l {LOG}
```

- simv 路径与编译命令的 `-o` 一致。
- seed plusarg 照环境脚本的写法（VCS 是 `+ntb_random_seed=`）。
- test 名：环境默认 smoke 用的 test（脚本里的 `+UVM_TESTNAME=`；没有时取 tb 顶层 `run_test("<名字>")` 的参数）。
- `+UVM_MAX_QUIT_COUNT=0,NO`：0 表示不因错误数量提前结束，`NO` 表示 test 代码不能再改小它。环境脚本里的 `+UVM_MAX_QUIT_COUNT=1,NO` 之类的值要替换掉，否则第一个错误就结束仿真，后面的 checker 既不报错也不统计激活。非 UVM 环境没有这一项。
- `-l {LOG}`：日志必须写到 `{LOG}` 本身，不加目录前缀，不另外重定向；工具到 `remote.dir/{LOG}` 取日志。
- `timeout`：沿用环境脚本里的秒数并放大一倍；脚本里没有就写 `600`。

## 6. 完整例子（假设的环境）

假设环境目录是这样的（不是 ctxsw_hub，只用来说明每个值怎么读）：

- `rtl/ring_dma.sv`：`module ring_dma`，端口 `input logic aclk, input logic aresetn, ...`，`always_ff @(posedge aclk or negedge aresetn)`。
- `tb/top_tb.sv`：`` `timescale 1ns/100ps ``，`module top_tb;`，`logic sys_clk; initial begin sys_clk = 0; forever #2 sys_clk = ~sys_clk; end`，`ring_dma i_ring (.aclk(sys_clk), .aresetn(rst_n_w), ...);`，`run_test("ring_smoke_test");`。
- `tb/ring_env_pkg.sv`：`package ring_env_pkg;`，`class ring_env extends uvm_env;` 中 `rd_mon = ring_rd_monitor::type_id::create("rd_mon", this);`、`wr_mon = ring_wr_monitor::type_id::create("wr_mon", this);`，两个 monitor 类里都有 `uvm_analysis_port #(ring_item) item_ap;`；test 里 `env = ring_env::type_id::create("env", this);`。
- `sim/Makefile`：`vcs -full64 -sverilog -ntb_opts uvm-1.2 +incdir+tb -f sim/files.f -top top_tb -o simv -l comp.log`；运行 `timeout 300 ./simv +ntb_random_seed=$(SEED) +UVM_TESTNAME=ring_smoke_test +UVM_MAX_QUIT_COUNT=5,NO -l run_$(SEED).log`，默认 `SEEDS = 1 2 3 4 5 6`。
- doc 的小节列表里有 `§9 环境约定`。

```toml
[env]
dut_path = "top_tb.i_ring"
clk = "top_tb.sys_clk"
clk_period_ticks = 40
reset = { signal = "aresetn", active = "low" }
report = "uvm"
env_class = "ring_env"
env_pkg = "ring_env_pkg"
monitors = ["env.rd_mon.item_ap", "env.wr_mon.item_ap"]
contract_sections = ["§9"]

[build]
compile = "mkdir -p build && vcs -full64 -sverilog -ntb_opts uvm-1.2 -timescale=1ns/100ps -debug_access+all +incdir+tb -f sim/files.f {CHK_F} -Mdir=build/chk.csrc -o build/chk.simv -l build/chk.comp.log"
smoke = "timeout 600 build/chk.simv +ntb_random_seed={SEED} +UVM_TESTNAME=ring_smoke_test +UVM_NO_RELNOTES +UVM_MAX_QUIT_COUNT=0,NO {PLUSARGS} -l {LOG}"
seeds = [1, 2, 3, 4]

[remote]
host = "THU"
dir = "~/Projects/chkgen_ring_dma"
```

每个值的来源：`dut_path` 来自 `ring_dma i_ring (...)`；`clk` 是接到 `.aclk` 的 tb 信号 `sys_clk`；周期 2×2 ns = 4 ns，精度 100 ps → 40；`reset.signal` 是 DUT 的端口名 `aresetn`（不是 tb 里的 `rst_n_w`），`negedge aresetn` → low；编译命令去掉了 `-top top_tb`，加了 `-timescale=1ns/100ps`（源文件靠 `` `timescale ``）和 `-debug_access+all`，`{CHK_F}` 放在 filelist 之后；smoke 的 `UVM_MAX_QUIT_COUNT` 由 `5,NO` 换成 `0,NO`，timeout 300 放大到 600；Makefile 默认 6 个 seed，按建议取前 4 个（报告中写明）。

## 7. 写完后自查

```bash
python3 -c "import tomllib,sys; tomllib.load(open(sys.argv[1],'rb')); print('toml ok')" <chk>/env.toml
python3 <chkgen> lint --dir=<chk> --stage=2 | grep "env.toml"
```

只应剩下 `s2/env-unprobed`。`s2/env-invalid` 的每条消息都指出缺了或写错了哪个字段：

| 消息 | 原因 |
|---|---|
| `[env] section missing` 等 | 三段 `[env]`、`[build]`、`[remote]` 都要有 |
| `env.<字段> missing` | 必填字段没写；`contract_sections` 没有就写 `[]` |
| `env.reset must be {signal=<name>, active="low"\|"high"}` | 写成了字符串，或 active 不是 `low`/`high` |
| `env.clk_period_ticks must be a positive integer` | 写成了字符串、小数或带单位 |
| `build.compile must be a string containing {CHK_F}` | 漏了 `{CHK_F}` |
| `build.smoke must contain {SEED}` 等 | 三个占位符都要有，花括号原样保留 |
| `build.seeds must be a non-empty list of integers` | 写成了字符串或空列表 |
| `env.env_class required because a checker has Form=uvm_comp` | UVM 环境要写 `env_class` 和 `env_pkg` |
