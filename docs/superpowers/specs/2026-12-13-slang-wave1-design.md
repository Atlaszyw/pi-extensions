# slang 第一批：fsdbq / covq / objq 借 slang 提效（设计）

日期：2026-12-13 · 范围：`dv-debug/skills/fsdb-tool`（slang_db 索引扩充、fsdbq 新能力）、`vcs-coverage-tool`（covq why）、`fsdb-class-objects`（objq writers）、相关文档与 MCP

## 为什么做

slang 设计库（`2026-12-13-fsdbq-slang-design.md`）已经取代 KDB 做 RTL 追溯。用户的要求："只要能通过 slang 进行效率提升的修改就做"。这一批只做 dv-debug 包里、输入是 FSDB 旁边的 daidir 的那些；检查器静态映射、dv-vp 的 RTL 扫描、dv-rampup 换掉 pyslang 是第二批（输入不同，属于别的包）。

"效率"指 agent 少做手工步骤：少读 RTL、少猜参数、少走错路。每一项都写明它省掉的是 playbook 里的哪一步。

2026-12-13 在本机 slang 12.2 上实测过的 JSON 能力（见对话记录）：类的 `baseClass`、类方法体里的赋值、`ClassProperty`；参数的 `value`；变量的解包维度（`logic[3:0]$[0:1]`）；`always_ff` 的 `EventList`/`SignalEvent` 与 `edge`；断言挂在 `Block`（`block` 是标签名）下的 `ConcurrentAssertion`，`propertySpec` 为 `Clocking`（时钟、边沿）包 `DisableIff`；covergroup 的 `CovergroupType.event`、`Coverpoint.iff`、`CoverageBin.values`（coverpoint 的表达式本身 slang 不输出，从源码取）。

两个实测发现的限制，影响设计：
- 多个 `--ast-json-scope` 时 slang 输出的是**首尾相接的多个 JSON 值**，不是一个合法 JSON；现在的 `slang_db` 会解析失败（FSDB 有两个真模块顶层时会退回 KDB 或退出 3）。
- 包不能作为 `--ast-json-scope`（输出为空）；类和包只在不加 scope 的输出里。objq 要的类信息需要一次不加 scope 的 slang 运行。

vdb 条目实测格式（covfix）：每个洞有 `instance file line group item`；line 的 group 是 `IF`/`CASEITEM`，branch 的 group 是条件文本，fsm 的 group 是状态寄存器、item 是 `states/S_ERR` 或 `transitions/A->B`，tgl 的 group 是实例内的信号名，assert 的 group 是断言标签，group 的 group 是 coverpoint/cross 名、item 是 bin 名。

## 目标与设计

### 0. 修 slang_db 的两个问题

- slang 输出的 JSON 按"一个或多个首尾相接的值"读（`json.JSONDecoder.raw_decode` 循环），每个值都建索引。
- 条件运算符的条件是常量时（`i == 1 ? b : 1'b0` 在 i=0 的实例里），只读成立的那一支：`en` 的读变成空，端口就成了接常量。

### 1. 索引扩充（`slang_db.Index`，`FORMAT = 3`）

