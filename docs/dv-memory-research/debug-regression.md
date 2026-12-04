# 资深 DV 记忆库：调试方法、回归管理、常见 RTL bug 模式

> 总览：覆盖 ① 失败分诊与调试（first error、TB/RTL 判定、first divergence、最小化复现、日志/verbosity、hang、假通过、断言空过）；② 可复现性与随机稳定性（seed、random stability）；③ X 传播、race、仿真/综合/LEC 不一致；④ 常见 RTL bug 模式（valid/ready、CDC、RDC、功能性复位、FIFO/计数器边界、仲裁饥饿、并发、低功耗、时钟门控）；⑤ 回归管理（分层、seed 策略、失败签名去重、flaky、bug 曲线与 sign-off）；⑥ 门级仿真（GLS 独有价值、X 悲观、timing check）；⑦ 与设计协作（bug report、spec 歧义）。
> 波形工具操作见 skill `debugging-with-waveforms`，这里只记经验。

---

## 一、失败分诊与调试

### 只追第一个错误，后面的错误先别看
- 规则/经验：调试时从日志里**时间上最早**的 UVM_ERROR/UVM_FATAL/assertion 失败入手，往回读，不往后读；重跑调试时加 `+UVM_MAX_QUIT_COUNT=1`（或等价设置），让仿真停在第一个错误。
- 原因：后面的错误大多是级联：scoreboard 一旦错位，后面每个事务都会 mismatch。从最后一个错误（或者最显眼的那个）入手，会把时间耗在症状上。
- 怎么用：从第一个错误往回读：当时跑的是哪个 phase、最后驱动的 sequence item、monitor 最后看到的事务、scoreboard 最后一次比较的结果。再看"最后一个正常事务"离失败有多远：正常运行很久后突然坏掉，多半是 corner case（满流水、地址回绕、计数器饱和）。
- 来源：https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 怪 DUT 之前，先排除 TB 的三个嫌疑
- 规则/经验：判定为 RTL bug 之前，依次确认：(1) monitor 采样的协议相位对不对；(2) 参考模型是否**第一次**遇到这种事务类型或组合；(3) scoreboard 比较的字段、字节序、边界处理对不对。三项都排除了才把问题指向 DUT。
- 原因：monitor 早采一拍，正确的总线也会被报成错误数据；参考模型没建模的 corner case（例如跨地址边界的长 burst）会报成 DUT bug。UVM_FATAL null object 这类错误几乎一定出在验证代码里。
- 怎么用：拿 monitor 抓到的事务和该时刻的原始 pin 值对比；查覆盖率或日志，看这种事务类型以前有没有被比较通过过。如果是第一次出现，先怀疑参考模型。
- 来源：https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 先写假设，再打开波形；调试要限时
- 规则/经验：打开波形之前，先写下：第一个错误的时间、TB 当时在做什么、怀疑的部件（DUT/driver/monitor/scoreboard），以及支持和反对这个假设的证据。波形只用来验证假设。约 90 分钟仍然无法排除任何假设，就停下来，写下"已知/已排除/当前最佳假设"，然后换人或求助。
- 原因：没有假设地翻波形是最低效的调试方式。写下"已排除项"可以避免换人接手后重复劳动。
- 怎么用：每次调试开始前先写一段 hypothesis 记录。结束时记成 playbook 条目（症状、根因模式、识别方法、关键信号、新增的 directed test），以后同类 bug（地址回绕、复位缺口、采样相位错）几分钟就能认出来。
- 来源：https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 先确定性复现；同一 seed 时好时坏是 race，不能当"随机"处理
- 规则/经验：任何修改之前，先用同一个 seed、同一份代码重跑，确认能稳定复现。如果同 seed 仍然间歇失败，按非确定性处理：time-0 race、phase 顺序、delta-cycle 依赖、仿真器允许的调度差异。回归里的 flaky test 不准静默屏蔽，要单独开 bug。
- 原因：IEEE 1800 本身允许多种非确定的调度行为，不同仿真器（甚至同一仿真器的不同版本或选项）都可能"合法地"给出不同结果，而且很多这类写法不报任何 warning。把 flaky 当作随机噪声屏蔽掉，真正的 race 就会留到换工具或门级仿真时才暴露。
- 怎么用：同 seed 跑 3–5 次，比较结果是否一致。不一致时，用 grep 找同一时间步多处驱动、`always` 和 `assign` 写同一信号、time-0 的 initial 赋值。回归系统里把"同 seed 结果不一致"单独作为一种失败类别统计。
- 来源：https://arxiv.org/pdf/2610.38489 ；https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 先缩小复现用例，再调试
- 规则/经验：保持 seed 不变，缩短测试（减少事务数），并逐类关闭随机维度（地址、长度、burst 类型、延迟），直到找到仍能复现的最短场景。10 笔事务的复现用例比 1 万笔的有用得多。最后把它固化成 directed test 放进回归。
- 原因：调试成本和 trace 长度成正比。缩短 trace 本身就是一种定位：关掉哪个随机维度后 bug 消失，那个维度就和根因有关。学术工作（Butramin）表明，constrained-random 产生的失败 trace 通常能缩到原长度的很小一部分。
- 怎么用：在时间上二分：在失败窗口中点检查 DUT 状态，已经坏了说明根因更早，还是好的说明更晚。在激励上二分：用 plusarg 控制事务数和各随机开关。注意：改动激励会改变随机流（见"随机稳定性"条目），缩减时要确认触发条件（例如某个 cover 点）仍然命中。
- 来源：https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html ；https://web.eecs.umich.edu/~imarkov/pubs/jour/tcad07-butramin.pdf

