# 写法约定

本文件规定阶段 3 生成的 checker 代码怎么写：文件和模块怎么命名、端口和 bind 怎么连、每条 checker 必须有的骨架、阈值和对齐怎么落到代码里、uvm_comp 怎么接入环境、各类别该参照哪个样例，以及哪些行要转 pending。`patterns/` 下的 13 个样例都用 slang 和 VCS 编译、运行过，写在一个虚构的 `demo_dut` 上，照抄的是结构；信号、编码、Switches 一律换成本行的。

命令中的 `<chkgen>`、`<chk>`、`<env>` 代表派发文档里 chkgen.py 的完整路径、chk 目录和环境目录，执行前换成真实路径。

---

## 1. 从一行读出什么

| 来源 | 字段 | 在代码里变成什么 |
|---|---|---|
| checkers 行 | `Property` | 断言检查的性质。每条断言（含 `a_<ID>_<后缀>`）都对应 Property 里的一句话 |
| | `Preconditions` | 前提：`c_<ID>` 覆盖它，成立时 `chk_act`；通常也是蕴含式的左边 |
| | `Switches` | 每个 `name=value@§x` 是一个语义选择（同拍先后、是否严格、回绕方式……），在它决定的那段代码旁注释写出这个开关。`name=A\|B@§x` 表示两种读法都接受：两种行为 checker 都放行 |
| | `Threshold` | 第 5 节 |
| | `Map_Keys` | 本行能用的全部概念；每个概念对应一个端口 |
| | `Spec_Quote` | 只帮你理解 Property 在说什么，不是条件的来源（见下） |
| | `Spec_Ref` | 文件头注释 |
| signal_map 行 | `Scope`、`Signal` | bind 连到哪个信号（第 3 节） |
| | `Width` | 端口类型（第 3 节） |
| | `Align` | 第 7 节 |
| | `Concept` 名 | 端口注释；名字括号里的编码（例如 `工作模式（IDLE=0 ACTIVE=1 FLUSH=2）`）就是代码里用的常数 |
| env.toml | `dut_path`、`clk`、`reset` | bind 目标、时钟端口、复位条件（第 3、6 节） |
| | `report`、`env_class`、`env_pkg`、`monitors` | 只在 uvm_comp 时用（第 9 节） |

**代码里的每个条件只来自 Property、Preconditions、Switches、Threshold 这四列。** Spec_Quote 里有、这四列里没有的规定（"0 表示关闭""复位后视为……""某情况除外"），不自己加进代码：那是阶段 1 的事。缺了它检查就写不对时，这是阶段 1 的缺口，这一行转 pending（第 11 节）。

Property 或 Preconditions 里提到、但本行 Map_Keys 里没有对应概念的东西（不管 signal_map 里有没有），是阶段 2 的缺口：不要自己去 RTL 里找信号补上，也不要用别的概念拼一个"等价"的条件代替它，对这一行 `remap`（每行一次，第二次转 pending；第 11 节）。概念在 Map_Keys 里、但位宽、编码、对齐不能用，转 pending，问题以"映射疑似错误："开头。

**doc 常数**：本行已经用到的名字背后的常数（CSR 地址、字段位号、状态编码，例如"表项状态 0=FREE"），用 `python3 <chkgen> sections --dir=<chk> --show=<小节号>` 查 doc，写成 `localparam` 并注释出处。只查常数和编码，不从 doc 里补行为规则（同拍先后、复位、例外）：本行没定的行为就是 pending。**不从 RTL 的 localparam 或 package 抄常数**：RTL 的常数正是被检查的对象之一。

## 2. 选 Form、文件和名字

| Form | 什么时候用 | 写在哪 |
|---|---|---|
| `sva_bind` | 默认。计数器、影子账本、定长数组，以及队列、关联数组做的按 ID 跟踪，都可以写在 bind 模块里 | 每行一个文件 `checkers/gen/chk_<类别小写>_<nnn>_<主题>.sv` |
| `uvm_comp` | 同时满足：env.toml `report="uvm"` 且 `monitors` 非空；本行 Map_Keys 的概念都是 DUT 端口（Observability=`port`），而且 monitor 的事务里带着它们；检查是按 ID 跟踪、跨接口对应或乱序这一类 | 全部写进同一个文件 `checkers/gen/chk_uvm_pkg.sv`（第 9 节） |
| `eot` | 只在仿真结束时判定（"结束时没有残留""总数守恒"），运行中只计数 | 同 sva_bind 的文件，判定写在 `final` 块；或 chk_uvm_pkg.sv 里 tracker 的 `check_phase` |