| 接口 | 内容 |
|---|---|
| `proc(loc)` | `(kind, pid)`：语句所在进程的种类（`always_ff` `always_comb` `always_latch` `always` `initial` `assign` `port`）和进程起始 file:line |
| `clock(name)` | `(edge, 时钟全名)`：写 name 的寄存器进程的时钟事件；进程顶层 if 测试的事件信号是复位，不是时钟；组合信号、initial 返回 None |
| `reset(name)` | 复位信号全名或 None |
| `dims(name)` | 解包维度 `[(lo, hi), …]` |
| `param(name)` | 实例层参数（含 localparam）的值文本，name 是全名 `scope.P` |
| `pruned_at(instance, loc)` | 该实例里这一行是否在常量为假的分支里（现有 `pruned` 保留为所有实例的并集） |
| `tied(name)` | 只被常量驱动时的常量文本（`assign tied = 1'b0`、端口接常量、只有初值的变量），否则 None |
| `conditions(loc)` | 这一行语句外层的 if/case/while 条件文本列表（由外到内），给 covq 的 needs |
| `assertion(name)` / `assertions()` | `{name, kind, loc, clock: (edge, sig), disable, disable_reads, property, reads}`；name 是 `实例全名.标签`，查询也接受唯一后缀 |
| `coverpoint(loc, name)` | `{name, expr, iff, event, bins: {bin: 值文本}}`；`expr` 从源码 `coverpoint` 之后取到 `iff`/`{`/`;` 为止 |
| `fsm(name)` | 自己作 case 选择量、在 case 分支里被赋值的寄存器：`{reset, states, trans: [(from, to, cond, loc)]}`；状态名优先用枚举字面量 |
| `classes`：`ClassIndex`（单独的不加 scope 运行，单独缓存） | `base(cls)`、`writers(cls, field)` → `[(method, loc, text)]`，沿继承链查找 |

### 2. fsdbq

- **信号名找不到（退出码 2）时说清楚原因**：设计库里有这个名字 → `# note: <name> is in the design but not in the FSDB (not dumped: preparing-dumps.md)`；是参数 → `# note: <name> is a parameter: <value>`。设计库载入失败时不提示，照旧退出 2。省掉：猜是拼错还是没 dump。
- **自动推断时钟**：`timeline`、`sample`、`hs` 不给 `--clk` 时，用信号（sample 取第一个信号，hs 取 valid）所在寄存器的时钟；组合信号沿驱动往上最多 3 级找到第一个寄存器。输出 `# note: --clk <clk> (the clock of <reg>)`。推断不出仍是现在的用法错误（退出 1）。省掉：每次手填 `clk=tb_top.clk`。
- **xtrace 的 `cause` 列**（新增在最后）：SOURCE/SOURCE? 行写原因，其余行 `-`。按顺序取第一个成立的：`undriven`（没有驱动）、`tied <常量>`、`tb-driven`（数据驱动只在 initial 里）、`multi-driver`（两个以上进程驱动）、`no-reset`（寄存器、进程没有复位、也没有常量赋值）。KDB 引擎下全是 `-`。省掉：xprop.md 第 4 步读代码分类。
- **新命令 `sva F <断言> [@T] [-b -e]`**：表头前输出 `# assertion <name> <kind> <file:line>`、`# clock <edge> <clk>`、`# disable iff <文本>`、`# property <文本>`，然后是断言时钟上的 `sample` 表，列是属性和 disable 读到的信号；给 `@T` 时窗口默认 `@T-8cyc` 到 `@T+1cyc`。省掉：protocol.md 第 1、2 步读断言、挑信号、定窗口。
- **新命令 `state F <scope> [@T]`**：scope 下（递归）的状态寄存器、计数器、指针在 T（默认 dump 末尾）的值，列 `signal kind value last_change rel`；`kind` 为 `fsm`（有 `fsm()`）、`counter`（自己加减常数）、`pointer`（计数器且被用作数组下标）。省掉：hang.md 第 4 步按名字猜 full/empty/count/pointer/state。

### 3. covq `why V [过滤条件] [--daidir D] [--exclude-ids]`

对洞（uncovered）逐条给出 `id metric verdict reason`：

- `static`（设计上走不到，附理由）：
  - line/branch：该实例里条件常量为假（`pruned_at`）；或控制它的条件是单个被 `tied` 的信号且该常量使条件不成立；
  - tgl：信号 `tied` 到常量；
  - fsm：从复位状态出发按 `fsm()` 的转移走不到的状态或转移（只在所有转移的目标都是常量时判断）。
- `needs`（要满足什么才能覆盖）：line/branch/cond 给 `conditions(loc)`；fsm 给转移条件；assert 给时钟、disable iff、property；group 给 `coverpoint <expr> iff (<iff>) bins <bin> = <值>` 和采样事件。
- 其他 `-`。
- `--exclude-ids`：只输出 `static` 行，格式是 `exclude --ids` 要的 `id<TAB>reason`，可以直接接。
- daidir：`--daidir`，否则 vdb 所在目录里的 `simv.daidir`；没有设计库时退出 3 并说明。
- covq 自身不判断可达性的原则不变：`why` 是建议，排除仍由人用 `exclude` 决定。