### 用逐步比对找 first divergence，不靠测试结束时的比较
- 规则/经验：有参考模型时（ISS、golden model），在每个"提交点"（指令 retire、事务完成）做 step-and-compare。第一个分歧点就是调试起点。比较范围先窄后宽：先只比 PC 或地址，再逐步加 GPR、CSR、内存。
- 原因：测试结束时才比较，错误早已传播，离根因可能隔了几千个周期。在 retire 点比较能避开流水线中间态带来的假报错。事后比对 trace 日志的流程常见两个问题：RTL 和 ISS 的 trace 格式对不上，以及不小心跳过了指令。
- 怎么用：mismatch 时记录 retire index、指令或事务上下文、expected vs actual、前面若干条的短窗口，以及 seed。中断、debug request 这类异步事件必须用可复现的方式注入（固定在某个 retire 点）；timer、随机 I/O 等非确定源要 mask 或 stub，否则会产生假分歧。
- 来源：https://dev.to/alpinumblogs/risc-v-lockstep-co-simulation-retirement-level-step-and-compare-for-faster-verification-debug-gpe ；https://dvcon-proceedings.org/wp-content/uploads/Introduction-to-the-5-levels-of-RISC_V-Processor-Verification.pdf

### 找"写坏值的人"，别盯着坏值本身
- 规则/经验：看到错误的值、flag 或 scoreboard 期望，第一步是找出谁在什么时候写了它（在变量变化处设断点或用 watch），而不是推理它"应该"是什么。
- 原因：集成 TB 里常见的模型污染有：期望结果放到了错误的流水级；数据丢失、重复或多出；事件触发时机错。共享状态（配置寄存器镜像、scoreboard flag）可能被任何组件改写，例如某个 sequence 清掉了 scoreboard 的 flag。
- 怎么用：`always @(sb.some_flag) $stop;` 或调试器里的 break-on-change，再加上实例条件和计数条件（例如 count>10000，只在某个实例里停），直接停在写入点。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2018/01/11/debugging-complex-uvm-testbenches/

### X 是症状，不是 bug：按固定清单追 X 源头
- 规则/经验：数据总线上出现 X 时，沿驱动链往回追到 X 的**产生点**。常见源头按经验排序：未复位或未初始化的寄存器、读了没写过的存储器、case 没有 default 或没覆盖全、多驱动（bus contention）、未驱动的信号、越界访问、显式的 X 赋值、掉电域的 corruption。
- 原因：X 是在别处产生的，在观察点修补没有用。很多 X 是在 TB 不比较数据的周期里产生的，到被采样时才炸出来。
- 怎么用：先确认这个 X 是"合法的 X"（例如 valid 为低时的数据），还是会被采样使用的 X。只有后者需要追。门级仿真里还要先区分这是真 X，还是 X-pessimism 造成的假 X（见 GLS 部分）。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf ；https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 不要全局开 UVM_FULL；按 ID、实例或地址定向提升 verbosity
- 规则/经验：重跑调试时只对相关组件或 ID 提高 verbosity（`+uvm_set_verbosity=<comp>,<id>,UVM_HIGH,run`）。更好的做法是做成"按地址或事务属性定向提升"（例如 `+vip_address_debug=0xc0`）。不要用 report catcher 做字符串过滤来减少日志。
- 原因：Arm 的实测中，UVM_FULL 比 UVM_NONE 慢约 100 倍，日志从 25 KB 涨到 524 MB，一小时的仿真可能要跑几天才能复现。即使设成 UVM_FULL + UVM_NO_ACTION（近似 catcher 过滤的成本）也慢 3 倍以上，因为消息字符串在被丢弃前已经构造出来了。定向提升只慢约 0.5 秒，日志 70 KB。
- 怎么用：在 VIP 或组件里先判断 `uvm_report_enabled(id, verb)`，再 `$sformatf` 构造消息。report catcher 只用来做**窄范围**的 demote（同时匹配 ID 和消息内容），并统计被 demote 的次数打印到 summary。注意：被 demote 的消息可能无视命令行 verbosity 继续打印；范围过宽的 demote 会把真 bug 一起藏掉。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/1077.pdf ；https://verificationacademy.com/forums/t/controlling-verbosity-when-using-a-demoter/40065

### 挂死（hang/timeout）先查 objection 和 phase，再给接口加 watchdog
- 规则/经验：遇到 UVM_FATAL timeout 或仿真不结束，先加 `+UVM_OBJECTION_TRACE +UVM_PHASE_TRACE`，看是谁 raise 了 objection 而没有 drop，以及卡在哪个 phase。长期做法是给每个应该有流量的接口加活动 watchdog，或者用 `uvm_heartbeat`，不要等全局 timeout 才发现。
- 原因：全局 timeout 只能告诉你"卡住了"，不能告诉你哪里卡住。真实原因常常不在 objection 本身：driver 或 sequence 里多了 `#delay`、`wait` 了一个永远不来的条件、握手死锁（DUT 的 ready 永远不拉高）。
- 怎么用：watchdog 的写法是"valid 拉高后 N 个周期内必须完成握手"或"有 outstanding 请求时 M 个周期内必须有响应"，超时报 error，并打印 outstanding 表。区分 TB 挂死和 DUT 死锁：看 DUT 接口上是否仍有 valid 在等 ready。
- 来源：https://forums.accellera.org/topic/7023-simulation-hang-due-to-run_phase-not-exiting/ ；https://dvcon-proceedings.org/wp-content/uploads/ovm-uvm-techniques-for-terminating-tests.pdf

