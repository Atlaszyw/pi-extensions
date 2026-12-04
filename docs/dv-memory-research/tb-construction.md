# UVM 测试平台构造与架构经验（记忆库条目）

> 总览：本文件收录资深 DV 工程师在 UVM TB 构造上的“踩坑型”经验，共 40 条，按子主题分组：
> A. 组件分层 / agent 与接口设计（含 active/passive、vertical reuse、参数化接口）；B. config_db 与 config object；C. factory；
> D. TLM 与 driver-sequencer 握手；E. clocking block、竞争与多时钟；F. scoreboard / 参考模型；G. 寄存器模型 RAL；
> H. objection / end-of-test / timeout；I. 中途 reset 与 phase jump；J. 仿真性能；K. 虚拟序列的组织方式。
> 来源以 DVCon 论文（Verilab / Doulos / Mentor-Siemens / Xilinx 等）、Verification Academy、厂商博客为主；无外部出处的标注“通用经验”。

---

## A. 组件分层、agent 与接口设计

### Scoreboard 只吃 monitor 的事务，绝不吃 driver/sequence 的 item
- 规则/经验：scoreboard、参考模型、功能覆盖的所有输入都必须来自 monitor 解码的引脚活动；禁止把 sequence item 或 driver 手里的请求直接送进 scoreboard。
- 原因：Verilab 统计这是 block 级环境中“最常见、也最难事后修复”的架构缺陷。到了子系统/SoC 级，agent 变 passive，driver/sequencer 根本不存在，scoreboard 就断了输入；而且“请求发了什么”不等于“线上实际发生了什么”，拿请求做比较会漏掉 driver 自身的 bug。
- 怎么用：评审 env 的 connect_phase 时，任何 `drv.xxx_port.connect(sb...)`、`seq` 里直接调用 `sb.write()` 都算红线。哪怕“monitor 还没写好”，也宁可先写一个简化 monitor。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf

### Monitor 每笔事务都 new 一个对象；订阅者不得修改收到的对象
- 规则/经验：monitor 里每识别出一笔事务就 `type_id::create` 一个新对象再 `ap.write(t)`；任何订阅者如果要改字段，必须先 `clone()` 再改。参考模型往外 write 的预测事务同样要遵守。
- 原因：`write()` 只传句柄。monitor 复用同一个对象时，scoreboard 队列里存的全是同一个句柄，所有表项都会变成“最后一笔”（论坛常见症状：analysis fifo 里只剩最新事务）。一个 analysis port 带多个订阅者时，一个订阅者改了对象，其他订阅者都会看到改动。
- 怎么用：scoreboard 里出现“所有期望值都一样”“比对莫名其妙地自己通过/失败”时，先查 monitor 和 model 是否复用了对象。
- 来源：https://verificationacademy.com/forums/t/analysis-tlm-fifo-only-gets-latest-trans/36271 ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf （附录 monitor 示例）

### 检查、覆盖、配置更新和关键日志一律放在被动组件里
- 规则/经验：协议检查、超时检查、功能覆盖、协议配置字段的动态更新、关键的 info 消息都放在 monitor、interface 里的 SVA 或 scoreboard 中。driver 为了自身恢复可以做检查，但同样的检查必须在 monitor 里再实现一份。
- 原因：passive 复用时 driver、sequence 都不存在，写在 driver 里的 timeout/错误消息、写在 sequence 里的配置更新会全部失效。覆盖也应该统计“实际发生了什么”，而不是“请求了什么”。
- 怎么用：monitor 可以读 active/passive 标志，但只能用它决定消息严重度。例如 block 级的错误注入在 active 下报 warning，passive（SoC 级）下升级为 error，因为这时非法输入说明上游 RTL 有 bug。SVA 协议检查写在 interface 里，interface 在 passive 时也会实例化，检查照常生效。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf

### Passive 要做到整个 env 级，不能只做到 agent 级
- 规则/经验：active/passive 开关必须一路贯穿到最外层 block env。passive 时不构造 driver/sequencer，也不连接它们的 TLM 端口、不给它们赋句柄。整套 block 环境（agents、scoreboard、model、覆盖）要封装进一个 env，并只暴露一个 env config object。
- 原因：常见情况是 agent 支持 passive，但外层 env 在 connect_phase 里无条件连接 `agt.sqr`，到了 SoC 级就 null 句柄崩溃。如果拓扑是在 base test 里拼起来的，就根本无法复用，因为 test 不会被移植到顶层。
- 怎么用：每个 env 的 build/connect 里凡是碰 sequencer、driver 的地方都包上 `if (cfg.is_active == UVM_ACTIVE)`。写好 block env 后，立刻用全 passive 配置跑一个 smoke test（DUT 由别的激励源驱动），验证它能独立工作。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf ；https://dvcon-proceedings.org/wp-content/uploads/slaying-the-uvm-reuse-dragon-issues-and-strategies-for-achieving-uvm-reuse.pdf

### 按协议选 monitor 的抽象层级：必要时发 phase 级事务
- 规则/经验：对 AXI 这类多通道、可重叠的协议，monitor 除了发“完整事务”，还要能在关键阶段（地址握手、每个数据 beat、响应）发 phase 级事务给 scoreboard。
- 原因：只在事务完成后才发的 monitor 会丢掉时间点信息。例如写数据只写了一半时，一个重叠的 READ 读到部分新数据，这种行为用“完整事务”模型无法建模，scoreboard 只能误报或漏报。
- 怎么用：设计 monitor 时先问一句“scoreboard 是否需要在事务中途做判断”。需要的话，给 monitor 加一个 phase 级 analysis port，与完整事务端口并存。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/monitors-monitors-everywhere-who-is-monitoring-the-monitors.pdf