- 一个文件只放一个 Chk_ID：一个 checker 模块，后面紧跟它的 bind 语句。修复模式只允许改该 ID 的 Artifact 文件，一个 ID 一个文件，修复才不会碰到别的行。
- 文件名必须以 `chk_` 开头、以 `.sv` 结尾（scaffold 只把这样的文件写进 checkers.f），不能用工具保留的 `chk_pkg.sv`、`chk_report.sv`、`chk_dump.sv`。`<nnn>` 是 Chk_ID 的三位编号，`<主题>` 是一两个英文小写词：`CHK_ARB_912` → `chk_arb_912_rr_grant.sv`；`CHK_NEW_913` → `chk_new_913_<主题>.sv`。
- 模块名与文件名（不含 `.sv`）相同；bind 实例名 `u_chk_<类别小写>_<nnn>`。
- `Artifact` 写相对环境目录的路径：`checkers/gen/chk_arb_912_rr_grant.sv`。uvm_comp 的行都写 `checkers/gen/chk_uvm_pkg.sv`。不要在路径后面加 `:a_<ID>`（lint 按文件存在与否检查）。
- 文件头注释写：Chk_ID、Spec_Ref、Property（一句）、Form、用到的 Switches。

## 3. 端口与 bind（sva_bind、eot）

**端口只接本行 Map_Keys 的信号**，外加时钟和复位；端口名就用 Signal 的名字。模块体里不写层次引用（`u_dut.x`、`$root`），不读 Map_Keys 以外的任何信号。

| signal_map | 端口 |
|---|---|
| `Signal=log_drop_q`，`Width=8` | `input logic [7:0] log_drop_q` |
| `Width=1` | `input logic x` |
| `Width=2x8`（unpacked 数组：8 个 2 位元素） | `input logic [1:0] ent_state [8]` |
| `Width=1x4` | `input logic ch_paused [4]` |
| `Signal=stat_q[2]`、`cfg_q[0]`、`reg_wdata[2:0]`（带下标） | 端口名把下标写进名字：`stat_q_2`、`cfg_q_0`、`reg_wdata_2_0`；bind 里连 `.stat_q_2(stat_q[2])` |

- 每个端口后面注释 Concept 名、Width、Align，例如 `// 表项状态（2x8，comb）`。
- unpacked 数组端口的元素类型要与 RTL 的声明一致（`logic` 还是 `bit`，有没有 `signed`），否则 bind 连不上：读 Evidence 那个文件里该信号的声明行确认。packed 信号不用管。
- **时钟**：env.toml 的 `clk` 是 tb 里那根线（例如 `tb_top.clk`）。bind 端口要连的是 DUT 模块的时钟端口名：在 tb 顶层实例化 DUT 的语句里找 `.<端口名>(<clk 的最后一段>)`。
- **复位**：env.toml 的 `reset.signal` 就是 DUT 的复位端口名。`active="low"` 时"在复位中"写成 `rst_n !== 1'b1`；`active="high"` 时写成 `rst !== 1'b0`。用 `!==`，复位线为 X 时也算在复位中。
- **DUT 模块名**：`dut_path` 最后一段是实例名（`tb_top.u_dut` → `u_dut`），`grep -rn "u_dut" <env> --include=*.sv` 找到 `<模块名> u_dut (` 那一行。

**bind 目标**：

| 本行概念的 Scope | bind 写法 |
|---|---|
| 全部为空（DUT 顶层，包括所有端口级的行） | `bind <DUT 模块名> <checker 模块> u_chk_<cat>_<nnn> ( .clk(<时钟端口>), .rst_n(<复位端口>), .<端口>(<Signal>), ... );` |
| 全部是同一个非空 Scope `X` | 绑到实例 X 的模块上：`bind <X 的模块名> ...`；该模块在 DUT 里有多个实例时写 `bind <模块名> : <dut_path>.<X> ...`。时钟、复位连该模块自己的端口名（读它的 module 声明） |
| 既有空的也有非空的 | 绑到 DUT 顶层，非空 Scope 的信号连 `.<端口>(<Scope>.<Signal>)`，例如 `.busy(u_core.busy_q)` |