### 防"假通过"：scoreboard 必须证明自己真的比较过
- 规则/经验：每个 scoreboard 在 check_phase 里检查三件事：(1) 期望队列和实际队列都为空；(2) 实际比较次数 > 0（或不少于测试声明的最小值）；(3) 打印 "compared N / mismatched M"。0 次比较的 PASS 按失败处理。
- 原因：常见的假通过包括：scoreboard 的 run_phase 因为某个条件恒为假根本没运行；monitor 没连上 analysis port；DUT 一个输出都没产生；check_phase 因为仿真提前结束根本没执行。这些情况下 UVM summary 里 0 个 error，测试照样显示 PASS。
- 怎么用：
  ```systemverilog
  function void check_phase(uvm_phase phase);
    if (exp_q.size() != 0 || act_q.size() != 0)
      `uvm_error("SB_EOT", $sformatf("leftover exp=%0d act=%0d", exp_q.size(), act_q.size()))
    if (n_compared == 0 && !cfg.allow_no_traffic)
      `uvm_error("SB_EOT", "scoreboard compared 0 transactions")
  endfunction
  ```
  回归脚本同时检查日志里有没有 "compared N" 这一行，防止 check_phase 根本没跑到。
- 来源：https://opensecura.googlesource.com/3p/lowrisc/opentitan/+/8891bb46e1381ab905ad17750bceda057addd30a/util/uvmdvgen/scoreboard.sv.tpl ；https://verificationacademy.com/forums/t/run-phase-in-scoreboard/34836

### 断言"通过"可能是 vacuous pass：每个关键 assert 配一个 cover 前件
- 规则/经验：凡是 `a |-> b` 形式的断言，都配一个 `cover property (a)`（或者查工具的 non-vacuous attempt 计数）。前件从未成立的断言，等于没有检查。
- 原因：前件为假时断言视为通过。常见原因有：前件里一个信号和它自己的反相做了 AND（经过长组合逻辑或跨层次改名后很难看出来）；assume 或约束过紧导致前件不可达；spec 和 DUT 行为不一致（属性假设的状态序列 DUT 根本不会走）。有工具会把 vacuous pass 计入断言覆盖，出现过期望 <10 次、实际报 22000 次命中的情况。
- 怎么用：
  ```systemverilog
  a_hs: assert property (@(posedge clk) disable iff(!rst_n) req && !gnt |=> req);
  c_hs: cover  property (@(posedge clk) disable iff(!rst_n) req && !gnt);  // 必须 >0
  ```
  formal 里遇到 vacuous：先去掉所有 assume 重跑；仍然 vacuous 的是属性本身或 spec 的问题；去掉 assume 后不再 vacuous 的，问题在约束。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/ ；https://verificationacademy.com/forums/t/sva-antecedent-of-the-implication-never-satisfied-issue/37992

---

## 二、可复现性与随机稳定性

### "修复后原 seed 通过了"不等于修好了
- 规则/经验：修复后要确认三件事：(1) 原 seed 通过；(2) 原 seed 下触发 bug 的条件**仍然出现**（用 cover 点、日志标记或断言确认）；(3) 再跑一批新 seed 也通过。只满足 (1) 不算关闭 bug。
- 原因：RTL 或 TB 一改，随机流就可能漂移（random stability 被破坏），原 seed 不再产生那个场景，于是"通过"了，但 bug 还在，过几周会在别的回归里再次出现。test/seed 对在代码修改后**从来不保证**能复现同一个场景。
- 怎么用：bug report 里写明触发条件对应的 cover 点或信号组合。复测时先确认它在原 seed 下命中，再看结果。条件不再命中时，改用 directed test 或带约束的 seed 搜索来重新命中它。可以在每个 seed 结束时打印一个随机数"指纹"，比较修改前后的指纹，就能知道随机流有没有漂移。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ；https://verificationacademy.com/forums/t/random-stability-change-detection/35835 ；https://semiwiki.com/forum/threads/communicating-bugs-or-buggy-communication.1958

### 改 verbosity、加打印、多 new 一个对象，都可能改变随机结果
- 规则/经验：调试重跑时如果结果和回归不一致，先怀疑随机稳定性被调试改动破坏了：加了 `uvm_info`、改了 verbosity、多 new 了对象、多 fork 了线程、多调了一次 `$urandom`。
- 原因：SystemVerilog 的 RNG 按线程或对象分配，初始种子取决于创建它的线程的 RNG 状态。在同一个线程里多一次实例化或随机调用，后续所有随机值都会改变。有人报告过，同一个 seed 只把某条 `uvm_info` 的 verbosity 从 UVM_NONE 改成 UVM_LOW，仿真结果就变了。
- 怎么用：调试用的打印放在不消耗随机数的路径上，不要在调试分支里 new 对象或调用 randomize。需要复现时尽量做到"和回归完全相同的命令行和代码"，改动只通过 plusarg 打开。
- 来源：https://forums.accellera.org/topic/5298-random-stability-issue-with-uvm_info-and-changing-verbosity/ ；https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf

### sequence 和 item 必须唯一命名，seed 必须从命令行给
- 规则/经验：create sequence 和 sequence item 时给唯一的名字（不要用空名或同名），优先用 create/randomize/start，而不是 `uvm_do` 系列宏。seed 只通过命令行（如 `+ntb_random_seed` / `-svseed`）传入，并写进日志第一行和回归数据库。不要在 Tcl 里 run 之前再设 seed。
- 原因：UVM 按 full name 给组件、sequence 和 item 做手动 reseed（sequence 用 sequencer 路径加名字）。名字不唯一时 reseed 失效，加一个 item 就会改变整个 sequence 层次的随机结果。有用户发现命令行设 seed 和 Tcl 设 seed 结果不同，因为全局 seed 在 Tcl 设置之前已经从命令行读取。
- 怎么用：在 sequence 基类的 `pre_start()` 里用 `get_full_name()` 手动 reseed；回归脚本对每个 job 显式生成随机 seed 并记录（OpenTitan 的做法是向仿真器传完全随机的 seed）。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ；https://community.cadence.com/cadence_technology_forums/f/functional-verification/42123/a-test-runs-differently-if-i-use-the--svseed-command-line-switch-or-i-set-the-seed-via-tcl-and-then-give-run ；https://opentitan.org/book/doc/contributing/dv/methodology/index.html

