# 激励生成 · 覆盖率驱动验证 · 断言与形式验证：资深 DV 经验条目

> 总览：本文件收录踩过坑才知道的经验，不讲流程，流程见本地 skill。
> 子主题：A 约束随机与 seed / 随机稳定性｜B sequence 组织与定向 vs 随机｜C 功能覆盖（采样、bins、cross、"假满"）｜D 代码覆盖解读与 exclusion｜E 覆盖收敛策略
> F SVA 写法陷阱（vacuity、reset、采样值函数、cover、bind、assume）｜G 形式验证（选型、过约束、bounded proof、formal sign-off）｜H 验证完备性与 sign-off
> 来源以 DVCon 论文（Mentor/Siemens、Verilab、Doulos、Intel、Oski、Cisco/Synopsys）、Sunburst Design、Verification Academy 为主；"通用经验"为补充的行业常识。
> 用法：写约束、写 covergroup/SVA、分析覆盖洞、准备 sign-off 时，按子主题检索对应条目。

---

## A. 约束随机：写法陷阱、seed 与随机稳定性

### randomize() 返回值必须用 if 检查，不要包在 assert 里；部分随机也受全部约束限制
- 规则/经验：一律写 `if (!obj.randomize()) `uvm_fatal(...)`；不要写 `assert(obj.randomize())`，也不要 void cast 吞掉返回值。对新建对象调用 `randomize(b)` 之前，先完整 `randomize()` 一次。
- 原因：randomize 是"全有或全无"：失败时不更新任何变量，返回 0。不检查就会静默沿用旧值继续跑，这种问题很难查。包在 immediate assert 里更危险：一旦用 `$assertoff` 或仿真选项关掉断言，assert 里的表达式根本不求值，randomize() 也就**不会被调用**。另外，`randomize(b)` 只随机 b，但 cluster 里的全部约束仍然生效，其余变量以当前值（通常是初值 0）作为常量参与求解。比如 `b < a` 时 a 还是 0，就必然失败。
- 怎么用：review 代码时 grep `assert(.*randomize`、`void'(.*randomize`，全部改成 if，`std::randomize()` 也一样处理。遇到"只随机一个字段却失败"，先打印其余变量的当前值，再查它们参与了哪些约束。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ；https://verificationacademy.com/forums/t/should-item-sequence-randomize-be-wrapped-in-an-assert-or-if/35649

### 隐式求解顺序：randc 变量和函数实参会被先解
- 规则/经验：约束里避免 `a[0] == f(a)` 这种写法（实参与左值有重叠），也避免不等宽 randc 变量之间的等式；派生字段放到 `post_randomize()` 里算。
- 原因：作为函数实参的 rand 变量会被强制先解（solver 不看函数体）。randc 变量各自单独先解，求解顺序由工具决定。所以 `randc bit[7:0] a; randc bit[3:0] b; a==b` 会随机失败；多个 randc 之间有约束关系时，循环性也会被破坏，表现是"randc 不再 cyclic"。
- 怎么用：
  ```systemverilog
  // 坏：constraint c { a[0] == parity(a); }
  function void post_randomize(); a[0] = parity(a[7:1]); endfunction
  // randc 间等式只比较等宽部分：constraint c { a[3:0] == b; }
  ```
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### 约束表达式按 Verilog 位宽和符号规则求值：溢出与负数会悄悄扩大解空间
- 规则/经验：(1) 数组求和一律写 `arr.sum() with (int'(item))`；(2) 加法、移位可能溢出时显式扩位，如 `5'(A)+B`；(3) 上下界用 `inside {[lo:hi]}` 写死，别用 `int` 去当无符号量。
- 原因：`bit` 数组的 `sum()` 结果只有 1 bit 宽，`descr.sum()==50` 必失败。`A+B` 按操作数最大宽度截断，于是 `4+14` 变成 2，"满足"了约束。`rand int max_addr; addr < max_addr` 里 solver 可以选 -1，转成无符号后变成 0xFFFFFFFF，地址随意取。这些都不会报错，只会产生合法但违背意图的值。另外，减法下溢会让 `!(x inside {[i-len+1 : end]})` 的区间上下界颠倒，约束恒真，从而生成重叠地址。
- 怎么用：凡是约束里有 `+ - << sum() product()`，或者混用 signed/unsigned，都逐个核对位宽；`byte`/`int` 默认有符号，表示无符号量时改用 `bit[7:0]`/`bit[31:0]`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/systemverilog-constraints-appreciating-what-you-forgot-in-school-to-get-better-results.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### 解空间不等于值分布：小概率分支实际上永远不出现
- 规则/经验：凡是 `ctrl -> data == 0` 这种一边窄、一边宽的蕴含，都要给控制变量加 `solve ctrl before data` 或 `ctrl dist {...}`。
- 原因：solver 在**整个解空间上均匀取解**。`rand bit ctrl; rand bit[31:0] data; ctrl -> data==0` 一共约 2^32+1 个解，其中 ctrl=1 只占 1 个，实际等于永远不出现。`solve before` 只改变概率，不改变解空间；它也会连带改变其他变量的分布（X<Y 例中 Y==3 从 50% 变成 61%）。
- 怎么用：
  ```systemverilog
  constraint c0 { ctrl -> data == 0; ctrl dist {1:=10, 0:=90}; }
  ```
  新写的约束先跑几千次 randomize，按字段打直方图，确认分布后再用于回归。需要在有限次数内得到精确比例时，用 randc 下标驱动（例如 `randc int s inside {[0:99]}; s<50 -> toss==HEADS`）。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/systemverilog-constraints-appreciating-what-you-forgot-in-school-to-get-better-results.pdf

### dist 权重：`:=` 按每个值计，`:/` 按整个区间计，不要用整数除法写权重
- 规则/经验：区间要整体分享权重时用 `[0:10] :/ 1`；绝不要写 `[0:10] : 1/11`。
- 原因：`1/11` 是整数除法，结果是 0，该区间永远不会被选中。`:=` 用在大区间上，会让区间权重远远压过单点（区间宽 100、`:=5` 时总权重是 500）。
- 怎么用：写完 dist 后手算各项总权重；单点 corner（0、max）想要 10% 概率，就让它的权重和区间的 `:/` 总权重成相应比例。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ；https://verificationacademy.com/forums/systemverilog/probabilities-number-while-using-dist-operator

### rand 动态数组必须约束 size；randomize 不会 new 对象
- 规则/经验：每个 `rand T arr[]` 都要配一条 size 约束（例如 `arr.size() inside {[1:16]}`）。rand 类句柄数组要在 `pre_randomize` 或构造函数里按最大 size 先 new 好，再约束 size ≤ 最大值。
- 原因：size 不受约束时数组保持原长度（初值 0），randomize 成功返回，不报任何 warning，于是 payload 永远是空的。solver 也不会为类句柄数组分配对象，后面访问时空句柄直接 fatal。
- 怎么用：review 时检查每个 rand 数组都有 size 约束；有 rand 对象数组时，确认 pre_randomize 里有预分配。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### "约束没生效"的四个元凶：inline 名字解析、同名遮蔽、构造函数里 randomize、soft 被覆盖
- 规则/经验：(1) inline 约束引用调用方变量时必须加 `local::`，写成 `t.randomize() with { addr == local::addr; }`；(2) 扩展类只加约束，不重新声明父类已有的 rand 字段；(3) 不要在 `new()` 里调用 `this.randomize()`。
- 原因：inline 约束中不带限定的名字，**先在被随机对象内部解析**。`t.randomize() with {t.addr == addr;}` 实际约束的是 t.addr == t.addr，恒真，sequence 的地址根本没传进去。子类重新声明同名字段会产生两个变量，父类约束只作用于 `super.a`。构造函数里调用虚方法的行为没有定义，子类约束可能不生效。这些情况都不报错，只是约束悄悄失效。
- 怎么用：发现约束"没生效"时，依次排查：inline 名字解析 → 同名遮蔽 → soft 被更高优先级覆盖 → constraint_mode 被关。sequence 里 `uvm_do_with` 或 `randomize() with` 引用自身字段时，强制写 `local::`；lint 规则可以设为：inline 约束内出现与被随机类同名的标识符就报警。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### soft 约束不冲突时会悄悄收窄测试想要的范围，测试扩范围要用 `disable soft`
- 规则/经验：VIP 和基类里的 soft 只用来给"单值默认"（`soft len == 4`）。用 soft 限定范围的，测试想放宽时必须写 `disable soft x;`。不要用工具扩展的 `default constraint`。
- 原因：soft 只在**冲突**时才被丢弃。基类有 `soft x>2; soft x<10`，测试写 `with {x inside {[0:20]};}` 并不冲突，结果 x 只能是 3..9，测试以为覆盖了 0..20。优先级规则：inline > 派生类 > 基类；同一块中后写的 > 先写的；容器 > 被包含对象。`default constraint`（Vera 遗留）只要其中任一变量出现在别的约束里，整块就被忽略，连无关的 `y>z` 也一起失效。
- 怎么用：
  ```systemverilog
  obj.randomize() with { disable soft x; x inside {[0:20]}; };
  ```
  覆盖率出现"某个范围永远打不到"时，先 grep 所有相关的 soft 约束。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/soft-constraints-in-systemverilog-semantics-and-challenges.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### 约束性能：数组元素之间的关联和嵌套 foreach 是性能杀手
- 规则/经验：transaction 类的约束必须轻（一次仿真会随机数十万次以上），config 类可以重。元素之间有链式关系（`data[i] > data[i-1]`）或用嵌套 foreach 做 unique 时，改成在 `post_randomize` 里过程化生成，或改用 `unique {arr}`；复杂乘除运算挪到 `pre_randomize` 预先算好。
- 原因：foreach 每展开一个元素就多一条约束；元素之间一旦有关联，全部元素必须同时求解，时间和内存都会爆炸。solve-before 有时能加速，但会改变分布，加完要重新看直方图。
- 怎么用：仿真 profile 中 randomize 占比高时，先找 item 类里的 foreach 和元素关联。过程化生成的变量记得去掉 `rand`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/unconstrained-uvm-systemverilog-performance.pdf

### 随机稳定性：多一次 new / $urandom 就能改变后面所有激励
- 规则/经验：所有随机都通过对象的 randomize() 或 UVM 自带的 reseed 机制完成；sequence 和 item 的名字要唯一。用 create/randomize/start 的写法时，要在 randomize **之前**调用 `set_item_context()`（或手动 `srandom`），让 UVM 能按 full name 重新播种。
- 原因：对象的 RNG 在 new 那一刻由线程 RNG 派生，线程 RNG 每次 new、fork、$urandom 都会推进。所以在 body() 里多 new 一个对象，后面子 sequence 的 rand 字段就全变了，bug "消失"，过几周在另一次回归里又出现。UVM 只在 `uvm_do` 路径上先 reseed 后随机；create/randomize/start 则是先随机后 reseed。同名的 sequence/item 只能靠计数器区分，稳定性失效。
- 怎么用：修完 bug 用原 seed 复跑，发现场景对不上时，先怀疑随机稳定性被破坏，不要急着下"已修复"的结论。需要锁定一部分随机、放开其余时，对目标对象调用 `obj.srandom(固定值)`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/uvm-random-stability.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf

### seed 管理：test+seed 只在"同代码、同工具版本、同选项"下可复现
- 规则/经验：回归日志必须记录 seed、代码 commit、仿真器版本和全部运行选项。复现失败时这些全部对齐，只额外打开 dump。验证修复要靠"覆盖点被打到且检查通过"，不能只靠"原 seed 不再失败"。DPI/C 侧的随机必须用 SV seed 派生的值来 `srand`。
- 原因：不同仿真器、甚至同一仿真器的不同版本，同一 seed 生成的激励完全不同。GUI 和 batch、coverage 开关、UVM verbosity 等选项也有人报告会改变随机序列。C 代码里的 rand() 不受 `-sv_seed`/`+ntb_random_seed` 影响，换 seed 时 C 侧激励不变。
- 怎么用：失败 seed 复跑结果对不上时，先 diff 运行选项和版本；可以在每个 seed 结束时打印一个 `$urandom` 值，作为"随机流指纹"用于比对。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-top-most-common-systemverilog-constrained-random-gotchas.pdf ；https://verificationacademy.com/forums/t/random-stability-change-detection/35835/3

---

## B. Sequence 组织、定向 vs 随机

### 约束分层隔离：用户的 inline 约束和内部合法性约束放在同一层，会静默收窄分布
- 规则/经验：sequence 默认产生合法激励。内部派生关系（例如 "INCR 必须对齐"）放在下层 sequence 或 item 里，上层只暴露少量 knob，用两步随机化（先随机本层 knob，再 `uvm_do_with` 下层并用 `local::` 传参）。
- 原因：Verilab 的例子：`(burst==INCR) -> addr%4==0` 与用户的 `addr=='h4321` 放在同一层求解，结果**只会生成 WRAP**，不报错，只是覆盖少了一半。knob 越多，误用组合越多。
- 怎么用：上层用 `rand burst_t burst; constraint {burst inside {WRAP,INCR};}`，下层用 `` `uvm_do_with(seq, {addr==local::addr; burst==local::burst;}) ``。这样冲突会以随机化失败的形式暴露出来，不会被悄悄吞掉。项目相关的范围约束放在 config 对象里，sequence 通过 accessor 读取。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/be-a-sequence-pro-to-avoid-bad-con-sequences-.pdf

### 随机的边际收益递减（coupon collector）：最后 20% 覆盖靠等不来
- 规则/经验：凡是"概率 ≤ 1/1000"或"要多个稀有事件同时发生"的 corner，都不要指望多跑 seed。应当写带 bias 的 sequence 或定向场景，同时让其余维度保持随机（directed-random）。
- 原因：均匀随机收集 N 个 bin，期望要约 N·ln N 次（50 个 bin 约 4 倍于 N），最后一个 bin 单独就要约 N 次。payload 长度范围 1..16384 时，长度 1 的概率只有 1/16384。所以"80% 很快到，最后 20% 极慢"。
- 怎么用：覆盖洞分析时先估算命中概率。概率极低就加 `dist` 让 0/1/max 等关键值单独占权重，或者写针对性的 vseq。不要通过放宽 bin 定义来"关洞"。定向构造 corner case 时，把它看成"前置状态 + 触发窗口 + 竞争事件"：定向的是前置状态（FIFO 满到 N-1、计数器接近回绕、credit 只剩 1），在窗口内仍然随机时序和数据，这样能在 corner 附近得到大量变体。sequence 提供 `fill_to(level)`、`wait_until_state()` 这类原语，前置状态是否真的达到要用覆盖点确认，不能只看"我调用了 fill_to"（定向构造部分为通用经验）。
- 来源：https://www.eejournal.com/archives/articles/20110127-mentor/ ；通用经验

---

## C. 功能覆盖：采样、bins、cross 与"假满"

### 覆盖的"三种谎言"：欺骗、遗漏、捏造——捏造最难发现
- 规则/经验：评审覆盖率时，**命中**的点和洞要同样认真看。最危险的是"捏造"：记录了根本没发生的事。典型例子是在寄存器**写入时**采样配置值，而不是在 DUT **使用**该配置时采样。
- 原因：向配置寄存器写 10 个不同值、DUT 只用了其中 1 个，覆盖率照样满。覆盖代码写错不会导致回归失败（stimulus 或 checker 写错往往会），所以这类错误"没有回头路"，只能靠评审发现。
- 怎么用：配置/控制字段的覆盖，用监测到的"使用事件"（发事务、启动算法）触发采样；status 寄存器只在读值相对复位值或上次读值发生变化时才记录；地址映射覆盖要排除 backdoor 访问。防"遗漏"：只要 DUT 有多个接口或内部存储（pipeline、FIFO、同步器），纯事务字段 cross 不够，必须补跨接口的时序关系覆盖：相对时序和重叠、超车和乱序、in-flight 数量、flush 或掉电请求相对处理状态的时机。这需要在 env 层做一个跨接口状态跟踪器。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### 条件字段用 iff 限定；"A 或 B 导致 C"要拆开覆盖
- 规则/经验：只在特定事务类型下才有效的字段（扩展头、错误码等），coverpoint 必须带 `iff (valid_condition)`。条件或事件由多个原因合成时（`A||B -> C`），A 和 B 各自要有覆盖点。
- 原因：不加过滤，无效字段的随机垃圾值也会"填满" bins。合成条件会掩盖未走过的路径："A must cause B or C" 这样的断言，至少需要 "A→B" 和 "A→C" 两个 cover 才算完整。
- 怎么用：
  ```systemverilog
  cp_ext_len : coverpoint tr.ext_len iff (tr.has_ext);
  ```
  评审 covergroup 时，对每个 coverpoint 问一句：这个值在什么条件下才有意义？
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf

### 采样频率宁低勿高：过采样制造虚假安全感，初始复位不算"复位时状态"
- 规则/经验：选**与功能相关的、频率最低的**采样事件，不要每个时钟采一次。"在某状态下复位"的覆盖要排除上电初始复位。时钟关系（快慢比）这类配置性的量，只在跨域事务真正发生时才采样。
- 原因：每拍采样会把空闲周期的值也统计进去，看起来全覆盖，实际功能从未在这些条件下运行过。初始复位时 DUT 不处于任何有意义的状态，但几乎每个测试都会命中"复位"bin。
- 怎么用：每个 covergroup 都写清"采什么、何时采、在什么条件下采"三项（评审表格就按这三列来）。复位覆盖用 "第 N≥2 次复位" 或 "复位前 DUT 忙" 作为条件。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf

### covergroup 采样竞争：sample() 读的是"调用时刻的当前值"
- 规则/经验：要么用 `with function sample(...)` 把值作为参数传进去，要么让 coverpoint 读 clocking block 的采样值或 `$sampled()`。不要在时钟沿的 always 块或断言 action block 里直接 sample 共享信号。
- 原因：在 `@(posedge clk)` 同一时刻调用 sample()，被采的信号可能已经被同一沿的 NBA 更新，覆盖到的是"下一拍的值"。断言 action block 里调用 sample() 时，断言用的是 preponed 采样值，covergroup 用的是当前值，两者不一致。
- 怎么用：
  ```systemverilog
  covergroup cg with function sample(logic [3:0] op, logic err);
    cp_op : coverpoint op; cp_err : coverpoint err;
  endgroup
  property p; @(posedge clk) $rose(req) ##0 (1, cg_i.sample(op, err)); endproperty
  cover property (p);   // 断言中的实参是采样值，竞争消失
  ```
  class 环境里，最好在 monitor 组装好事务后对**事务对象**调用 sample，不要去读接口信号。
- 来源：https://verificationacademy.com/forums/t/coverage-sampling-race-condition/30154

### 关键值必须单独成 bin，不要被区间吞掉
- 规则/经验：0、1、最大值、最大值-1、回绕点、2 的幂边界各自单独成 bin；中间值再按区间分组。
- 原因：Verilab 的真实案例：图形加速器的圆弧长度和半径为 0 的情况被一个大区间吸收，回归覆盖率一直很高；单独拆出 bin 后，激励才被迫放开，随即发现了好几个 DUT bug。bin 的区间划分是防止激励范围没写全的最后一道防线。
- 怎么用：
  ```systemverilog
  coverpoint len { bins zero={0}; bins one={1}; bins mid[4]={[2:MAX-2]};
                   bins max_m1={MAX-1}; bins max={MAX}; }
  ```
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### illegal_bins 不是 checker；default bin 不计入覆盖率
- 规则/经验：要排除的值用 `ignore_bins`；非法值的检查写进断言或 scoreboard。不要用 `bins x[] = default`，也不要用 `default` 来分组后再 cross；需要按区间分组时用 `$` 或 `wildcard`。
- 原因：illegal_bins 带有检查语义，但覆盖率一关检查就跟着消失，而且是被动组件在报 error。`default` bin 不计入覆盖率，用 default 定义的 coverpoint 再去 cross，cross 的覆盖率恒为 0。`bins others[] = default` 配合宽变量时，部分工具会直接因 bin 数量超限而 fatal。
- 怎么用：review 时 grep `illegal_bins` 和 `default`；保留下来的 illegal_bins 只用于"调试激励假设"，并提供开关可以关掉。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/a-practical-look-systemverilog-coverage-tips-tricks-and-gotchas.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf

### cross 只交叉有意义的值，不可达组合用表达式排除
- 规则/经验：cross 之前先把参与的 coverpoint 收窄成功能分组。不可达组合用 `ignore_bins name = cross_label with (expr)` 排除，不要靠 binsof/intersect 一条条手列。只为 cross 存在的 coverpoint 设 `option.weight = 0`。尽量显式定义 cross bins，不依赖工具自动展开。
- 原因：自动 cross 是乘积式爆炸，大量 0 命中的不可达 bin 会淹没真正的洞，分析时没法看。`CrossQueueType` 函数写法返回的是**要忽略的**组合，不是合法组合，很容易写反。各工具对 `with` 和函数写法的支持程度不同。
- 怎么用：
  ```systemverilog
  x_y : cross x_cp, y_cp { ignore_bins x_gt_y = x_y with (x_cp > y_cp); }
  ```
  上线前先在小测试里确认每个 cross 的 bin 总数和预期一致。
- 来源：https://consulting.amiq.com/2014/09/17/how-to-ignore-cross-coverage-bins-using-expressions-in-systemverilog ；https://dvcon-proceedings.org/wp-content/uploads/unraveling-the-complexities-of-functional-coverage-an-advanced-guide-to-simplify-your-use-model.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf

### 多实例 covergroup：union 合并会掩盖每个实例各自的洞；covergroup 别嵌在 transaction 里
- 规则/经验：需求是"每个端口、每个通道都要覆盖到"时，打开 `option.per_instance=1`，并按实例检查覆盖率（`get_inst_coverage` 需要同时设置 `option.get_inst_coverage=1` 和 `type_option.merge_instances=1`）。covergroup 放在 monitor 或 subscriber 里，不要放进 sequence_item。
- 原因：`merge_instances=1` 时 type 覆盖率取所有实例的并集。端口 0 只打了 bin A、端口 1 只打了 bin B，type 覆盖率也能显示 100%。`merge_instances=0` 时取加权平均，type 层看不到 bins。嵌在类里的 covergroup 开了 per_instance 后，每 new 一个对象都会被保留，item 级别会造成内存和后处理数据爆炸。
- 怎么用：按"需求的粒度"选择合并方式，并在 vPlan 中写明；所有 covergroup 实例都要命名。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/unraveling-the-complexities-of-functional-coverage-an-advanced-guide-to-simplify-your-use-model.pdf

### 覆盖到 ≠ 检查过：每个覆盖点都要有对应的检查，每个检查都要有覆盖
- 规则/经验：功能覆盖从 monitor 和 scoreboard 的**观察结果**采样，不要从 sequence 或 driver 的**意图**采样（错误注入除外，此时可以补充 driver 侧的 stimulus coverage）。scoreboard 合法丢弃或过滤的情况也要有覆盖点。定期做 hit analysis：选几个特性分布广的测试，拿 log 和波形逐 bin 核对计数。
- 原因：意图被丢弃、DUT 合法丢包、事务中途被复位打断时，bin 照样 +1，但这次操作并没有被完整验证。checker 通常处理了这些情况（否则会频繁误报），覆盖代码却往往没处理。
- 怎么用：问自己："从覆盖报告能不能看出，每个重要检查实际执行了几次、在什么条件下执行？"也可以用 UCIS 做自动交叉校验：某协议断言的 pass 次数，应当不小于对应事务 covergroup 的计数，否则说明有一方是错的。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf

---

## D. 代码覆盖：解读与 exclusion

### 代码覆盖与功能覆盖互为对照：一高一低各有含义
- 规则/经验：功能覆盖高、代码覆盖低，说明覆盖模型漏了某些设计行为，或者激励到不了那段逻辑，要先去补覆盖模型。代码覆盖高、功能覆盖低，说明激励组合不够或者采样写错了。两者都高，也不能证明功能正确。
- 原因：代码覆盖只说明"某行执行过"，既不说明执行时机对不对，也发现不了缺失的功能和代码。功能覆盖是人写的，会有遗漏。两者互相校验，才能发现对方的盲区。
- 怎么用：每个未覆盖的代码块都要归类为以下之一：覆盖模型缺项、激励不可达、真正不可达、设计冗余。设计冗余要反馈给设计删掉，不能直接 exclude。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://resources.sw.siemens.com/en-US/white-paper-how-to-avoid-the-pitfalls-of-mixing-formal-and-simulation-coverage/

### exclusion 只排除被证明不可达的部分，写明理由，每次 tapeout 重新评审
- 规则/经验：只 exclude 经 formal 不可达分析（UNR、CoverCheck 一类）或 tie-off/参数化证明不可达的项。每条 exclusion 带上理由和审批人。"难打"不能作为 exclusion 理由。exclusion 文件跟 RTL 版本绑定，RTL 一变就要重新验证。
- 原因：不可达项（参数化或 tie-off 造成的整片死逻辑）会让覆盖率永远到不了 100%，还会淹没真正的洞，自动化 UNR 能去掉这些噪声。反过来，用 exclusion 把难打的点"关掉"，是最常见的作假方式，往往连作者自己都没意识到。
- 怎么用：sign-off 清单里把"line/expression/toggle 100%，缺口全部有 waiver，waiver 每次 tapeout 评审"作为硬性条目。
- 来源：https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ；https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf

### toggle / FSM / expression 覆盖的正确读法
- 规则/经验：toggle 100% 只说明每一位都 0→1、1→0 翻转过，适合用来检查连线和端口连通性（尤其是 SoC 集成层），不能说明任何功能。FSM 覆盖要看**转移**覆盖，而且要确认工具真的识别出了状态机（编码写法不规范时工具识别不到，FSM 覆盖就是空的）。expression/condition 覆盖里的未覆盖组合，先判断是否被上游逻辑互斥约束住了。
- 原因：IP 在 block 级做到 toggle 100%，放到 SoC 后由于 tie-off 和测试没有移植，大片变为不可达；scan、BIST、debug 逻辑通常不在功能验证范围内。所以 toggle 不能单独作为成熟度指标。
- 怎么用：SoC 层用 toggle 检查端口连接；block 层用 FSM 转移覆盖和 condition 覆盖找控制路径的洞；不可达组合走 UNR 证明后再 exclude。
- 来源：https://www.eenewseurope.com/download_whitepaper/23840 ；通用经验

---

## E. 覆盖收敛策略

### 难覆盖点的分诊顺序：可达？→ 被约束排除？→ 采样写错？→ 概率太低？
- 规则/经验：遇到长期打不到的覆盖洞，按以下顺序排查：(1) 用 formal/UNR 判断是否可达；(2) 查约束是否把它排除了（过约束，包括 soft 收窄、`ctrl->data==0` 一类分布陷阱）；(3) 查采样和 iff 条件是否写错；(4) 以上都排除后，才是概率太低，需要加 bias 或写定向场景。
- 原因：不少"难打"的洞其实是约束或采样的 bug。直接写定向测试去"打"它，会把这个 bug 永远掩盖掉。提高激励分布多样性，往往能顺带暴露过约束或欠约束。
- 怎么用：对相关 rand 字段离线随机 10k 次，画分布直方图，几分钟就能判断第 (2) 步。
- 来源：https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ；https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### test grading 用来缩短回归周期，不能用来删除随机性
- 规则/经验：用贪心 ranking（按"每 CPU 秒带来的新 bin 数"）挑出每日冒烟和快速回归集，并标出某个覆盖点**唯一**依赖的测试（sole contributor），这些测试不能删。夜间和周末回归继续用新 seed 跑全量随机。
- 原因：ranking 只对当前覆盖模型最优。覆盖模型漏掉的行为，正是靠"多余"的 seed 偶然打到的。只跑 ranked 集合，会让回归过拟合到覆盖模型上，bug 率曲线虚假下降。只被一个测试覆盖的点非常脆弱，代码一改就可能丢失。
- 怎么用：ranked 集合作为 CI 门禁；全量随机用于找 bug；sign-off 前额外跑 soak（见 H 节）。
- 来源：https://paddy3118.blogspot.com/2008/10/on-regression-test-optimization-its-my.html ；https://www.synopsys.com/blogs/chip-design/journey-of-coverage-closure.html ；通用经验

---

## F. SVA：写法陷阱与工程实践

### Vacuity 的两面：assert 要配前件 cover，cover 里不能写蕴含
- 规则/经验：(1) 给每条 `A |-> B` 的断言配一个 `cover property (A)`（或 `A ##0 B`），sign-off 前查看工具的 vacuity/attempt 统计，前件从未成立的断言视为**没检查**；(2) 要覆盖"A 之后 B 发生"，写 `cover property (A ##1 B)`，不要把断言用的 property（`A |=> B`）直接拿来 cover。
- 原因：蕴含在前件不成立时是**空成功（vacuous success）**。断言 0 失败最常见的原因不是设计正确，而是前件从来没有触发：激励没到、信号名或极性写错、disable iff 一直为真。用在 cover 里则相反：LRM 不要求工具在 cover 统计中剔除空成功，所以这种 cover 每拍都会"命中"，报告显示所有测试都覆盖到了。always 块中 `if (a&&b) cover property (c);` 会隐式推导出蕴含，同样有这个问题。
- 怎么用：断言宏里自动生成配对的 cover；回归报告中把"attempt>0 但 non-vacuous pass==0"的断言单独列出。lint 规则：cover 里出现 `|->`、`|=>` 一律报错。cover 一般用 `cover property`，避免 `cover sequence`（后者每个 attempt 的每次匹配都计数，仿真开销大）。如果确实不想要同一 attempt 的多次匹配，用 `first_match()`。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf ；https://dvcon-proceedings.org/wp-content/uploads/a-practical-look-systemverilog-coverage-tips-tricks-and-gotchas.pdf ；https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### 复位：用 disable iff 终止线程，不要把复位写进前件；复位行为本身另外检查
- 规则/经验：所有同步断言统一写 `@(posedge clk) disable iff (!rst_n)`（用宏固化）。不要写 `!rst && a |=> b`。要检查"异步复位后 Q==0"，必须把求值时刻延后：用 `@(posedge clk) !rst_n |-> q==0`、`@(posedge rst) 1 |=> @(posedge clk) q==0`，或者放在 program/expect 中的 immediate assert 里检查。
- 原因：复位写在前件里只能阻止**新**线程启动，已经在跑的线程照样会误报。`@(posedge rst) rst |-> q==0` 永远是空成功，因为 preponed 采样到的 rst 还是 0；把前件改成 1 也没用，采到的 q 是复位前的旧值。disable iff 的条件按**当前值**（非采样值）求值，复位毛刺也会杀掉正在跑的线程。
- 怎么用：复位释放后的第一拍，`$past()` 取到的是复位期间的值，计数器类断言（`cnt == $past(cnt)+1`）要另加一拍保护。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/asynchronous-behaviors-meet-their-match-with-systemverilog-assertions.pdf ；https://accellera.org/images/eda/sv-ec/att-4694/default_disable_1648.070904_dk.pdf ；通用经验（$past 部分）

### 采样值函数和 X 的几个"写了等于没写"
- 规则/经验：(1) `$stable/$past/$rose(sig[idx])` 中 idx 可变时，改用 generate 展开（`(i==idx) |-> $stable(sig[i])`）；(2) action block 里打印信号要用 `$sampled(sig)`；(3) 判断 X 用 `$isunknown`，不要写 `== 1'bx`；(4) `$onehot(v)` 要配 `!$isunknown(v)`；(5) 时钟要写边沿 `@(posedge clk)`，门控时钟写 `@(posedge clk iff en)`，不要写 `@(clk && en)`；(6) 不要写 `not (a |-> b)`，它等价于 `a && !b`，要求 a 每拍都为真。
- 原因：采样值函数连索引也取过去的值，会拿 sig[6] 的当前值和 sig[5] 的旧值比较。action block 打印的是当前值，与判定所用的值差一拍，误导调试。`== x` 恒为假，`!(a==1'bx)` 永远不会失败。$onehot 对含 X 的向量会返回真。没写边沿的时钟双沿触发，`b[*8]` 实际只数了 4 个周期。`clk && en` 中 en 的毛刺会产生假时钟沿。
- 怎么用：把以上六条做成 SVA lint 规则，新写的断言逐条过一遍。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf

### 无界时序默认是弱的：`req |-> ##[1:$] gnt` 在仿真中永远不会失败
- 规则/经验：活性需求在仿真中写成**有界**形式（`##[1:MAX_LAT]`），MAX_LAT 来自规格。formal 里确实需要无界活性时，写 `strong(##[1:$] gnt)` 或 `s_eventually`，并打开仿真器"结束时报告未完成 attempt"的选项。无界重复不要放在前件开头或结尾（`a[*1:$] |=> b` 每拍都会新开线程）。
- 原因：SV-2009 起属性默认是 weak 的，不存在能证伪它的有限轨迹，所以 grant 永远不来也算通过。不同 formal 工具对旧代码的强弱解释曾经不一致。活性证明比安全性证明昂贵得多。还有一点容易忽略：`not(write ##1 read)` 会无意中变成活性属性，应写成 `not strong(write ##1 read)`。
- 怎么用：review 时 grep `##[` 加 `$]`，逐条决定改成有界还是显式 strong；为前件开头的大窗口加性能 waiver。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/systemverilog-assertion-linting-closing-potentially-critical-verification-holes.pdf

### 断言放在独立 checker 模块里用 bind 接入，按模块类型绑定
- 规则/经验：白盒断言写在独立的 `xxx_asserts` 模块中，在单独的 bindfiles 里用 `bind dut_module xxx_asserts u_chk (.*);` 绑定到**模块类型**（所有实例），不要只绑某个实例。标签用 `ERR_<一句话描述>` 的形式，clock/reset 部分用宏统一。checker 在 X 敏感处用 `always @*` 加 `!$isunknown`，同时捕获复位的上升沿和下降沿。
- 原因：bind 不改 RTL，设计和验证可以并行；RTL 换版本时断言不会丢；同一份 checker 在仿真和 formal 之间可以复用。按实例绑定，新增实例时会漏掉断言。长标签直接显示在波形里，比 `$error` 消息更快定位问题。只在 negedge 检查复位 X，会漏掉一半错误情形。
- 怎么用：
  ```systemverilog
  `define ASSERT_CLK_XRST(arg) assert property (@(posedge clk) disable iff (!rst_n) arg)
  ERR_FIFO_NOT_EMPTY_WHEN_CNT_GT0: `ASSERT_CLK_XRST(cnt>0 |-> !empty);
  ```
  注意：immediate assertion 不能直接 bind，要放进被 bind 的模块内部。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/SW_5A_2_SVA_BindFiles.pdf ；https://dvcon-proceedings.org/wp-content/uploads/Innovative-Uses-of-SystemVerilog-Bind-Statements-within-Formal-Verification.pdf

### assume 只约束环境输入；在仿真里把 assume 当 assert 跑来验证它
- 规则/经验：`assume` 只写在 DUT 的**输入**和真实环境会遵守的协议上，DUT 输出和内部信号一律用 `assert`。块边界上的约束要"assume-guarantee"成对：本块 assume 的东西，必须在上游块被 assert 并证明，或在集成仿真中作为断言运行。
- 原因：对输出或内部信号写 assume，等于告诉工具"丢弃所有该信号出错的轨迹"，相关 bug 永远不会被报告，断言却显示 proven。Intel 的 formal 复用经验特别强调：块边界上的假设必须证明，否则过约束会一路带到 SoC。
- 怎么用：formal 的约束文件同时 bind 到仿真环境，当断言跑；仿真中一旦触发，说明要么约束过严，要么上游有 bug。仿真/formal 混合流程中，避免只引用输入**过去值**的 assume，否则随机仿真会走进无解的死路。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/a-systematic-formal-reuse-methodology-from-blocks-to-soc-systems-1.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ；通用经验（输出 assume 部分）

---

## G. 形式验证：选型、过约束、bounded proof、sign-off

### 什么适合 formal：控制密集、并发组合多、局部状态深度浅的逻辑
- 规则/经验：优先用 formal 的对象：仲裁器（请求者越多越适合）、FIFO 的指针/空满/溢出标志、credit 计数、FSM、互斥和握手协议、数据搬运类结构（crossbar、路由）的完整性（不丢、不重、不乱序、不篡改）。留给仿真的：长延迟端到端的数据变换、宽位乘除等算术（这类用等价检查或参考模型）、大存储内容、需要软件或固件配合的系统场景。同一个块可以拆开：FIFO 的数据通路和 RAM 接口用随机仿真，状态位和 FSM 用 formal。
- 原因：formal 的复杂度随 COI 内的时序深度和状态数指数增长。仲裁器的公平性、FIFO 边界条件这类"组合爆炸但深度浅"的问题，正是仿真打不全而 formal 能穷尽的。算术数据通路会让引擎卡住。
- 怎么用：做方法分配时，对每个特性估算"到达有趣状态需要多少拍"和 COI 的规模。深度在几十拍以内、控制为主的，优先给 formal。数据完整性检查用 Wolper coloring 或"跟踪一个符号化数据"的方式，代替 FIFO 型记分板，以降低复杂度。
- 来源：https://design-reuse.com/articles/18353/assertion-based-formal-verification.html ；https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ；https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf

### 先跑 cover 再看 proof：不可达的 cover 是过约束的信号，过约束用二分定位
- 规则/经验：搭好 formal 环境后，先为每个关键场景写 cover 并确认可达，再去相信任何 proven 结果。断言出现 vacuous 或 cover 不可达时，按两步定位：(1) 去掉**所有**约束重跑，仍然 vacuous 的属于属性自身问题（比如把信号和自己的反相做了与）；(2) 恢复约束后才变 vacuous 的就是过约束，把约束集一分为二反复试（1000 条约束最坏也只要约 15 轮）。
- 原因：约束一多（几十条以上）就没人能看清它们之间的交互。过约束会让 proof 结果"全绿"，但只证明了一个缩小后的世界。formal 工具一般不会主动告诉你过约束了。
- 怎么用：每次新增或修改约束后，重跑全部 cover 作为回归。周报中跟踪"过约束数量"这一指标。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2015/11/18/formal-tech-tip-how-good-properties-can-be-over-constrained-and-how-to-fix-it/ ；https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf

### bounded proof 能否 sign-off，取决于 Required Proof Depth 是否算对
- 规则/经验：给每个 inconclusive 断言计算 Required Proof Depth（RPD）：端到端延迟 + 让关键微结构完整走一遍所需的拍数（例如仲裁器要看到 N 个同优先级请求依次被服务，FIFO 或 credit 要至少走完一轮满→空）+ 有趣 corner 场景 + 1~2 拍余量。这些深度用 cover 实测，不要靠猜。bounded 深度 ≥ RPD 时，再看 bounded formal coverage 确认 bound 内的代码都可达。
- 原因：bounded proof 只说明"从复位起 N 拍内没有反例"，超出 N 一无所知。Intel 的案例里，formal coverage 只有 99%，查下来发现 FIFO 指针的 reset abstraction 在第 2 拍被内部复位撤销了，抽象实际上没生效。
- 怎么用：结构 COI 的覆盖率偏乐观，适合早期找洞；签核时看 proof-core 覆盖率。"bound 外可达"的覆盖项要逐条解释，不可达项按复位相关、错误路径、有意过约束归类后再 waive。bound 达不到 RPD 时，拆分断言（daisy-chain）或加抽象（黑盒已单独验证的子模块、缩小 FIFO 深度和计数器宽度）。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf

### formal sign-off 三问：checker 全不全？有没有意外过约束？是否都达到 RPD？
- 规则/经验：用 formal 签核一个块，必须能正面回答：(1) 端到端 checker 列表完整吗？每个输出都要有 checker，并和设计人员一起评审，再用 negative testing 或变异注入证明改动能被抓到；(2) 没有非预期的过约束吗？约束清单要评审，与相邻块做交叉证明，约束放进仿真当断言跑，并看 formal coverage；(3) 所有 checker 都 full proof，或者 bounded ≥ RPD 吗？
- 原因：formal 的"全绿"同样可能是假满：checker 少写了、约束过紧、深度不够，三者任一成立都会让签核失效。formal 调试是逐层深入的：修掉最短的反例之后，更深的反例才会出现，所以进度曲线出现回落是正常的。
- 怎么用：每周跟踪：checker 和约束完成率、pass/bounded(≥RPD)/bounded(<RPD)/fail 的比例、过约束数、formal coverage。注意 formal 产生的代码覆盖不要直接 merge 进仿真覆盖率当作"已验证"，一条只"碰到"代码但不检查需求的平凡属性，也能刷高代码覆盖。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf ；https://resources.sw.siemens.com/en-US/white-paper-how-to-avoid-the-pitfalls-of-mixing-formal-and-simulation-coverage/

---

## H. 验证完备性与 sign-off

### "验证够了"要靠多维证据，覆盖率 100% 只是其中一项
- 规则/经验：sign-off 清单至少包括：(1) 按批准的 spec 和 vPlan 达到 100% 功能覆盖，cross 命中率和 mission/debug 模式的洞分开报告；(2) line/expression/toggle 100%，缺口有 waiver 且每次 tapeout 评审；(3) soak：在收敛之后再跑 **10 倍以上**的 seed 去找最后的 bug；(4) 所有失败都已理解（只允许 TB 问题），所有工具 warning 都已评审；(5) bug 曲线：连续数周每周新发现的 bug 很少且趋于平稳，而不是测试停了所以没有 bug；(6) xprop 模式的 RTL 回归，必要时加 GLS/SDF；(7) RTL 变异测试。
- 原因：不少流片后出 bug 甚至 re-spin 的芯片，都满足"代码覆盖和功能覆盖 100%"这个传统定义的"完成"。覆盖率衡量的是激励到过哪里，不衡量检查是否有效，也不衡量覆盖模型是否完整。
- 怎么用：维护一份 sign-off 证书模板，每一项回答 YES/NO 并附简短说明，评审只讨论非 YES 的项。每次出现"差点漏掉"的问题，就把它加成证书上的新条目。
- 来源：https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf ；https://semiengineering.com/bug-escapes-and-the-definition-of-done

### 用变异（mutation）测试衡量 checker 强度：覆盖高不等于能抓 bug
- 规则/经验：签核前至少在模块输出端口做变异（固定 0/1、取反、延迟一拍），条件允许时再在 RTL 内部做随机变异。每个变异都必须让至少一个测试失败，或者给出 waiver。
- 原因：DATE 2013 在 OpenRISC 上的对比显示，同一次实验（Table I，原始 checker）功能覆盖率 44%，但 9027 个变异里只有约 34% 被检出，另有约 30% 传播到顶层却未被检测到，"覆盖到"和"检查到"之间的差距可以量化，而且很大。存活下来的变异，正对应 checker 的盲区（scoreboard 没比较的字段、没开的断言）。
- 怎么用：先做便宜的输出端口变异，它能快速暴露"scoreboard 没接上"或"某个字段从来没比较"这类致命问题。formal 环境同样适用（Oski 用 negative testing 证明 checker 集合完整）。
- 来源：https://past.date-conference.com/date17/files/proceedings/2013/pdffiles/IP1_02.PDF ；https://uobdv.github.io/Design-Verification/Supplementary/DVClub/DVClub-Sign-off-202011-Anthony_Wood-Graphcore.pdf ；https://dvcon-proceedings.org/wp-content/uploads/the-process-and-proof-for-formal-sign-off-a-live-case-study.pdf

### 覆盖模型本身要评审两次：计划阶段一次，实现成熟后一次
- 规则/经验：计划阶段，评审每个 covergroup 的"采什么、何时采、什么条件下采"三列表格；实现成熟后（不要拖到项目末尾），对照计划评审代码。重点检查：计划项是否都已实现，未实现的是否在代码里注明；关键值是否单独成 bin；采样时机是否在 DUT 使用该值时；cross 是否可达；复用的 VIP 覆盖是否已针对本项目调整；`has_coverage` 开关是否真的不构造 covergroup，而不只是不采样。
- 原因：覆盖代码出错不会让任何测试失败，是整个验证环境里最不容易自检的部分。时序和条件方面的覆盖，到实现阶段才补就很难评审。复用 VIP 的覆盖往往包含大量与本项目无关的数据（例如 router 并不关心 payload），夸大了进度，还会淹没真正的洞。
- 怎么用：把这份清单作为覆盖代码 code review 的固定模板；"覆盖模型保持精简"本身就是一条评审标准。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://dvcon-proceedings.org/wp-content/uploads/navigating-the-functional-coverage-black-hole-be-more-effective-at-functional-coverage-modeling.pdf