### 4. objq `writers F <对象>.<字段> [--kdb DIR]`

列 `class method file:line statement`：给出类方法里给这个字段赋值的每条语句（含 `++`、`+=`），沿继承链。对象的类取自 objq 现有的对象表；daidir 规则同 fsdbq（FSDB 旁边的 `simv.daidir` 或 `--kdb`）。不签 license（slang_db 是纯 Python）。省掉：在 TB 源码里 grep 字段名，再和 `obj_changes` 的时刻对照。

### 5. 文档与 MCP

- 新子命令自动成为 MCP 工具：`fsdb_sva`、`fsdb_state`、`cov_why`、`obj_writers`（34 → 38）；补 `DESCRIBE`，更新 README、deploy.md、测试里的数量。
- skill 文档：fsdb-tool（新命令、`cause`、`--clk` 推断、退出 2 的提示）、debugging-with-waveforms（protocol.md 用 `sva`，hang.md 用 `state`，xprop.md 读 `cause`，SKILL.md 第 1 步可省 `clk`）、vcs-coverage-tool（`why`）、fsdb-class-objects（`writers`）。

## 非目标

- 结构体字段级的位差解码（包里的类型不在 scope 输出里）；case 分支命中；多时钟 timeline 每级各用各的时钟；UVM_ERROR 反推字段；值域分析（`cnt == 3` 永远不成立这类）。
- 第二批的内容（检查器静态映射、dv-vp、dv-rampup）。

## 验证

- 本机 `test_slang_db.py`：扩充 `design.sv`（断言、covergroup、FSM、参数、解包数组、接常量、两个模块顶层、类与继承），每个新接口有测试。
- THU `test_fsdb_tool.sh`：fixture 和 lab 用例上的退出 2 提示、`--clk` 推断、`cause`、`sva`、`state`；KDB 引擎下行为不变。
- THU `test_covq.sh`：covfix 上 `why` 的期望（`tied` 的 tgl、g[0] 里 `en` 接 0 的 line/branch/tgl 为 static；`mode == 3'd7` 为 needs；断言、covergroup 的 needs 文本）。
- objq：用临时 daidir（`vcs_rebuild` 指向 testdata 的源码）测 `writers`。
- `test_skill_docs.py`、MCP 测试（38 个工具）、THU 一致性测试保持通过。

## 实现中的调整（2026-12-13）

- slang 的多 scope 输出是用逗号分隔的多个 JSON 值（没有方括号）；按这个格式读。
- 不再用 `--ast-json-detailed-types`：类型保持字符串，`dims()` 从中解析解包维度（AST 也小了约 50%）。
- `conditions()` 给的是"要满足什么"：`c`、`!(c)`、`sel == L`、`sel in {…}`、`sel: default`，而不是 `if (...) ...`。
- 索引另加 `is_index`（state 判断指针）、`condition_at`/`cond_value`/`unreachable`/`own_drivers`（covq why 的可达性判断，放在 slang_db 里本机测试）。
- 状态机的状态名取自 case 标签和赋的常量；只索引带标签的并发断言；coverpoint 表达式取自它所在的那一行源码。
- xtrace 的原因名是 `no-driver`（不是 `undriven`）；推断出的时钟沿时钟端口一直追到驱动它的网线。
- `state` 的列是 `signal kind last_change rel value`（与 last-activity 一致）。
- covq why 的 `static` 只来自四种证明：常量条件、条件里单个被接死的信号、被接死的 toggle、只在不可达条件下被写的信号，以及从复位到不了的状态机状态；值域类的（`cnt == 3` 永远不成立）仍是 needs。
- objq writers 接受 FSDB 里没有、但类里声明了的字段（队列）。
- MCP 工具数在各任务里逐步更新（36、37、38）。