---

## 三、X 传播、race 与仿真/综合不一致

### if/case 的 X-optimism 会让 RTL 仿真通过、网表失败
- 规则/经验：读 RTL 时记住：`if (X)` 走 else 分支；`case (X)` 不匹配任何 2-state 分支，没有 default 时输出保持旧值。所以 `else if (en) cnt <= nxt;` 在 en 为 X 时"什么都不做"，RTL 看起来正常，网表里 en 可能被综合成 1。
- 原因：X 在综合里是 don't-care，在仿真里是 unknown，而 if/case 只走一条路径。ARM 的例子：RTL 穷举仿真全部通过，但 4 种合法综合结果里有 2 种让输出恒为 0。结论是：即使所有 RTL 仿真都通过，可达的 don't-care 也只能算 don't-know，除非能证明它不可达。
- 怎么用：review RTL 时重点看控制路径（使能、选择、FSM 次态）上可能是 X 的 if/case。编码建议：禁用 casex；casez 能不用就不用；case 覆盖所有可达的 2-state 值，default 只在可证明不可达时赋 X；可达的 don't-care 改赋确定值；在关键 mux 上用三目运算符，它会传播 X。
- 来源：https://documentation-service.arm.com/static/5ed106a8ca06a95ce53f8966 ；https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf

### 回归必须开 Xprop，TB 主动在无效周期驱动 X
- 规则/经验：做覆盖率收敛的回归时打开仿真器的 Xprop（VCS/Xcelium 都支持；OpenTitan 选择悲观模式，并把它列为强制项）。TB driver 在 valid 为低时把 data/addr/ctrl 驱动成 X。
- 原因：不开 Xprop 时，if/case 会把 X "吃掉"，控制路径上的 X bug 看不出来。TB 在无效周期驱动 0 会掩盖"DUT 在 valid 为低时仍然使用 data"这类 bug，驱动成 X 才能让这类 bug 传播出来。
- 怎么用：Xprop 常被这些写法阻断：`break/continue/return/disable`、多 return 的函数、带 `uvm_info` 等副作用的 task。能重构就重构，不能就对那个 process 加 `xprop_off` 属性或用配置文件排除，并记录原因。注意：随机初始化（`+vcs+initreg+random` 一类）只能缓解 X-pessimism，不能检查初始化是否正确，也查不出 X-optimism，不能拿它代替 Xprop。
- 来源：https://opentitan.org/book/doc/contributing/dv/methodology/index.html ；https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf

### 阻塞/非阻塞赋值的 8 条规则，外加"时钟不能经过 NBA"
- 规则/经验：时序逻辑和锁存器用 `<=`；组合逻辑用 `=`；同一个 always 块里不要混用两种赋值；同一个变量不要在多个 always 块里赋值；要看 NBA 更新后的值用 `$strobe`；不要用 `#0`。另外，派生时钟、门控时钟不能用 NBA 产生。
- 原因：遵守这些规则可以消除 90–100% 的 Verilog race。`#0` 只是把事件推到 inactive region，并不能消除竞争。用 NBA 产生的时钟比数据晚一个 NBA 更新：这个时钟驱动的 flop 采样时，数据已经是本拍的新值，这是 DUT 内部的 race。program block 能"掩盖"它，但掩盖不等于修复。
- 怎么用：review RTL 时 grep `#0`、时序块里的 `=`、多个 always 驱动同一信号、`always @(posedge gclk)` 中 gclk 的来源。分频时钟、门控时钟用 `assign` 或 ICG 模型产生。
- 来源：https://rfsoc.mit.edu/6S965/_static/F24/lectures/CummingsSNUG2000SJ_NBA.pdf ；https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/

### time-0 竞争：initial 和 always 的启动顺序是任意的
- 规则/经验：不要在 time 0 用阻塞赋值产生一个"边沿"让 always 块捕获（例如 `initial rst_n = 0;` 期望触发 `always @(negedge rst_n)`）。组合逻辑用 `always_comb`，不用 `always @*`。
- 原因：LRM 允许 initial 和 always 以任意顺序开始执行。如果 initial 先执行，always 还没进入等待，就会错过这个 X→0 的边沿，结果因仿真器、编译选项而异。`always_comb` 保证在 time 0 执行一次，`always @*` 要等输入变化才执行，只由常量驱动的组合输出会一直是 X。
- 怎么用：复位在 time 0 先保持无效（或用 NBA 赋值），#1 之后再拉有效。看到"只在某个仿真器上失败"或"开了优化才失败"的 time-0 现象，首先怀疑这一条。
- 来源：https://groups.google.com/g/comp.lang.verilog/c/MR1sG-w4b5g ；通用经验（IEEE 1800 中 always_comb 的 time-0 语义）

### TB 和 DUT 之间用 clocking block，不要指望 program block
- 规则/经验：driver 和 monitor 通过 clocking block（显式的 input/output skew）驱动和采样 DUT，不要直接在 `@(posedge clk)` 后用阻塞赋值驱动 DUT 信号。
- 原因：program block 只解决两种 race，而且这两种都是 DUT 内部的（时序逻辑里用了阻塞赋值、门控时钟用了 NBA），clocking block 单独就能覆盖。program block 对 TB 内部的 race 毫无帮助，也不处理门级仿真的 skew race，只会给人"TB 没有 race"的错觉。还有一个副作用：同一个 BFM task 被 program 和 module 分别调用时调度不一致，会错一拍。
- 怎么用：TB 驱动的时序统一成"clocking block 驱动、clocking block 采样"。monitor 采到的值和波形差一拍时，先检查是不是绕过了 clocking block。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/