### 接口拆成“纯信号 interface + driver BFM + monitor BFM”，顶层用 bind/assign 接内部信号
- 规则/经验：把 DUT 接口拆成三部分：只有 wire 的 signal interface，含 clocking block 输出的 driver BFM，只采样的 monitor BFM。passive 时只实例化 monitor BFM。到了上层，signal interface 用 `bind` 或分层 `assign` 接到 DUT 内部总线上。
- 原因：block 级由 clocking block 驱动的输入，到了顶层会变成另一个 RTL 块的输出，形成多驱动，编译器会直接报错（例如 “Illegal combination of driver and output clockvar”）。如果靠 `ifndef` 去删 clocking block 的 output 来规避，就要在代码里散布宏开关。
- 怎么用：写新 agent 时就按三段式写 interface。若要接管已有的单体 interface，至少把 clocking block 的 output 声明放进 driver 专用的 interface 里。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/slaying-the-uvm-reuse-dragon-issues-and-strategies-for-achieving-uvm-reuse.pdf ；https://dvcon-proceedings.org/wp-content/uploads/1B1-DVConIndia2025_Final_Paper_3272.pdf

### Package 作用域内的所有名字都加 VC 前缀，包括 enum 字面量
- 规则/经验：class、typedef、常量、宏，以及 enum 字面量，一律加上组件名前缀，例如 `AXI_IDLE`、`axi_cfg_t`、`` `AXI_ADDR_W``。不要写 `` `BUS_WIDTH``、`IDLE` 这种通用名。
- 原因：block 级只 import 一两个 package，不会出问题。到了 SoC 级几十个 package 用 `import *` 导进同一作用域，同名的 enum 字面量即使类型名不同也会冲突，宏更是全局的。
- 怎么用：代码评审时 grep package 里的 enum 字面量和 `` `define``，没有前缀的一律打回。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf

### 参数化 DUT 接口：TB 侧用“最大宽度”接口，lane 数组 vif 用声明时调用的函数初始化
- 规则/经验：不要把 `virtual intf #(W)` 传进 class 世界。优先采用 maximal-footprint 做法：interface 按最大宽度声明，运行时做掩码或扩展。对于参数化 lane 数这种情况，在外层参数化 interface 里放一个无参 lane interface 数组，vif 数组通过**声明初始化里调用函数**的方式填充，不要用 generate 循环里的 `initial` 去填。
- 原因：参数化 vif 会让 agent、driver、sequence 全部被迫参数化，参数一路扩散到整个 TB。generate 里的 `initial` 与 tb_top 中 `config_db::set` + `run_test` 所在的 `initial` 执行顺序不确定，可能把 null 的 vif 放进 config_db。声明初始化则保证先于所有 initial 执行。
- 怎么用：遇到 “vif is null” 而且只在部分仿真器或部分种子上出现时，优先怀疑时间 0 的 initial 竞争。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/slicing-through-the-uvms-red-tape-a-frustrated-users-survival-guide.pdf

---

## B. config_db 与配置对象

### 配置打包成 config object，每个组件只 get 一次句柄；严禁散值和 `"*"` 作用域
- 规则/经验：agent/env 的所有配置项（is_active、地址、开关、vif、子 config 句柄）都放进 `uvm_object` 派生的 config 类，字段声明为 `rand`。每个组件在 build_phase 里只 get 一次 config 句柄，之后直接读对象字段，不要把字段再拷成局部变量。
- 原因：config_db 按字符串查找，含通配符时走正则匹配。真实案例：某设计公司集成多个 block TB 时用 `set(null, "*", "memory_size", ...)` 下发散值，build_phase 耗时 24 小时 CPU 而 run 不到 1 小时；改成 config object 后 build 降到 1 分钟以内。读对象字段比 DB 访问快几百倍。字段拷成局部变量后，数据存在两处，就会出现不同步的 bug。
- 怎么用：发现 build/elaboration 异常慢时，先 profile config_db。全局共享的数据（如 regmodel 句柄）放进一个 global config 对象，由 env config 引用它。另外，直接从 uvm_component 派生的类可以不调用 `super.build_phase()`，以跳过 `apply_config_settings()` 的开销（前提是不依赖 field macro 自动配置）。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2020/05/07/uvm-configuration-db-guidelines/ ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