## 4. 每条 checker 的骨架（必须）

```systemverilog
module chk_gate_901_paused (
  input logic       clk,
  input logic       rst_n,
  input logic       ch_paused [4],  // 通道暂停（1x4，comb）
  input logic [3:0] fetch_go        // 取数发起（4，comb）
);
  import chk_pkg::*;
  bit on_;                          // +CHK_OFF 开关
  initial begin
    chk_register("CHK_GATE_901");   // 字面量 ID，lint 按字面量查
    on_ = chk_on("CHK_GATE_901");   // 有副作用（打印 warning）：只调一次，结果存起来
  end
  ...
  c_CHK_GATE_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) <前提>)
    chk_act("CHK_GATE_901");
  a_CHK_GATE_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) <前提> |-> <性质>)
    else chk_fail("CHK_GATE_901", $sformatf("<上下文> ...", $sampled(<信号>), ...));
endmodule

bind <DUT 模块名> chk_gate_901_paused u_chk_gate_901 (.clk(clk), .rst_n(rst_n), .ch_paused(ch_paused), .fetch_go(fetch_go));
```

逐条要求：

1. `initial` 里 `chk_register("<ID>")`（ID 写成字符串字面量）和 `on_ = chk_on("<ID>")`；有阈值时同一个 initial 里 `n_ = chk_max("<ID>", <N>)`。`chk_on`、`chk_max` 不能写进 `disable iff`、断言表达式或每拍执行的代码：chk_on 会打印 warning，函数有副作用的调用不能出现在断言里。
2. 断言标签 `a_<ID>`，前提覆盖标签 `c_<ID>`。一个 ID 有几条断言或覆盖时，主的那条用 `a_<ID>` / `c_<ID>`，其余加后缀 `a_<ID>_<后缀>`、`c_<ID>_<后缀>`（`a_CHK_ONCE_901_eot`、`c_CHK_RACE_901_set_only`）。**每条额外的 `a_<ID>_<后缀>` 旁边用注释引用它实现的 Property 原句**；引用不出来的断言不写。
3. **不写反向检查。** Property 说"A 时必须 B"，就只查"A 时 B"，不加"不是 A 时不得 B"；"恰好第 N 拍出现 B"只要求第 N 拍出现，不等于"别的拍不得出现 B"。只有 Property 自己写了"仅当""只在""此前不得"时，才写那条反向检查（作为 `a_<ID>_<后缀>`，注释引用那句话）。
4. 激活：前提成立一次，`chk_act("<ID>")` 一次。并发写法把它写成 `c_<ID>` 的通过动作（如上）；过程写法在前提成立的分支里调用，旁边写立即覆盖 `c_<ID>: cover (<前提>);`。**激活计的是本行 Preconditions 成立的次数，不是违规次数。** Preconditions 为空或写"无"时，激活计触发检查的那个事件（被数的事件、被检查的握手），不计"每一拍"。"不得发生"类（GATE、CANCEL、ISO）的前提是"禁止条件成立""取消已生效"，不是被禁止的那个事件：DUT 合规时被禁止的事件从不出现，拿它当前提，激活数永远是 0，这一行会被判为 not_activated。
5. 失败一律 `chk_fail("<ID>", <消息>)`。消息写观察到的值和按规则期望的值（等待了几拍、哪个 ID、哪个编号、状态值），不写结论性的话。并发断言的 else 里用 `$sampled(x)` 取断言判定那一拍的值。时间和 `[CHK:<ID>]` 前缀由 chk_fail 自己加。
6. 不写 `$error`、`$fatal`、`$display`、`` `uvm_error ``、`uvm_report_error`，也不在任何字符串里写 `[CHK:` 或 `[CHK_STAT:`（lint 的 `s3/raw-report`）。统计行由 chk_report 打印。
7. 不用 `s_eventually`、`##[m:$]`、`##[+]`、`##[*]`、`[*0:$]` 这类无界写法：在有限长的仿真里它们永远不会失败。Property 说"必须发生"而 Threshold 给了界的，用计数器（disp_qualified.sv）；没给界的"最终完成"，用收尾检查（eot_final.sv）。
8. `disable iff (<在复位中> || !on_)`；模型状态在复位时清空（第 6 节）。

两种写法，按模型的数据结构选：

| 写法 | 模型 | 断言 | 样例 |
|---|---|---|---|
| 并发式 | 无模型，或定长向量、定长数组、计数器，在 `always_ff` 里用 `<=` 更新；组合的中间量在 `always_comb` 里算 | `assert property` / `cover property`，可用 `\|->`、`\|=>`、`##N`（N 为 Property 写明的常数）、`$past`、`$rose`、`$stable` | gate_never、disp_qualified、arb_prio、cap_shadow、cancel_after、cnt_shadow、race_order |
| 过程式 | 队列、关联数组、按到期拍排队的期望值；整个模型只在一个 `always @(posedge clk)` 块里读写 | 带标签的立即断言 `a_<ID>: assert (...) else chk_fail(...);`、立即覆盖 `c_<ID>: cover (...);` | lat_exact、once_track、ord_seq、lossy_count、eot_final |

- 并发断言里不要引用队列、关联数组、动态数组；需要它们就用过程式。
- 过程块里在时钟沿读到的是本拍（沿前）的值：DUT 和环境都在时钟沿用非阻塞赋值更新。所以过程式和并发式看到的是同一拍的值。
- 判断 1 位信号用 `=== 1'b1` / `=== 1'b0`，信号为 X 时不会把前提误判为成立。

## 5. 阈值和 Property 给的拍数

| Threshold | 写法 |
|---|---|
| `N@§x` | `int n_; initial n_ = chk_max("<ID>", N);`，代码里只用 `n_`。运行时可用 `+<ID>_MAX=<n>` 覆盖（`+CHK_LAT_901_MAX=4`；`+CHK_<ID>_MAX=<n>` 也认）。`n_` 是运行时的值，不能写进 `##n_` 或 `[*n_]`（要求编译期常数），用计数器或"到期拍"队列实现（disp_qualified.sv、lat_exact.sv） |
| `csr:<NAME>@§x` | 界由 CSR 在运行时设定：直接用概念 `CSR <NAME>` 的端口的当前值，不调 chk_max。前提只写本行 Preconditions 里写了的条件（它写了"<NAME>≠0"之类就照写）；Spec_Quote 里有、Preconditions 里没有的规定不自己加，缺了它检查就不对时转 pending |
| 空 | 没有阈值。Property 里写明的固定拍数（"下一拍""从 t+2 拍起"）是语义，直接写 `\|=>`、`##2` |

- 代码里出现的每个数字都要能指出来源：Threshold、Property 里的拍数、概念名里的编码、doc 里本行已用到的名字的常数，或者信号位宽。指不出来源的数字就是编造的阈值。
- Threshold 是 `?` 的行是 pending 行，不会派给你。

## 6. 复位

- 复位条件只取 env.toml 的 `reset`（第 3 节），不另找 RTL 里的软复位、局部复位。
- 并发断言和覆盖都写 `disable iff (<在复位中> || !on_)`。
- 每个模型变量（计数器、账本、队列、拍号）在复位时清空：`always_ff` 里 `if (rst_n !== 1'b1) x <= '0;`，过程式块里 `if (rst_n !== 1'b1 || !on_) begin ...清空... end`。DUT 复位后从空状态开始，checker 的模型跟着从空开始，这是实现约定。环境可能在仿真中途再复位一次，不清空的模型会带着复位前的状态误报。
- 规则本身对跨越复位的事务有要求（"复位前接收的请求复位后……"），而 Property、Preconditions、Switches 没写清：不自己定，这一行转 pending。

## 7. 对齐（Align）

Align 说的是"信号第 t 拍的值"与"doc 概念第 t 拍的含义"差几拍。

| Align | 含义 | 在 checker 里 |
|---|---|---|
| `comb` | 信号第 t 拍就是概念第 t 拍 | 直接用 |
| `reg+N` | 信号晚 N 拍：信号第 t+N 拍的值才是概念第 t 拍的值 | 其他信号推迟 N 拍，让它们对齐到它 |
| `reg-N` | 信号早 N 拍 | 把它推迟 N 拍 |

本行有 `reg±N` 的信号时：令 K = 所有信号中最大的"晚几拍"（`reg+N` 算 N，`comb` 算 0，`reg-N` 算 −N），每个信号推迟 `K − 它晚的拍数` 拍，之后的代码全用推迟后的信号，像全是 comb 一样写。推迟用 `always_ff` 移位寄存器（数组信号也能推），不要对 unpacked 数组用 `$past`。例：`issue_q` 是 `reg+1`，`mode_q` 是 `comb`，K=1：

```systemverilog
logic [1:0] mode_al;                      // comb，推迟 K-0=1 拍
logic       issue_al;                     // reg+1，推迟 K-1=0 拍
always_ff @(posedge clk) mode_al <= mode_q;
assign issue_al = issue_q;
```

消息里注明判定比 doc 的拍晚 K 拍。对齐错了，checker 会在 DUT 完全合规时报错；修复模式里"对齐写错"指的就是这里的推迟拍数与 signal_map 的 Align 不一致。

## 8. 按编号的对象

- 每通道、每表项这类按编号成组的量是一个整体概念：packed 向量（`rd_req`，Width `4`）或 unpacked 数组（`rd_tag`，Width `4x4`）。按元素取用：并发式用 `for (genvar c = 0; c < 4; c++) begin : g_ch ... end` 展开（gate_never.sv），过程式用 `for` 循环（lat_exact.sv）。
- 事件涉及哪个编号，由携带编号的端口或探针给出（`fetch_ent[c]`、`out_id`）；用它去索引别的数组：`ent_tag[fetch_ent[c]]`。
- 每个编号各自的状态（等待拍数、标记、账本）由 checker 自己维护，数组大小取信号的 Width。

## 9. uvm_comp：chk_uvm_pkg.sv

全部 Form=uvm_comp 的行写进同一个文件 `checkers/gen/chk_uvm_pkg.sv`，结构见 `patterns/uvm_comp_tracker.sv`：

```systemverilog
package chk_uvm_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import chk_pkg::*;
  import <env_pkg>::*;                 // env.toml
  import <事务类型所在的 package>::*;   // 见下
  `uvm_analysis_imp_decl(_<后缀>)       // 每个被订阅的 monitor 端口一个，整个包只声明一次
  class chk_<cat>_<nnn>_tracker extends uvm_component; ... endclass   // 每行一个
  class chk_env extends <env_class>;   // env.toml
    `uvm_component_utils(chk_env)
    // build_phase：super.build_phase 之后 create 各 tracker
    // connect_phase：super.connect_phase 之后，把 monitors 的每个端口连到 tracker 的 imp
  endclass
endpackage
```

- **事务类型**：在环境目录里找 monitor 类中的 `uvm_analysis_port #(<T>) <端口名>;`，再 `grep -rn "class <T>\b" <env> --include=*.sv` 找到定义 T 的 package，一并 import（它常常不在 env_pkg 里，例如定义在参考模型的 package 里）。读环境代码只为这几件事：端口名、事务类型和字段、env 类里 monitor 成员的名字；不读 scoreboard、参考模型的逻辑。
- **订阅**：env.toml 的 `monitors` 从 test 往下写（例如 `env.in_mon.ap`），chk_env 就是那个 env，所以去掉第一段：`in_mon.ap.connect(<tracker>.<imp>)`。
- tracker 里只用对应 Map_Keys 概念（DUT 端口）的事务字段。
- 激活、关闭：build_phase 里 `chk_register("<ID>")`、`on_ = chk_on("<ID>")`；`write_*` 开头 `if (!on_) return;`。断言、覆盖用带标签的立即形式 `a_<ID>: assert (...) else chk_fail(...);`、`c_<ID>: cover (...);`。
- **复位**：monitor 的事务能看出复位时（某个字段，或一种表示复位的事件类型），见到复位就清空账本。看不出来时在报告中写明这个 tracker 不处理中途复位。
- **同拍先后**：不同 monitor 的 write 在同一拍内谁先谁后没有保证。规则对同拍先后敏感（Switches 里有 strict、same_cycle 之类），而事务又不带拍号时，这一行改用 sva_bind。
- 收尾检查写在 tracker 的 `check_phase` 里（它早于所有 final 块）。
- 环境自己的源文件一个都不改；替换环境类由工具在 smoke 时加 `+uvm_set_type_override=<env_class>,chk_env` 完成。
- lint 的 slang 预检跳过 chk_uvm_pkg.sv（WARN `s3/slang-skip-uvm-pkg`），它只由 VCS 编译检查：写完后逐行对照 uvm_comp_tracker.sv 检查语法，在报告中说明这条 WARN。

## 10. 类别 → 样例

| 类别 | 典型写法 | 样例 |
|---|---|---|
| ORD | 按 ID 的序号队列；跨 monitor 且只能看事务时 uvm_comp | ord_seq.sv、uvm_comp_tracker.sv |
| LAT | 到期拍队列（N 可覆盖）；Property 写明的固定拍数可直接 `\|=>`、`##N` | lat_exact.sv |
| SHAPE | 按事务聚合（拍数、地址、计数）后在事务结束时比较 | ord_seq.sv 的按 ID 记录 + lat_exact.sv 的过程式 |
| DISP | 带前提的等待计数器（按请求计时的行用到期拍队列） | disp_qualified.sv、lat_exact.sv |
| ARB | 仲裁器边界上的组合检查 | arb_prio.sv |
| GATE | `cond \|-> !event` | gate_never.sv |
| CAP | 影子账本 | cap_shadow.sv |
| STARVE | 计数器 + 每拍比对；单调性用 `$past` | cnt_shadow.sv、disp_qualified.sv |
| LIFE | 按事务 ID 记录事件，检查先后和间隔 | ord_seq.sv、lat_exact.sv |
| ONCE | 关联数组 + final 收尾 | once_track.sv |
| CANCEL | 取消标记 + 后续事件检查 | cancel_after.sv |
| STATUS | 每事务记录观测到的条件，完成时比对 | once_track.sv 的按 ID 记录 |
| EFFECT | `event \|=> reg == <期望>`，或影子值每拍比对 | race_order.sv、cnt_shadow.sv |
| CNT | 影子计数器 | cnt_shadow.sv |
| LOSSY | 事件计数 + 队列模型 | lossy_count.sv |
| SAMPLE | 在采样拍记下配置，事务结束时比对 | lat_exact.sv（在 A 拍记下期望值） |
| RACE | 认出同拍组合，按本行写明的顺序判定；每种组合一条 cover | race_order.sv |
| QSC | 聚合空闲条件 + GATE / DISP 写法，前提按本行 Preconditions | gate_never.sv、disp_qualified.sv |
| LIVE | 有界超时，前提按本行 Preconditions（它写了"环境已履行某项义务"之类的条件才排除那些拍，不自己补）；没给界时收尾检查 | disp_qualified.sv、eot_final.sv |
| ISO | 按本行 Preconditions 写"部件满或停"，检查无关部件的 DISP / LAT | disp_qualified.sv、lat_exact.sv |
| `NEW:<名称>` | 按 Property 选最接近的一种 | — |

## 11. 转 pending 的行

有下面任一情况，这一行**不写有效代码，转 pending**：

1. Property 或 Preconditions 要的概念在本行 Map_Keys 里，但映射不能用（位宽、编码、对齐与这一行的用法对不上）：问题以"映射疑似错误："开头。（概念不在本行 Map_Keys 里的，不管 signal_map 里有没有，都不转 pending，见下面的 `remap`；`remap` 已用过一次的行再缺概念才转 pending。）
2. 要的常数在 doc 里查不到。
3. 写代码时必须二选一，而 Property、Preconditions、Switches 都没定：同拍先后、跨越复位的事务、例外情况、计时读法（例如"连续成立 N 拍"还是"请求到达后 N 拍"）。
4. 按 Property 写出来的检查自相矛盾。
5. Property 或 Preconditions 用了 doc 里定义的术语或条件（"进展事件""队头""限速开启"），而本行自己的列里没有写明它的定义：阶段 1 的缺口，转 pending，问题里写明是哪个术语。不去 doc 里查定义补上。

**缺的是概念时用 `remap`，不是 pending。** 需要的概念不在这一行的 Map_Keys 里（不管 signal_map 里有没有，signal_map 有而这一行没分配的，阶段 2 把它加进 Map_Keys）是阶段 2 的缺口：运行 `remap --dir=<chk> --as-stage=3 --chk=<Chk_ID> --concept=<概念名> --reason='<哪句话需要它>'`，行转为 `fix_map`，不写代码；阶段 2 补映射后重新派发。每行只能 remap 一次（工具计数），第二次缺概念转 pending。`set Status=fix_map` 被工具拒绝。概念在 Map_Keys 里但位宽、编码、对齐不能用，仍转 pending（问题以"映射疑似错误："开头）。

**只读派发文档列出的文件和 `sections --show` 返回的已登记文档。** 不读 TRIAGE.md、README、SPEC_QUESTIONS*、设计笔记、参考模型、RTL 判定逻辑或任何未登记的文档。

**"等价前提"也是改语义。** 某个概念缺了（例如 Preconditions 要的一个计数器值不在本行 Map_Keys 里），就用别的概念或 doc 里的推理拼出一个"效果相同"的条件来代替它：这一样是改写规则，`remap`（已 remap 过则转 pending），不能写成 generated。

做法：

```bash
python3 <chkgen> set checkers --dir=<chk> --as-stage=3 --key=Chk_ID=<Chk_ID> --set=Status=pending
python3 <chkgen> pending --dir=<chk> --as-stage=3 --chk=<Chk_ID> --ref='<Spec_Ref>' --question='<缺什么、为什么写不出来>'
```

- 批次模式下不为这一行写文件，Form、Artifact 留空。已经写了一部分的，把文件删到只剩一行 `// TODO(pending:<Chk_ID>) <缺什么>`（不能有 `a_<ID>`，否则 lint 报 `s3/pending-active`）。
- 问题只写事实：缺哪个概念或常数、Property / Preconditions 的哪句话需要它、有哪几种读法。不写你倾向哪一种。
- 报告的"转 pending 的行"一节逐行列出。
- 派发文档里本来就是 Status=`pending` 的行：只在相关文件里留一行 `// TODO(pending:<Chk_ID>)` 注释，不写 `a_<ID>`、`c_<ID>`、`chk_register`，不改它的 Status、Form、Artifact。

## 12. lint 代码（`lint --stage=3`）

| 代码 | 级别 | 含义 | 怎么改 |
|---|---|---|---|
| `s3/no-artifact` | ERROR | 非 pending 行的 Artifact 为空或文件不存在 | `set checkers` 写 Artifact，路径相对环境目录；写不出来的行按第 11 节转 pending（pending 行没有 Artifact 不报） |
| `s3/label-missing` | ERROR | Artifact 文件（去掉注释后）里缺 `a_<ID>`、`c_<ID>` 或 `chk_register("<ID>")` | 补上；ID 写错一个字母也会报 |
| `s3/pending-active` | ERROR | pending 行的文件里有 `a_<ID>` | 只留 `// TODO(pending:<ID>)` 注释 |
| `s1/pending-missing` | ERROR | 设了 `Status=pending` 却没有登记问题 | 运行第 11 节的 `pending` 命令 |
| `s3/raw-report` | ERROR | checker 文件里有字面量 `[CHK:` / `[CHK_STAT:` | 只用 chk_fail |
| `s3/forbidden-sva` | ERROR | 出现 `s_eventually`、`##[m:$]`、`##[+]`、`##[*]` | 改成计数器或收尾检查 |
| `s3/slang` | ERROR | slang 预检编译失败 | 报错指向你写的文件：按报错改。报错指向 RTL 或环境文件（例如 `unknown package`：RTL 引用的 package 不在预检的文件里）：这是 env.toml `build.precheck` 缺文件，属于阶段 2 的修正。你不改 RTL、env.toml，在报告中原样贴出报错，并写明"需要阶段 2 补 build.precheck" |
| `s3/no-filelist` | ERROR | 没有 checkers.f | 运行 `scaffold` |
| `s3/out-of-scope-edit` | ERROR | 修复模式下改了别的 ID 的文件 | 撤回那些改动（fix-mode.md） |
| `s3/slang-skip-uvm-pkg` | WARN | 有 chk_uvm_pkg.sv，slang 不预检它和 chk_report.sv | 报告中说明 |
| `s3/slang-missing` | WARN | 本机没有 slang | 报告中说明 |

lint 也跑阶段 1、2 的检查（`s1/*`、`s2/*`，例如 `s2/inferred-internal`）。除了你自己设 pending 引起的 `s1/pending-missing`，它们不是你的问题，也不能靠你改：在报告中点名即可。