### 仿真、综合、LEC 看到的必须是同一份设计
- 规则/经验：禁止依赖 `// synopsys full_case parallel_case` 这类注释指令（改用带仿真检查的 `unique`/`priority`）。仿真、综合、LEC 使用的 define 集合必须一致，并检查 `ifdef SYNTHESIS` 分支里的连接性。LEC 先用严格的 2-state equality 模式跑。
- 原因：full_case/parallel_case 只影响综合，不影响仿真，必然造成仿真和综合不一致，而且"总是让电路更小、更快、无锁存"是个误区。ADI 的 GLS 经验：LEC 没有使用仿真时的全部 define，`ifdef SYN` 分支漏掉了一些连接，最后在门级仿真里才发现。等价检查的默认 X 模式（2-state consistency）会把 RTL 里可达的 don't-care 差异判为等价，从而漏掉 X 相关的 bug。
- 怎么用：lint 规则禁止 full_case/parallel_case 注释和 casex；回归脚本把仿真用的 define 清单导出给综合和 LEC 对齐；要求 LEC 报告里写明使用的 X 比较模式。
- 来源：https://ftp.sigmet.vaisala.com/files/custom/vaisala/ProgrammingDocs/Verilog/CummingsSNUG1999Boston_FullParallelCase.pdf ；https://dvcon-proceedings.org/wp-content/uploads/gatelevel-simulations-continuing-value-in-functional-simulation.pdf ；https://documentation-service.arm.com/static/5ed106a8ca06a95ce53f8966

---

## 四、常见 RTL bug 模式

### valid/ready：只用 VALID && READY 判定握手，VALID 永不依赖 READY
- 规则/经验：接收端判断"事务被接受"只能用 `VALID && READY`，不能再加任何其他条件；不能接收时就把 READY 拉低。发送端的 VALID 不能依赖 READY，VALID 拉高后在握手完成前不能撤销，payload 在此期间必须保持不变。同一拍可能同时发生的多个握手（例如 AW 和 B）不能写在 else-if 链里。
- 原因：ZipCPU 认为最常见的 AXI bug 是 `if (AWVALID && AWREADY && something_else)`：对端看到 VALID&&READY 就认为事务已完成，本端却没有处理，事务就丢了。在 Cyclone-V 上，这种 bug 锁死系统，只能断电恢复。VALID 等 READY、READY 也等 VALID 就是死锁。AXI 协议违规最常见的系统级症状是"某个核看起来锁死了"。
- 怎么用：给每个 valid/ready 接口绑定这几条断言：`valid && !ready |=> valid`、`valid && !ready |=> $stable(payload)`，以及"本地接受条件 == valid && ready"（formal 可以证明 `ready |-> something_else`）。激励上一定要有随机 backpressure：READY 长时间为低、READY 先于 VALID、背靠背传输。
- 来源：https://zipcpu.com/formal/2019/04/16/axi-mistakes.html ；https://community.arm.com/support-forums/f/architectures-and-processors-forum/7288/in-axi-interface-is-the-valid-signal-of-the-master-dependent-on-the-slave-s-ready-signal ；https://docs.amd.com/r/en-US/pg059-axi-interconnect/Debugging

### CDC：RTL 仿真看不到亚稳态，多 bit 和 reconvergence 是重灾区
- 规则/经验：遇到跨时钟域信号时检查：多 bit 总线不能每 bit 各自用两级同步器；Gray 码只对每次 ±1 变化的计数器有效；快时钟域到慢时钟域的单周期脉冲会丢失（要用 toggle 或握手）；多个分别同步过来的信号在目的域重新汇合（reconvergence）时可能错拍。结构 CDC 工具的 waiver 要能追溯到具体理由。
- 原因：RTL 仿真里同步器永远是确定的 2 拍延迟，所以这些 bug 在普通仿真里**一定不会出现**。每个 bit 的亚稳态可能落在不同的拍上，多 bit 值会被采成一个从未存在过的中间值。reconvergence 可能出现在任意逻辑深度，结构检查很难穷尽，错误的约束或 waiver 还会把真问题藏起来。
- 怎么用：对复杂的 reconvergence 做带亚稳态注入（MSI/jitter injection）的仿真，在同步器输出上随机多延迟或少延迟一拍。RTL 或网表修改后重新 review CDC 约束和 waiver。测试里要覆盖两个时钟频率比的极端值（最快对最慢）。
- 来源：https://www.synopsys.com/content/synopsys/en-us/glossary/what-is-clock-domain-crossing ；https://www.scribd.com/doc/225751320/CummingsSNUG2008Boston-CDC

### RDC：同一时钟域、不同异步复位之间也会产生亚稳态，而且 CDC 工具不查
- 规则/经验：凡是源寄存器和目的寄存器由不同的异步复位控制，都按 reset domain crossing 处理，即使两者是同一个时钟。异步复位必须同步释放（reset synchronizer），否则会违反 reset recovery，各 flop 也可能在不同周期退出复位。
- 原因：源端复位异步拉起时，q1 立刻变成复位值，目的端 d2 的变化与时钟无关，可能违反 setup/hold，STA 不分析这条路径。这类 bug 随机、难复现，可能直到客户手里才暴露。只有当源寄存器在复位拉起前**持有非复位值**（通常是 1）时才会触发。同时钟域的 RDC 最危险，因为 CDC 工具完全不看它。
- 怎么用：激励要构造"源寄存器为非复位值时拉起源域复位"。用 RDC 工具跑 full-chip flat，因为大多数 RDC 出在块与块之间的连接上。写约束时小心：reset order 约束具有**传递性**（rst1→rst2、rst2→rst3 会自动推出 rst1→rst3），会把真 bug 一起过滤掉，只想排除特定路径时用 filter-path 约束。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/comprehensive-and-automated-static-tool-based-strategies-for-the-detection-and-resolution-of-reset-domain-crossings.pdf ；https://blogs.sw.siemens.com/verificationhorizons/2016/07/21/how-to-avoid-metastability-on-reset-signal-networks-aka-reset-check-is-the-new-cdc