### config_db 只用于“tb_top → 最顶层需要它的组件”，往下由父组件直接赋句柄
- 规则/经验：tb_top 往 config_db 里 set vif 和顶层 config，由 test/env 取用。env→agent→driver/monitor 这几层由父组件在 create 之后、子组件 build 之前直接赋句柄。子组件保留“如果 config_db 里有特定覆盖就用它”的出口。
- 原因：build 是自顶向下执行的，父组件在 create 子组件之后赋值，子组件 build 时就能读到。这样不需要带通配符的路径，拼写错误会在编译期暴露，config_db 里的路径或字段名写错则是静默失败。
- 怎么用：
  ```systemverilog
  // agent::build_phase
  if (cfg == null && !uvm_config_db#(my_cfg)::get(this, "", "cfg", cfg))
    `uvm_fatal("NOCFG", "agent cfg not provided")
  mon = my_mon::type_id::create("mon", this);  mon.cfg = cfg;
  if (cfg.is_active == UVM_ACTIVE) begin
    drv = my_drv::type_id::create("drv", this); drv.cfg = cfg;
  end
  // monitor/driver::build_phase：可选的例外覆盖（比如给 driver 单独的错误注入 cfg）
  if (uvm_config_db#(my_cfg)::get(this, "", "cfg", cfg)) `uvm_info("CFG_OVR", "cfg overridden", UVM_MEDIUM)
  if (cfg == null) `uvm_fatal("NOCFG", "")
  ```
- 来源：https://dvcon-proceedings.org/wp-content/uploads/slicing-through-the-uvms-red-tape-a-frustrated-users-survival-guide.pdf ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

### config_db 的作用域、优先级与 context 参数陷阱
- 规则/经验：在组件内部 set/get 时，第一个参数一律传 `this`。只有在 module（tb_top）里、`run_test` 之前 set 时才传 `null`。通配符只放在路径末尾（如 `"agt*"`），绝不用前导 `"*"`。
- 原因：(1) 在组件内部用 `set(null, "*.m_seqr", ...)`，等同于从 module 设置，会插到优先级队列最前面，压过所有其他 set。(2) build 阶段的规则是“离根近的 set 赢”，但 build 之后的规则变成“最后一次 set 赢”。(3) `get(null, "*.m_seqr", ...)` 带通配符的查找实际上不工作，必须先用 `uvm_top.find()` 找到组件，再用其全名去 get。(4) 前导通配符会大幅增加匹配和正则开销。
- 怎么用：出现“明明 set 了却拿到别的值”时，用 `+UVM_CONFIG_DB_TRACE` 看所有 set/get 的调用顺序和 context。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ；https://blogs.sw.siemens.com/verificationhorizons/2020/05/07/uvm-configuration-db-guidelines/

### get vif/config 失败直接 `uvm_fatal`；randomize 和 `$cast` 的返回值必须用 if 检查，不能放进 assert
- 规则/经验：`config_db::get` 取 vif/config 失败时报 `uvm_fatal`，不要只报 `uvm_error`。`randomize()` 和 `$cast()` 的返回值用 `if (!...) `uvm_fatal` 检查。不要写成 `assert(obj.randomize())`。
- 原因：只报 error 时仿真会继续，之后在 null 句柄处崩溃，离根因又远了一层。约束冲突时 randomize 默认不打印任何东西，变量保持旧值，结果就是一直在发同一笔事务。如果把 randomize 放在 assert 里，一旦有人为了“提速”关掉断言，randomize 就根本不会被调用，这是一种静默致命的 bug。
- 怎么用：把这几条写进 lint 规则或代码评审清单，回归时打开仿真器的“randomize 失败即停”开关。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

### run 阶段不要反复 get config；sequence 里取配置用 sequencer 作 context
- 规则/经验：config_db 的 set/get 只在 build 阶段用。运行时需要感知配置变化，就让各组件共享同一个 config 对象句柄（改字段立即可见，必要时在对象里放一个 `uvm_event` 通知），不要在时钟循环里 get。sequence 中如果要 get，context 用 `get_sequencer()`（或 `m_sequencer`），不要用 null。
- 原因：config_db 访问代价高，放进时钟循环会显著拖慢仿真。sequence 不在组件层次里，用 null 作 context 会碰到前一条说的通配符和优先级陷阱。
- 怎么用：`uvm_config_db#(T)::get(get_sequencer(), "", "knob", v)`。确实需要监听 DB 变更时，用 `wait_modified()`，并放在单独 fork 出来的线程里。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ；https://blogs.sw.siemens.com/verificationhorizons/2016/10/07/debugging-my-uvm-factory-and-uvm-config/

---

## C. Factory

### Override 必须在 create 之前设好；参数化类的 override 会静默失效
- 规则/经验：所有希望能被替换的对象都用 `type_id::create`。override 要在被替换对象 create 之前设置：组件的 override 放在 test 的 build_phase 里、create env 之前；sequence item 的 override 可以放到 end_of_elaboration 或 start_of_simulation。参数化类的 override 要对**完全相同的特化类型**调用 `get_type()`，并在 run 开始时自检实际创建出的类型。
- 原因：直接 `new()` 会绕过 factory 的查找。override 设得晚了不报错，只是不生效。参数化类用 `uvm_component_param_utils` 注册时没有字符串名，`factory.print()` 显示 `<unknown>`。类型对不上时（例如参数声明成 `#(UINT32 BITWIDTH)` 与 `#(BITWIDTH)`），override 不匹配，UVM 不报任何错，直接回退到基类，最终表现是覆盖率缺口或流量密度不对。
- 怎么用：怀疑 override 没生效时，在 end_of_elaboration 里调用 `uvm_top.print_topology()` 并打印关键对象的 `$typename`。`uvm_sequencer`、TLM fifo、`uvm_reg_predictor` 这类永远不会被扩展的类，直接 new 也可以。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2016/10/07/debugging-my-uvm-factory-and-uvm-config/ ；https://verificationacademy.com/forums/uvm/why-settypeoverride-always-called-after-super.build ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

---

## D. TLM 与 driver–sequencer 握手

### analysis `write()` 是零时间函数：里面只缓存不等待，多路输入用 imp_decl，并处理同拍乱序
- 规则/经验：scoreboard 的 `write_xxx()` 里只做入队或简单比较，绝不等待时间。需要等待或配对的逻辑放进 run_phase 线程，从 `uvm_tlm_analysis_fifo` 或内部队列取数据。同一类型的多路输入用 `` `uvm_analysis_imp_decl(_exp)`` / `(_act)`` 区分。
- 原因：`write()` 是 function，monitor 不会因为下游等待而停下，DUT 也不会停。不同 monitor 在同一时间步调用 write 的先后顺序不确定，“actual 比 expected 先到”在同拍时完全可能发生。`uvm_tlm_analysis_fifo` 是无界的，没人 get 就会一直涨内存。
- 怎么用：配对逻辑要对称，哪一侧先到都存起来等另一侧，不要假设 expected 一定先到。每个 analysis fifo 都要有消费者，并在 check_phase 检查 fifo 和队列是否为空。
- 来源：https://verificationacademy.com/forums/uvm/uvmanalysisimpdecl-write-function-ordering ；https://github.com/lowRISC/style-guides/issues/82 ；https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf

### Driver 回 response 就必须有人收；rsp 必须 `set_id_info`
- 规则/经验：driver 若用 `item_done(rsp)` 或 `put_response(rsp)` 回送响应，sequence 必须对应调用 `get_response()`，或者启用 `use_response_handler`。回送前必须调用 `rsp.set_id_info(req)`。流水线协议用 `get()` + 稍后 `put_response()`，或者 `item_done()` 不带 rsp。
- 原因：sequence 的响应队列默认深度为 8，没人取就报 “Response queue overflow, response is dropped”（RAL adapter 场景尤其常见，因为 adapter 并不取响应）。没有 id 信息的 rsp 无法路由回发起的 sequence，`get_response` 永远阻塞，表现为挂死。
- 怎么用：看到 response overflow 时，先看 driver 是否回了 rsp 而上层根本不收。RAL 场景下若总线不需要回送响应，就让 driver 不回，adapter 设 `provides_responses = 0`。
- 来源：https://forums.accellera.org/topic/338-seq_item_portput_responsersp/ ；https://verificationacademy.com/forums/uvm/getresponse-uvm-ral

---

## E. Clocking block、竞争与多时钟

### Clocking block 的四条铁律
- 规则/经验：(1) driver 只通过 `vif.cb.sig <= val` 驱动，同步点只用 `@(vif.cb)`，不要混用 `@(posedge vif.clk)`。(2) 输入用 `#1step` 采样，读到的是时钟沿之前的值。(3) 同一时间步不要对同一个 clockvar（或重叠的位段）驱动两次。(4) class 里的周期延迟写成 `repeat(n) @(vif.cb);`。
- 原因：clocking block 在处理时钟事件时先更新采样值，再触发自己的事件 `@(cb)`。如果等的是 raw 的 `@(posedge clk)`，进程可能在采样值更新之前就被唤醒，读到上一拍的值。这个竞争依赖仿真器调度，换工具或换版本就会冒出来。驱动之后立刻读 cb 的输入，拿到的仍然是上次采样值，而不是刚刚驱动的值。重复驱动会产生运行时错误或 X。
- 怎么用：driver 和 monitor 各用自己的 clocking block（monitor 的 cb 只声明 input）。出现“只在某些仿真器上差一拍”的问题时，第一时间 grep 有没有 `@(posedge vif.clk)` 与 `vif.cb.*` 混用。
- 来源：https://www.doulos.com/knowhow/systemverilog/systemverilog-tutorials/systemverilog-clocking-tutorial/ ；https://verificationacademy.com/forums/t/race-condition-beween-testbench-and-dut/32114

### 多时钟域：每个时钟域各用独立的 clocking block 或 agent，跨域检查不依赖同时间步的先后顺序
- 规则/经验：每个时钟域使用自己的 interface/clocking block 和 agent，monitor 发出的事务带上时间戳或周期号。跨时钟域的 scoreboard 按事务配对，并且只检查“最终到达 + 延迟窗口”，不按拍逐周期对齐。
- 原因：LRM 明确指出，即使使用了 clocking block 和 input skew，也只解决了单个 clocking block 内部的竞争；多个时钟同时或重叠时，哪个时钟先处理是任意的，仍然是竞争来源。逐拍对齐的跨域检查在时钟比例或相位变化时会大量误报。
- 怎么用：频率或相位可配置的 TB 至少要跑一组“两时钟沿完全重合”的配置，用来暴露同时间步的排序依赖。时钟和复位本身也做成独立的 agent，方便随机化时钟比例。
- 来源：https://verificationacademy.com/forums/t/race-conditions-and-clocking-block/30387 ；通用经验

---

## F. Scoreboard 与参考模型

### Scoreboard 只建模判定 pass/fail 所必需的内容
- 规则/经验：参考模型的精度以 spec 的可判定性为上限，不去复刻 DUT 的微架构细节（例如精确到拍的仲裁、内部缓冲）。只有存在明确规格的行为才做精确预测。
- 原因：Mentor 的经验是，bring-up 高峰期发现的“bug”里有很大比例是 scoreboard 自己的 bug。过度精确的预测让 checker 变得脆弱，每改一次 RTL 微架构就要修一次模型，原作者离开后无人能维护。
- 怎么用：写模型前逐条对照 vPlan，问“这个细节不建模会漏掉哪条检查”。答不上来就不建。性能类指标（吞吐、延迟、丢包率）在 scoreboard 里统计后对照阈值检查，不做逐笔预测。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf

### 仲裁或重排行为只有两种合法策略：精确建模，或放宽成“集合匹配 + 公平性度量”
- 规则/经验：对 N→1 仲裁、存储控制器重排这类行为，要么完整建模并精确预测下一笔，要么把所有“可能正确”的输出都放进待匹配集合，按任意顺序核销，同时把仲裁公平性、每通道延迟当作性能指标来测。不要做一半精确、一半放宽的混合方案。
- 原因：半精确模型兼有两种做法的缺点，在 bring-up 时会陷入“每发现一个差异就给模型打一个补丁”的僵局。仲裁的具体优先级规则更适合交给 formal 或 SVA 验证。
- 怎么用：在 TB 架构文档里，对每条输出路径写明匹配策略（in-order、按 key 乱序、集合匹配），以及放宽检查之后由谁来补上那部分检查。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf

### 不要假设一进一出；用 carrier 对象给期望值附带元数据
- 规则/经验：一开始就按“一个输入可能对应多个输出、多个输入可能聚合成一个输出”来设计数据结构。期望表项用 carrier/wrapper 对象包住原始事务，并附带来源通道号、入队时间、截止时间、“可宽恕”标记等元数据。
- 原因：实际 DUT 普遍存在聚合和拆分（burst、分包、交织），按一对一写出来的 scoreboard 后期只能靠补丁维持。第三方 VIP 的事务类不能加字段，wrapper 是唯一干净的扩展方式。
- 怎么用：把地址/偏移映射这类计算写成事务类的 helper 方法，driver、monitor、scoreboard 共用，避免三处各算一遍。注意 carrier 里必须存事务的拷贝，并在核销后释放，否则会内存泄漏。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf

### 乱序匹配用 key 索引（每个 key 一个队列），不要 O(n²) 两两 compare
- 规则/经验：乱序 scoreboard 的结构是“关联数组：key → 队列”。key 取协议 ID（如 AXI ID、tag、通道号）或事务内容的哈希，同一个 key 内部保持顺序比较。不要对整个期望队列逐个调用 `compare()` 扫描。
- 原因：两两比较的复杂度随在途事务数平方增长，长回归里会成为热点。按 stream/ID 分队列也正好对应协议语义：同 ID 保序，不同 ID 之间可以乱序。
- 怎么用：`exp_q[key].push_back(t)`；actual 到达时取 `exp_q[key].pop_front()` 比较，key 不存在就立刻报 “unexpected”。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/versatile-uvm-scoreboarding-presentation.pdf ；https://dvcon-proceedings.org/wp-content/uploads/systemverilog-frameworkstm-scoreboard-an-open-source-implementation-using-uvm.pdf

### 每笔期望都要有超时；结束时检查队列为空；对“不确定窗口”显式标记宽恕
- 规则/经验：(1) 每个期望表项带截止时间，或者有全局兜底超时，超时即报错。(2) check_phase 中检查期望队列和 fifo 为空，未匹配的逐笔打印。(3) 配置变更、低功耗切换、复位、错误注入前后的时间窗口内入队的期望打上“uncertain”标记，这些表项超时或缺失时不报错，晚到的“游离”输出仍然要报。
- 原因：没有超时的 scoreboard 会被未匹配项悄悄填满，直到仿真结束才失败，而那时已经离现场很远。不处理不确定窗口，就只能在每次模式切换时关掉比较并清空队列，结果是这些窗口里的行为完全没被检查。
- 怎么用：如果没有元数据机制，最低限度的做法是在“变化事件”发生时关闭比较、清空数据结构，之后重新同步。scoreboard 在配对时有两笔相关事务同时在手，跨接口的覆盖（例如 A 口某类输入对应 X 口某类输出）在这里采样最方便。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf ；https://dvcon-proceedings.org/wp-content/uploads/systemverilog-frameworkstm-scoreboard-an-open-source-implementation-using-uvm.pdf

---

## G. 寄存器模型（RAL）

### 用显式 predictor，并且每条能访问寄存器的总线上都挂一个
- 规则/经验：`set_auto_predict(0)`，由 bus monitor 的 analysis port 驱动 `uvm_reg_predictor`。寄存器可以从多个接口访问（多个 map）时，每条总线各挂一个 predictor，各自绑定对应的 map。
- 原因：auto predict 只能看到通过寄存器模型 API 发起的访问，看不到直接跑总线 sequence、其他 master（CPU 固件、DMA）的访问，也看不到 passive 场景下的访问，mirror 会悄悄漂移。显式 predictor 漏连 monitor 时，mirror 永远不更新，`mirror(UVM_CHECK)` 会报 “read=… mirrored=0”。在 UVM 1.1 及以后，`uvm_reg::write()` 无论 auto_predict 如何设置都会 `set()` desired 值，不要据此推断 mirror 已经被更新。
- 怎么用：
  ```systemverilog
  regmodel.default_map.set_sequencer(bus_agt.sqr, reg_adapter);
  regmodel.default_map.set_auto_predict(0);
  reg_predictor.map     = regmodel.default_map;
  reg_predictor.adapter = reg_adapter;
  bus_agt.mon.ap.connect(reg_predictor.bus_in);   // 漏掉这行 = mirror 永不更新
  ```
  在 passive 模式下 agent 没有 sequencer，`set_sequencer` 那一步要跳过，predictor 照样连接。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf ；https://forums.accellera.org/topic/5208-uvm-regwrite-updates-regmodel-in-explicit-prediction-mode/ ；https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf

### 寄存器副作用用 `post_predict` callback 建模，注册到 field 上
- 规则/经验：字段之间的联动（trigger 写使 buffer 生效、写某字段改变另一字段等）在 `uvm_reg_cbs::post_predict` 里实现，并用 `uvm_reg_field_cb::add(field, cb)` **注册到 field**，不要注册到 register。不要把联动逻辑写在派生类的 `pre_write`/`post_write` hook 里。在某个字段自己的 post_predict 里不要再 predict 这个字段。
- 原因：`pre/post_write`、`pre/post_read` 只在通过模型 API 主动访问时才会被调用，passive 场景（monitor + predictor）和 backdoor 访问都不会触发。`post_predict` 则在任何被观测到的访问之后，由 `uvm_reg_field::predict` 调用。它只从 field 的 predict 路径调用，注册到 register 上等于永远不会被调用。在自身的 post_predict 里 predict 自己会造成递归。
- 怎么用：callback 里先判断 `if (kind == UVM_PREDICT_WRITE)`，再调用**另一个** field 的 `predict()`。UVM 预定义的 access policy 不够用时（read-to-reset、write-key-to-set 等），可以写自定义 policy。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf ；https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf

### 寄存器检查不要写在 sequence 里，也不要拿 desired 值做比较
- 规则/经验：可复用的寄存器检查放在被动路径上：predictor 更新 mirror，再由 monitor 或 scoreboard 比对。sequence 里的 `mirror(UVM_CHECK)` 只当作 directed test 的辅助手段。不要用 `get()`（desired 值）做检查。
- 原因：sequence 里的检查只在这一个 sequence 内有效。并行的其他 sequence 会让它对寄存器值的假设很快过期，到了 SoC 级总线不再由 TB 驱动，检查直接失效。desired 值在 randomize 之后就变了，而那个值未必真的写进了 DUT（任务排队、事务未完成、流水线延迟）。寄存器模型对同一个寄存器的并行访问有信号量串行化，如果靠它“让检查能工作”，会把两个接口同时访问同一寄存器这种 corner case 消灭掉。
- 怎么用：寄存器配置组合的覆盖要等整套配置写完、并在功能上生效之后再采样，不要每写一个寄存器就采样一次。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/register-this-experiences-applying-uvm-registers.pdf ；https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf

### 清楚 volatile、RC 与 `mirror(UVM_CHECK)` 的真实行为
- 规则/经验：(1) `configure()` 时 volatile=1 的字段，其 compare 默认被设为 `UVM_NO_CHECK`，`mirror(UVM_CHECK)` 不会比较它，DUT 写坏了也不会报错。(2) RC/WRC 等读清字段在 READ predict 之后 mirror 会被清零，因此对含 RC 字段的寄存器调用 `mirror()` 本身就会清掉 DUT 状态。(3) W1C 在 read predict 时没有特殊处理。
- 原因：把状态寄存器标成 volatile 等于关掉了检查，这些字段需要额外的外部检查（基于引起它变化的事件去预测）。调试时随手调用 mirror 会改变 DUT 状态，掩盖或制造 bug。
- 怎么用：状态位如果能从外部事件推断，就建模成 RO 非 volatile，用事件去 predict。只想刷新 mirror 而不比较时，用 `mirror(status, UVM_NO_CHECK)`，或者用 backdoor peek。对单个字段可以用 `set_compare(UVM_NO_CHECK)` 精确豁免。
- 来源：https://foss-fpga-tools.googlesource.com/third_party/Surelog/+/0b7a0c975107f5aad7cf0b2d53d89620fc6416bb/UVM/uvm-1.2/src/reg/uvm_reg_field.svh ；https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf

### VC 的协议配置随寄存器写入更新时，在 env 里注册 `post_predict` callback
- 规则/经验：DUT 寄存器写入改变了某个 agent 应当使用的协议参数（如数据宽度、模式）时，由 env（同时持有 regmodel 和 agent config 的那一层）定义并注册 `post_predict` callback，在 callback 里调用 agent config 的 setter。不要在 sequence 里改 agent config，也不要让 monitor 自己嗅探总线去改。
- 原因：在 sequence 里改，passive 时失效；在 monitor 里嗅探总线，backdoor 写入时又看不到。callback 由 env 注册，regmodel 和可复用的 VC 互不引用，两者的封装都保持完整。
- 怎么用：所有这类 callback 集中放在一个文件里，由 env import；寄存器值到枚举的转换也在 callback 里完成。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf

### Backdoor 的四个坑：peek/poke 会改 mirror、路径可见性、写了不生效、没有副作用
- 规则/经验：(1) `peek()`/`poke()` 内部无条件调用 `do_predict`，会更新 mirror。(2) HDL 路径需要仿真器开启读写访问权限（PLI/ACC 或 debug access），开局用 `uvm_hdl_check_path` 或内置的 `uvm_reg_mem_hdl_paths_seq` 统一校验一次。(3) poke 返回 `UVM_IS_OK` 并不代表值保持住了：写到 wire 上或写到下一拍会被组合逻辑重新计算的触发器上，都会立刻被覆盖。(4) backdoor 不产生总线事务，DUT 的写触发副作用（启动、清中断等）不会发生，monitor 和显式 predictor 也看不到。
- 原因：这几个现象都会表现为“状态 OK、mirror 也对，但 DUT 行为不对”，很难定位。单个 bit field 的路径写错，也会导致整个寄存器的 backdoor 读返回 NOT_OK。
- 怎么用：backdoor 只用于初始化、快速检查和读取难以前门访问的状态，不要用它触发功能。路径最好由 IP-XACT 等寄存器描述自动生成。
- 来源：https://blogs.synopsys.com/vip-central/2015/01/06/using-uvm-register-model/ ；https://verificationacademy.com/forums/t/backdoor-read-access-returns-uvm-not-ok-status/34496 ；https://verificationacademy.com/forums/tag/UVM-RAL-Backdoor-Write-hdl_path ；通用经验（第 3 点）

### DUT 中途复位后要同步 `regmodel.reset()`，否则 `update()` 会跳过必要的写
- 规则/经验：TB 检测到 DUT 复位（硬复位或软复位）时，在复位处理里调用 `regmodel.reset()`（软复位用对应的 kind），把 mirror 拉回复位值，再重新下发配置。
- 原因：`update()` 只写 desired != mirrored 的寄存器。复位后 mirror 还是旧值，update 会认为“不需要写”而直接跳过，DUT 实际停在复位值，后续检查全部错位，而且不报任何错。
- 怎么用：把复位处理放进 reset 监听组件（见 I 节），统一调用 `regmodel.reset()`、清空 scoreboard、停掉 sequencer。复位后的重配置用 `update()` 或显式的 `write()`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/doing-funny-stuff-with-the-uvm-register-layer-experiences-using-front-door-sequences-predictors-and-callbacks.pdf （Figure 17：update 只写 desired≠mirrored）；通用经验

---

## H. Objection、End-of-Test 与 Timeout

### 整个 run 只在 test 顶层 raise/drop 一次，并带上描述
- 规则/经验：objection 在 test 的 run_phase（或 main_phase）里，围绕顶层 virtual sequence 只 raise/drop 一次，调用时带上描述，如 `phase.raise_objection(this, get_full_name())`。不要在每个 sequence 或每个 item 前后 raise/drop。
- 原因：objection 会沿组件层次传播，频繁 raise/drop 有可观的性能开销，而且分散的 raise 增加了“raise 了忘记 drop”导致挂死的概率。一个顶层 objection 已经能保证整棵 sequence 树执行完。
- 怎么用：排查挂死时用 `+UVM_OBJECTION_TRACE`，或在 timeout 时打印 `phase.get_objection().display_objections()`，看是谁还没有 drop。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf ；https://verificationacademy.com/topics/uvm-universal-verification-methodology/without-objection-touring-the-uvm-objection-implementation-uses-and-improvements/

### 流水线 DUT 的收尾由 scoreboard 的 `phase_ready_to_end` 负责，不靠固定延时
- 规则/经验：激励发完不等于测试结束。让持有在途期望的组件（scoreboard 或 model）覆写 `phase_ready_to_end`：如果还有未匹配项，就 raise 一个 objection，并 fork 一个线程等队列清空后再 drop，等待要带超时。不要在 test 里写 `#(latency*period)`。
- 原因：固定延时在流水线深度或时钟周期变化时会悄悄失效，到时 check_phase 报“队列非空”。`set_drain_time` 的单位按 UVM package 编译时的 timescale 解释，用预编译的厂商 UVM 库时可能和预期不一致。每笔事务都 raise objection 又有性能问题。
- 怎么用：
  ```systemverilog
  function void phase_ready_to_end(uvm_phase phase);
    if (phase.get_name() != "run" || exp_q.size() == 0) return;
    phase.raise_objection(this, "sb draining");
    fork begin
      fork
        wait (exp_q.size() == 0);
        begin #(cfg.drain_timeout); `uvm_error("SB_DRAIN", $sformatf("%0d pending", exp_q.size())) end
      join_any
      disable fork;
      phase.drop_objection(this, "sb drained");
    end join_none
  endfunction
  ```
  多个组件都这样延长 phase 时，phase_ready_to_end 会被反复调用，调用次数有上限。
- 来源：https://verificationgentleman.netlify.app/2016/03/25/an-overview-of-uvm-end-of-test-mechanisms ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

### Passive 模式下的组件不得控制 end-of-test
- 规则/经验：block 级 monitor/scoreboard 在 active 下可以 object，到了 passive（SoC 级）复用时必须关闭 objection 逻辑，并容忍测试在半笔事务处结束。
- 原因：顶层场景可能根本不要求某个内部 DMA 传完，或者在内部接口事务进行到一半时就结束。被复用的 block 组件如果还在 object，就会把整个顶层仿真拖到 timeout。
- 怎么用：组件里的 objection 和 `phase_ready_to_end` 逻辑一律用 `if (cfg.is_active == UVM_ACTIVE)`（或专门的 `ctrl_eot` 开关）包住。passive 下的“未完成事务”在报告阶段降级为 info 或 warning。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf

### 全局 timeout 只是兜底，另加“数据流级 watchdog”
- 规则/经验：用 `uvm_top.set_timeout(t, 0)` 或 `+UVM_TIMEOUT` 设置按测试规模定的全局上限，默认值是 9200s 的 `PH_TIMEOUT` fatal。另外在 vseq 或 scoreboard 里加一个“自最后一笔输入起 N 时间内必须收齐输出”的 watchdog，报出带上下文的错误。
- 原因：`PH_TIMEOUT` 只告诉你“有人没 drop objection”，不告诉你哪条数据流卡住了。默认值太大，回归里挂死的用例会白白占用 license 和机器。`set_timeout` 与 `+UVM_TIMEOUT` 谁生效取决于调用时机，例如 start_of_simulation 里的 set_timeout 会覆盖命令行，第二个参数还决定之后能否被再次修改。
- 怎么用：watchdog 的报错里打印各队列的深度和最后一笔事务，直接指向卡住的路径。
- 来源：https://verificationacademy.com/forums/t/uvm-fatal-default-timeout-of-9200-hit-indicating-a-probable-testbench-issue/31233 ；https://sagar5258.blogspot.com/2017/03/simulation-timeout-in-uvm-using.html ；https://dvcon-proceedings.org/wp-content/uploads/handling-asynchronous-resets-testing-by-building-reset-awareness-into-uvm-testbench-components-.pdf

---

## I. 中途 Reset 与 Phase 使用

### Phase jump 是没有保护的硬跳转；driver/monitor/scoreboard 不要感知 phase
- 规则/经验：尽量不用 phase jump 做中途复位。要用的话：只向后跳到 run-time phase，向前只跳到 common phase（如 extract）。跳转之后用 `phase_ended()` 清理组件状态。只有产生激励的代码（test、env、sequence）可以感知 phase；driver、monitor、scoreboard 只依据状态和复位信号工作。
- 原因：UVM 1.2 只支持 hard jump。跳出 phase 时，该 phase 方法及其所有子进程（包括从里面启动的 sequence）立即被杀，objection 计数清零，但组件内部状态和握手不会被恢复。driver 通常在 run_phase 里循环，不会被杀，手里可能还握着一个已被杀掉的 sequence 的 item。与之 sync 的其他 domain 也不会跟着跳。
- 怎么用：VIP 不要把复位、配置写死在 run-time phase 里，而是提供独立的 reset/config sequence，由集成者决定在哪里启动。不要覆写 8 个 pre_/post_ phase 方法。
- 来源：https://www.doulos.com/media/1287/dvcon-2015-run-time-phasing.pdf ；通用经验（driver 在 run_phase 中不被杀这一点）

### 组件自己感知复位：fork 主线程和复位监视线程，复位时 `disable fork`、停 sequencer、清 scoreboard
- 规则/经验：driver 和 monitor 的 run_phase 采用“主线程 ‖ 复位监视线程”结构。复位来临时 `disable fork`：driver 把引脚驱动到空闲值，monitor 丢弃半笔事务。sequencer 通过复位 monitor 的 analysis 端口收到通知后调用 `stop_sequences()`。scoreboard 和 model 清空期望队列，regmodel 执行 `reset()`。复位释放之后再重启各线程，激励由 vseq 重新启动。
- 原因：随机复位很可能正好打在 `get_next_item` 与 `item_done` 之间，driver-sequencer 握手处于半完成状态，之后 sequencer 会死锁或报 “get_next_item called twice”。`stop_sequences()` 会杀掉 sequence，清空请求 fifo，并复位 `get_next_item` 的状态，使 driver 可以重新取 item。monitor 如果不丢弃半笔事务，会把复位期间的垃圾数据送进 scoreboard。
- 怎么用：
  ```systemverilog
  task my_driver::run_phase(uvm_phase phase);
    forever begin
      vif.drive_idle();
      wait (vif.rst_n === 1);
      fork
        begin : ACTIVE  forever begin seq_item_port.get_next_item(req); drive(req); seq_item_port.item_done(); end end
        begin : RST     @(negedge vif.rst_n); end
      join_any
      disable fork;   // 握手残局由 sequencer.stop_sequences() 收拾
    end
  endtask
  ```
  vseq 层同样采用“复位线程 ‖ 主激励线程 + disable fork”结构，并循环执行，直到所有复位事件都已注入且输出全部收齐。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/handling-asynchronous-resets-testing-by-building-reset-awareness-into-uvm-testbench-components-.pdf ；https://dvcon-proceedings.org/wp-content/uploads/ovm-uvm-techniques-for-on-the-fly-reset.pdf

---

## J. 仿真性能

### 消息用宏，昂贵的格式化只放在宏参数里；UVM_NONE 要少用
- 规则/经验：只用 `` `uvm_info/`uvm_error `` 宏，不要直接调用 `uvm_report_info()`。`t.sprint()`、`convert2string()` 这类昂贵的字符串构造只出现在宏参数里。只有极少数必须打印的消息才用 `UVM_NONE`。
- 原因：宏会先判断 verbosity，被过滤时根本不会执行消息参数。直接调用函数则会先把字符串完整算出来再丢掉。`UVM_NONE` 是唯一无法过滤的级别。回归时调高 verbosity 会显著拉长运行时间并产生巨大的日志。
- 怎么用：热路径上（每拍执行的 monitor 代码）如果要打印 debug 信息，先用 `if (uvm_report_enabled(UVM_HIGH))` 包住再组装字符串。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf ；https://doulos.com/knowhow/systemverilog/easy-testbench-speedups

### 先 profile 再优化；对高频事务手写 do_* 方法，并防止内存泄漏
- 规则/经验：仿真变慢时先跑仿真器的 profiler，不要凭直觉改代码。常见的真实热点有：field macro 和 `uvm_packer`（有案例占总仿真时间约 70%，改用手写的 streaming 打包解决）、config_db、无人消费的 fifo/mailbox、超大的关联数组。
- 原因：构造和配置代码只执行几次，应当优先保证可读性。热点通常在每笔事务都会执行的路径上。内存泄漏会同时拖慢仿真并最终导致崩溃。
- 怎么用：(1) 高频事务手写 `do_copy/do_compare/do_pack/convert2string`。(2) 对外发布事务用 analysis port，不要用没人消费的通道。(3) scoreboard 队列通过受保护的 add 方法入队，并设置上限阈值，超过即报错。(4) 大型稀疏内存模型按任务或块分成多个对象，释放时整个对象删除，不要逐个地址 `delete`（有案例从 7 小时降到 20 分钟）。(5) block 级就定期跑内存 profile，不要等到 SoC 级才发现泄漏。
- 来源：https://verificationacademy.com/forums/t/simulation-profile-uvm-packer-70-of-total-simulation-time/30265 ；https://dvcon-proceedings.org/wp-content/uploads/are-ovm-uvm-macros-evil-a-cost-benefit-analysis.pdf ；https://dvcon-proceedings.org/wp-content/uploads/tips-for-developing-performance-efficient-verification-environments.pdf ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf

### 超大寄存器模型：让生成器可以选择不经过 factory 构造
- 规则/经验：SoC 级寄存器模型上万字段时，寄存器生成器应当提供“用 `new()` 直接构造、不注册 factory”的选项。
- 原因：寄存器模型从文档生成，本来就不会对寄存器做 override。走 factory 会额外生成几千个静态 proxy 类，加长静态初始化时间，每次 create 还要查找 override 表。一个实际项目有 14k 字段、7k 寄存器，而复杂顶层用例只访问了不到 500 个字段，却要为全部寄存器付出加载和构造的开销。`lock_model()` 之后不能再添加寄存器，因此“按需创建”这条路走不通。
- 怎么用：SoC 级仿真启动明显变慢时，对比带模型和不带模型的 elaboration 与 build 时间。去掉 factory 后唯一的损失是 `get_type_name()`，实际上只在打印模型时用到。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/advanced-uvm-register-modeling.pdf

---

## K. 虚拟序列的组织方式

### 不要再为“存放 sequencer 句柄”专门建 virtual sequencer；每个 agent 提供 `get_sequencer()`
- 规则/经验：每个 agent 实现 `get_sequencer()`，env 把各 agent 的 sequencer 句柄登记到一个 sequencer 容器（pool 或 aggregator）里。virtual sequence 从容器里取句柄，在 `null` 上启动。不要用 `p_sequencer` 去拿子 sequencer。
- 原因：virtual sequencer 是 OVM 时代的遗留做法，当时配置只能经由组件获取。它让 env 必须用层次路径把句柄一个个拷进 vsequencer，拓扑一变（block 升级为 SoC）就要修改。容器方式在拓扑变化后自动更新路径。频繁从 resource DB 里取 sequencer 句柄则代价较高。virtual sequence 的优先级可以通过 `start(null, this, pri)` 传递给子 sequence。
- 怎么用：启动子 sequence 时一定把 parent 传进去，写成 `seq.start(sqr, this)`，否则 lock/grab 和优先级继承都不生效。多 sequence 并发跑在同一个 sequencer 上时，默认的 FIFO 仲裁会忽略优先级，需要显式调用 `set_arbitration(UVM_SEQ_ARB_STRICT_FIFO/RANDOM)`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/1B1-DVConIndia2025_Final_Paper_3272.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-finer-points-of-uvm-tasting-tips-for-the-connoisseur.pdf ；https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