### 在事务进行中做局部复位：结构 RDC 干净不代表功能正确
- 规则/经验：验证计划里必须有 reset sweep：在活跃流量期间，按随机时刻、随机组合对 initiator 域或 target 域做局部复位，检查是否挂死、丢事务、产生虚假写、状态位置错。复位后再跑一轮正常流量，检查有没有残留状态（outstanding 计数、credit、FIFO 指针、未清的 pending 位）。
- 原因：即使结构 RDC 检查全部通过，只要 initiator 或 target 在事务完成前被复位，事务仍可能丢失或损坏，这是功能问题，静态工具查不到。NXP 的例子：debugger 在 target 处于复位时发起访问，导致死锁或协议违规；initiator 被复位而 target 仍在工作，被中途截断的总线事务写坏了控制逻辑。
- 怎么用：复位注入点要覆盖地址相、数据相、响应相，以及 burst 中间。scoreboard 要支持"复位丢弃"语义：在复位边界上清空或标记 outstanding 事务，而不是报 mismatch。如果设计有 bus quiesce/drain 机制，要验证它的超时和 override 路径。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/1084.pdf

### FIFO 和计数器的边界：同拍事件、回绕、阈值差一
- 规则/经验：每个 FIFO 必测：满时同拍 push+pop（合法）、空时同拍 push+pop（fall-through 设计尤其要测）、满时单独 push、空时单独 pop（应该被阻止或报错）、指针回绕点、almost_full/almost_empty 阈值的前后各一个值、深度不是 2^N 时的指针回绕。每个计数器、超时器必测：溢出或饱和的前后一拍。
- 原因：这类 bug 集中在少数几个周期，随机激励很难恰好命中。常见错误：计数器位宽是 log2(depth)，少了 1 位，满和空无法区分；阈值比较用了 `>` 而不是 `>=`；同拍 push+pop 时计数器同时加 1 和减 1 的代码路径写错。宽计数器（32 位的 timeout、统计计数）在正常仿真长度内永远不会溢出。
- 怎么用：FIFO 写占用量断言（`count <= DEPTH`、`!(push && full && !pop)`），并对"满/空时同拍 push+pop"写 cover。计数器通过 backdoor/force 或参数化的测试模式预置到 `MAX-2`，再跑几拍跨过溢出点。
- 来源：https://verificationacademy.com/forums/t/corner-cases-detection/37014 ；https://people.cs.pitt.edu/~don/coe1502/Reference/ovl_docs/html/assert_fifo_index.html ；通用经验

### 仲裁器：给每个 requester 写有界活性断言，专门构造饥饿压力
- 规则/经验：对每个 requester 写 `req[i] && !gnt[i] |-> ##[1:N] gnt[i]` 这类有界活性断言（N 从 spec 的最坏延迟推出），并检查 round-robin 的公平性：刚被授权的 requester 在其他人得到授权之前不能再次被授权。激励里要有"所有 requester 同时持续请求"和"高优先级持续请求"的场景。
- 原因：饥饿和死锁只在持续竞争下出现，普通随机流量下请求率不高，几乎不会暴露。Intel 在 DVCon India 2024 报告，用"每个 client 请求后必然得到进展"一类的 formal 检查，在加权 round-robin 仲裁器上发现了约 50 个关键 bug，其中包括例化层面的 bug。
- 怎么用：断言按 requester 用 generate 复制；仿真时把 N 设为 spec 上界，formal 里改成证明有界活性。同时 cover"最坏等待周期数"，用来确认压力场景确实构造出来了。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/2C1-DVCon_India_2024_Final_Paper_6747.pdf ；https://community.cadence.com/cadence_technology_forums/f/functional-verification/8558/psl-fairness-assertions

### 逃逸到硅的 bug 主要来自并发：显式构造"同拍多事件"
- 规则/经验：验证计划里列出所有可能在同一拍或同一窗口内发生的事件对（请求+flush、写+同地址读、中断+异常、复位+事务、配置修改+流量、push+pop+clear），为每一对写 cover 并定向构造。不要指望随机激励自然撞上。
- 原因：Oski 分类公开的芯片勘误后发现，大多数逃逸 bug 与并行性有关。人对并发的推理能力弱，针对并发的 directed test 和覆盖模型往往无效，伪随机也很难恰好命中精确的时序组合。逃逸的 bug 常常是 100% 覆盖率下的"漏网之鱼"。
- 怎么用：读 RTL 时找"两个 if 分支同时为真"的情况（例如 set 和 clear 同拍、else-if 优先级），每个都问一句：spec 说哪个赢？对小而关键的块（仲裁、死锁相关）上 formal。
- 来源：https://semiengineering.com/when-bugs-escape ；https://semiengineering.com/bug-escapes-and-the-definition-of-done

### 低功耗：UPF 2.0 默认断电、initial 块不重跑、retention 时序、"该断电的域没断电"
- 规则/经验：power-aware 仿真出现大面积 X 时，依次检查：(1) 从 UPF 1.0 迁到 2.0 后，supply 默认是 OFF，没有显式 supply_on 的域全部处于 CORRUPT；(2) 靠 initial 块初始化的寄存器和 ROM（`$readmemh`），掉电再上电后不会重新执行，会一直是 X；(3) retention 顺序必须是 save → 断电 → 上电 → restore；(4) isolation 使能是否在断电期间有效，isolation cell 自身的电源是否也被断掉了。反过来，某个域"从来没出现过 corruption"也是 bug：可能被放进了不可切换的域，或者被 DONT_TOUCH/排除掉了。
- 原因：这些问题在普通 RTL 仿真里都不存在，只在 power-aware 仿真或硅上出现。只断言"上电后正常工作"而不检查"断电期间确实 corrupt"，等于没有验证关断。
- 怎么用：在每个跨电源域的输出上加 isolation 检查断言，例如 `assert((src==ON)||(sink==OFF)||(op!=='x))`；关注仿真器的电源状态消息，确认目标域确实 powered down；对 power state 的合法和非法迁移做覆盖。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/debug-challenges-in-low-power-design-and-verification.pdf

### 时钟门控：手写的 latch+AND 门控在网表里会产生 hold race
- 规则/经验：RTL 里的时钟门控必须用工艺库的 ICG cell 或者它的行为模型，不要手写 latch+AND，更不要直接写 `assign gclk = clk & en;`。门控使能的时序（必须在时钟低电平期间稳定）要在 STA 里开启 clock gating check。
- 原因：一个开源 MSP430 的案例：手写的 latch+AND 门控产生的门控时钟偏晚，在网表仿真中出现 hold race，结果错误；换成有特性化数据的 ICG cell 后就通过了。没有 latch 时，使能上的毛刺会直接变成时钟毛刺。
- 怎么用：review RTL 时 grep 时钟路径上的 `&`、`|` 和 latch；GLS 用带 SDF 的时序仿真覆盖门控开关的切换时刻；在 CDC/lint 里检查门控使能的来源时钟域。
- 来源：https://arxiv.org/pdf/2608.30954 ；https://blogs.sw.siemens.com/verificationhorizons/2009/05/07/programblocks/

---

## 五、回归管理

### 回归分三层：sanity 拦提交，nightly 要求 100% 通过，跑不完的放 weekly
- 规则/经验：sanity 层只放少量能覆盖主数据通路的简单测试：打开全部 checker，不做激进随机，编译和运行都要快。每种编译配置至少一个 sanity 测试，设计和验证人员提交前都必须跑。nightly 层：所有 constrained-random 测试各跑大量随机 seed（OpenTitan 定为 100 个），合并覆盖率，挂到 testplan dashboard 上。nightly 一晚上跑不完，就拆出 weekly。
- 原因：bug 发现得越早越容易定位（可以直接回滚那次提交），也能避免多人重复调试同一个问题。OpenTitan 把"nightly 持续 100% 通过"作为宣布验证完成的关键条件。sanity 里不开全部 checker，就拦不住"编译能过、行为已坏"的提交。
- 怎么用：sanity 的触发条件包括设计/TB 文件改动、运行时输入（内存初始化文件、固件、测试向量）改动、编译和运行脚本改动，频率是每次提交或每 1–4 小时一次。定期对仿真做 profiling，慢测试多半是编码风格造成的。
- 来源：https://www.synopsys.com/blogs/chip-design/verification-viewpoints-shift-left-sanity-testing.html ；https://opentitan.org/book/doc/contributing/dv/methodology/index.html

### 失败去重：同一个 checker 报错不等于同一个 bug
- 规则/经验：生成失败签名时，用"第一个错误的 ID + 归一化后的消息"（去掉时间戳、地址、数据值、实例编号），再加上下文（失败前的 FSM 状态迁移、当时活跃的事务类型、报错实例的层次）。每个签名桶至少挑 2 个不同 seed 看过之后，才能认定它们是同一个 bug。
- 原因：一个 checker 可能抓到多个不同的 bug，只按错误消息分桶会把不同 bug 合在一起，导致"修了一个、以为全修了"。反过来，一个 bug 也可能因为激励不同，从不同路径传播，被不同 checker 抓到。单靠错误消息的签名信息太少。业界估计 debug 可能占到验证时间的 50%，分错桶的代价还包括 bug 在工程师之间来回转手。
- 怎么用：回归报告按签名聚合，列出数量、首次出现日期、相关提交。修复一个 bug 后，同一个桶里所有 seed 都要重跑确认，不能只跑一个代表。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/failure-triage-the-neglected-debugging-problem.pdf

### Bug 曲线和 sign-off：覆盖率 100% 不是完成的定义
- 规则/经验：sign-off 同时看几项：覆盖率（含 exclusion review）、nightly 通过率、每周新增 bug 数趋于平缓，以及最近一段时间的大量随机周期中没有发现新 bug。只要 bug 曲线还没变平，覆盖率再高也不签。
- 原因：导致 re-spin 的芯片中，很多都满足了"功能覆盖率和代码覆盖率都是 100%"这个通行的完成标准，覆盖率只能说明测了什么，不能说明 checker 抓得住什么。逻辑和功能缺陷一直是 re-spin 的首要原因，spec 变更或不完整也反复出现。一个历史参照：Motorola 当年的 tapeout 标准之一是"运行 400 亿随机周期没有发现 bug，并且观察到 bug 率持续下降"。
- 怎么用：每周统计新增 bug 数，按模块和根因分类（RTL/TB/spec），同时记录发现 bug 的手段（随机、directed、断言、formal、GLS）。如果某个模块新增 bug 突然变多，先回头查它的 vPlan 是不是漏了特性。coverage exclusion 必须由设计签字，RTL 改动后要重新 review。
- 来源：https://semiengineering.com/bug-escapes-and-the-definition-of-done ；https://www.cerc.utexas.edu/~jaa/talks/ifip.7/index-8.html ；https://blogs.sw.siemens.com/verificationhorizons/2016/12/02/part-12-the-2016-wilson-research-group-functional-verification-study/ ；https://opentitan.org/book/doc/contributing/dv/methodology/index.html

---

## 六、门级仿真（GLS）

### GLS 的价值在于找 RTL、STA、LEC 都看不到的问题，要主动加检查去找 bug
- 规则/经验：GLS 不只是"把 RTL 测试再跑一遍"，还要加针对性检查：同步器输入的毛刺检查；同步器漏采时注入随机输出；悲观的 reset recovery 检查；对设计声称"不需要复位"的 flop 做随机初始化；宏单元（memory、第三方 IP）输入的毛刺和 timing check；RTL 与 GLS 的逐周期比对。
- 原因：ADI 列出的 GLS 独有发现包括：非复位 flop 上电值为 0 或 1 时行为不同（RTL 仿真里被掩盖）；错误或缺失的 multicycle/false path 约束；不同复位域接口 flop 的时序（STA 默认不查）；宏单元输入的组合毛刺；同步器输入前的组合逻辑导致误采；复位毛刺；复位与 D 同时变化造成的非确定行为；库文件和功能预期不符。
- 怎么用：GLS 测试集选"功能上已经稳定的"测试。TB 里引用内部信号（tap）的 checker 在网表中可能被优化掉或改名，要提前做 tap 保留或改名映射。同步器第一级 flop 通常要关掉 timing check，否则会产生 X 污染；关掉之后要用上面的毛刺检查和随机注入替代，不能只关不补。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/gatelevel-simulations-continuing-value-in-functional-simulation.pdf

### GLS 里的 X 先判断是真是假，再判断 SDF 是否真的反标上了
- 规则/经验：GLS 出现 X 时，先判断是 X-pessimism（例如 mux 的 sel 为 X 而两个输入都是 1，结果仍为 X），还是 RTL X-optimism 掩盖的真 bug。GLS 和 RTL 结果不一致时，先确认 SDF 确实反标上了（检查日志里的 annotation 统计和 warning），再去怀疑设计。
- 原因：网表仿真会产生硬件里并不存在的 X（reconvergent 的 X 失去了相关性）；RTL 则会把 X 吃掉。两边都有失真，所以 RTL/GLS 的差异中哪些是真问题，要逐个判断。SDF 没反标（`$sdf_annotate` 没被调用，或者多维端口导致反标失败）的 GLS，等于零延迟仿真，结论没有意义。日志里"timing check cancelled"一类消息通常是无害的。
- 怎么用：先跑零延迟或 unit-delay 网表排除功能问题，再跑带 SDF 的时序仿真；unit delay 可能引出不存在的问题，不要在上面耗太多时间。对 X-pessimism 的 X 找到源头的寄存器，用初始化或局部修改消除，不要全局关掉 X。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/x-propagation-woes-masking-bugs-at-rtl-and-unnecessary-debug-at-the-netlist.pdf ；https://community.cadence.com/cadence_technology_forums/f/functional-verification/26304/gate-level-sim---sdf-annotation-debug ；https://community.intel.com/t5/Intel-Quartus-Prime-Software/Gate-Level-Simulation-Accuracy/m-p/14554

---

## 七、与设计工程师协作

### bug report 要让设计一次就能复现、一次就能定位
- 规则/经验：一份 bug report 必须包含：测试名、seed、**完整的复现命令行**、代码版本或 tag；spec 章节号；expected vs actual（具体数值）；第一个错误的时间点和关键信号列表（附注释过的波形或信号清单）；最小复现用例；你的初步诊断（怀疑的模块或条件）。关闭时补上根因、修改的文件、修复所在的变更号，并写明复测结果：原 seed 通过，加上 N 个新 seed 通过。
- 原因："总线有时候会变 X"这种模糊报告会让修复时间成倍增加，而且问题容易在设计和验证之间来回转手。没有命令行和代码版本，设计在自己的工作区里往往复现不出来（再加上随机稳定性问题，可能完全变成另一个场景）。
- 怎么用：按固定模板写。把触发条件写成可以检查的形式（cover 点或断言名），方便复测时确认场景确实被再次触发（见"修复后原 seed 通过不等于修好了"）。
- 来源：https://semiwiki.com/forum/threads/communicating-bugs-or-buggy-communication.1958 ；https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html

### 每个失败都是"设计与某个模型不一致"：先裁定谁错，spec 歧义要升级，不能偷偷迁就
- 规则/经验：分诊结论只有三种：RTL 错、TB/模型错、spec 有歧义或缺失。属于第三种时，写下两种解读及其后果，请设计和架构给出**书面**答复，并更新 spec 或 vPlan。不能为了让测试通过，私自把参考模型改成 DUT 的行为。
- 原因：验证工程师对 spec 的理解可能和设计的意图不同，把模型改成 DUT 的行为，等于用 DUT 验证 DUT。spec 变更或不完整是 re-spin 的常见原因之一。formal 里很多 vacuous 结果，根源也是"属性按 spec 写、DUT 按另一种理解实现"。
- 怎么用：分诊记录里给每个失败打上 RTL/TB/SPEC 标签并统计。SPEC 类问题单独建跟踪项，关闭条件是 spec 文档更新，不是测试通过。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2016/12/02/part-12-the-2016-wilson-research-group-functional-verification-study/ ；https://blogs.sw.siemens.com/verificationhorizons/2017/12/06/formal-tech-tip-what-are-vacuous-proofs-why-they-are-bad-and-how-to-fix-them/ ；通用经验
