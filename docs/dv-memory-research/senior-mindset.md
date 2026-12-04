# 资深 DV 工程师：思维方式、流程经验与教训（记忆条目）

> 总览：本文件收录 39 条可操作的经验/判断准则，覆盖 8 个子主题：A. respin 与 bug 来源数据（Wilson Research、Pentium 4 根因统计）；B. 验证思维（验意图不验实现、对抗性、checker 必须能失败）；
> C. spec 评审与验证计划；D. 分层验证与方法分配（块/簇级 vs SoC、formal、评审）；E. VIP 与复用的信任边界；F. 项目节奏、估算、bug 曲线与 sign-off；
> G. 资深者的"红旗"直觉；H. AI/agent 在验证中的使用边界。刻意不展开 TB 构造、激励/覆盖建模、调试/回归的技术细节（由其他文件负责）。
> 数据均注明出处；Wilson 报告各根因的分项百分比只在图中给出，正文未披露，因此本文只引用文字中明确出现的数字。

---

## A. 数据底座：芯片为什么 respin、bug 从哪来

### 默认按"这颗芯片会 respin"的风险来做验证
- 规则/经验：把逻辑/功能缺陷当作项目头号风险来分配验证资源；不要因为"这个模块以前流过片""回归一直是绿的"就降低标准。
- 原因：Wilson Research Group/Siemens 2024 年研究显示，IC/ASIC 首次流片成功率只有 14%，是二十多年来的最低值；75% 的项目延期（历史上约 2/3）；约 50% 的项目要做第二次 spin。2026 年这一比例进一步降到 5%（2024 年为 14.4%）。逻辑/功能缺陷在历届调查中都是 respin 的首要原因。先进工艺一套掩模要数千万美元。
- 怎么用：判断"这个点要不要验、验多深"时，拿 respin 成本做参照；对复用 IP，只要换了新配置或新应用场景，就要重新论证它是否还够格。
- 来源：https://semiengineering.com/first-time-silicon-success-plummets/ ；https://blogs.sw.siemens.com/verificationhorizons/2026/09/08/the-2026-functional-verification-study/ ；https://blogs.sw.siemens.com/verificationhorizons/2025/09/03/why-first-silicon-success-is-getting-harder-for-system-companies

### spec 本身就是被验证对象
- 规则/经验：像追踪 RTL bug 一样追踪 spec 缺陷（变更、错误、不完整），并把"spec 问题"当作一种正式的 bug 类型提报。
- 原因：Wilson 历届报告都说，设计错误是功能缺陷的首要根因，而且情况在恶化；"spec 变更"和"spec 不正确/不完整"一直被列为普遍问题。对 2018 年数据的解读是：两类 spec 问题合起来，占比超过设计错误。Synopsys 的 Schirrmeister 引用 2024 年调查称，约 70% 的 respin 是 spec 变更带来的设计错误，也就是有人误解了 spec。
- 怎么用：vPlan 每一条都记录 spec 出处（章节/版本）；spec 改版时先做 diff，再重审受影响的条目和 checker；设计和验证对 spec 理解不一致时，结论必须写回 spec。
- 来源：https://blogs.sw.siemens.com/verificationhorizons/2023/01/09/part-12-the-2022-wilson-research-group-functional-verification-study/ ；https://www.agnisys.com/blog/what-are-the-root-causes-of-functional-flaws/ ；https://semiengineering.com/first-time-silicon-success-plummets/

### 按真实 bug 根因分布分配注意力（Pentium 4 统计）
- 规则/经验：不要只盯"高深的 corner case"。重点看这几类地方：复制粘贴出来的重复结构、两个人分别实现的接口两侧、bug 修复和时序修复改动过的地方、后加的特性、复位初始化。
- 原因：Intel 对 Pentium 4 的 bug 做了根因分析（这些类别覆盖 75% 以上的 bug；下列十类合计约 70%，另有复杂度 3.9%、设计者误解 2.6% 两类未列出）：笔误/复制粘贴/仓促编码 12.7%；沟通误解（架构↔设计、单元之间的错误假设）11.4%；微架构定义问题 9.3%；修改引入（修 bug 或修时序时没考虑全部受影响位置）9.3%；设计者没实现对的 corner case 8%；时钟门控等低功耗问题 5.7%；文档缺失 4.4%；复位时状态没清干净 3.4%；晚定义特性被硬塞进来 2.8%；RTL 断言本身写错或被改动破坏 2.8%。另外，内存簇贡献了约 25% 的 bug，在前后两代处理器中都是最大来源。
- 怎么用：多通道/多实例结构要逐个实例检查，不能只抽一个；每次 RTL fix 后，把"改动波及面"当作新风险重跑相关特性；晚加的特性要单独申请验证预算；历史上 bug 多的区域，下一代继续重点投入。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

---

## B. 验证思维

### 验证意图，不验证实现：期望值只能来自 spec
- 规则/经验：checker、参考模型、断言里的期望行为，只能从 spec（及与架构师书面确认过的意图）推导，不能照着 RTL 的写法、注释或信号名推导。读 RTL 只为找可观测点和白盒风险点。
- 原因：Darbari（Axiomise）指出，验证工程师很容易吸收设计的"how"来搭 TB，结果和设计一起"认同"了意图层面的 bug。LLM 断言生成的研究也得出同样结论：从被测 RTL 生成的断言会继承 RTL 的逻辑错误，失去发现错误的能力。
- 怎么用：写每个 checker 之前，先写下"spec 说了什么 + 出处"。RTL 行为与 spec 不符时，默认 RTL 有嫌疑，去提问，而不是改 checker 去迁就 DUT。
- 来源：https://medium.com/swlh/simple-rules-to-make-you-effective-with-formal-verification-e283001dc991 ；https://arxiv.org/pdf/2509.14668

### 用"挑战模式"读设计，设计者的"不会发生"也要验证
- 规则/经验：读 RTL 和设计文档时，目标是找它会坏在哪，而不是理解它怎么工作。RTL 注释、设计者的口头保证、设计者写的断言，都只当作待验证的说法。
- 原因：Verilab 的例子：设计者说"半径为 0 的圆非法，不用测"，实际软件在某些条件下会频繁产生 0 半径。决定场景要不要仿真的标准不是它是否合法，而是它是否可能发生。Pentium 4 中 2.8% 的 bug 来自 RTL 断言本身写错，设计者自己的检查也会错。
- 怎么用：听到"这不会发生"，先问"真发生了会怎样、能恢复吗"。只要可能发生，就必须仿真验证 DUT 能恢复或安全忽略。设计者断言只作参考，不作为 sign-off 依据。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ；https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

### 验证组件要"最不宽容"，而不是"最健壮"
- 规则/经验：VC/monitor 发现任何偏离协议的行为都立即报错；不要像设计那样做容错、自动重试、自动回 NACK、自适应时钟恢复。
- 原因：在 monitor 里实现 CDR，算法越健壮，越会容忍 DUT 错误的数据率。正常测试中 DUT 本不该出错，VC 如果自动回 NACK 或超时自动重传，就会把 DUT 错误掩盖掉，让本该失败的仿真继续跑下去。原文的说法是："验证的目标不是复制现实，而是以最彻底的方式验证设计。"
- 怎么用：TB 默认零容忍。容错、重传、错误响应只在错误注入测试里由测试显式打开。更好的做法是用与 DUT 同源的参考时钟采样，而不是在 monitor 里恢复时钟。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf

### TB 不得盲用 DUT 信号
- 规则/经验：除非同一信号已有独立检查，TB 不要拿 DUT 的内部时钟、full/empty 等状态标志来驱动激励或流控。
- 原因：盲目信任 DUT 输出就是"盲人领盲人"，这些信号本身的 bug 会被漏掉。用 DUT 的时钟作 TB 时钟，会掩盖时钟 bug。唯一例外是时钟按 TB 无法预测的随机模式变化（如安全用途）。
- 怎么用：TB 自己生成时钟。用 full/empty 做流控之前，先加独立检查：用读写计数模型比对标志，或加白盒断言比对 RTL 读写指针与标志。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf

### 系统地做 what-if：非法、重复、并发、中途打断
- 规则/经验：每个特性都要过一遍 what-if 清单：非法/边界输入；重复操作（把 0 写到已为 0 的位、重复 enable）；同时到达的请求；操作进行中复位或撤销；spec 没写的组合。
- 原因：Verilab 的案例：低功耗位的定向测试按"写 1、检查进入、写 0、检查退出"一直通过到流片前，但"把 0 写到已经是 0 的位"会让 DUT 错误进入低功耗模式。Cadence 的 Young 说："What you cannot specify is what's going to kill you"。Axiomise 的 Darbari 说，他们每进一个项目，头两三周就能挑出一堆错误处理类问题。
- 怎么用：vPlan 每个特性下都要有"合法异常"和"非法场景"两栏，每项写明 DUT 应忽略、报错还是可恢复。写不出来就是 spec 问题，按 C 节提问。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ；https://semiengineering.com/when-is-verification-done-3 ；https://semiengineering.com/first-time-silicon-success-plummets/

### 没有检查的覆盖等于零
- 规则/经验：每个覆盖点必须对应一个在该场景下会失败的检查；没有 checker 的特性一律不算"已验证"。测试只是推动覆盖收敛的载体，测试数量和通过率本身不代表进度。失败测试的覆盖不计入。
- 原因：Verilab 原话是："never do coverage on anything in the absence of doing checks"。只对寄存器值做覆盖会给出"0 和 1 都打到了"的虚假安全感。ADI 的案例：一个 DAG 模块代码覆盖和功能覆盖都是 100%，vPlan 已签，回归连续数周干净，但专门为某输出 pin 写的 checker，因为使能条件是从别处复制粘贴的、没有更新，从来没有被启用过。
- 怎么用：评审覆盖时，每个 covergroup 都要指出"哪个 checker 在这个场景下会报错"。用"测试数/通过率"汇报进度属于设计思维，应改用"覆盖 + 检查"汇报。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ；https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf

### 证明每个 checker 能失败，确认每个输出真的被检查
- 规则/经验：每个新 checker 或 scoreboard 上线时，人为制造一次违规（force DUT 信号、改期望、用 mutation/functional qualification 工具），确认它会报错。逐个 DUT 输出确认有 checker，并且该 checker 在回归中真正启用（看 log 里的比对计数）。
- 原因：ADI 用 Certitude 做 functional qualification 后结论是"每个环境都有问题"，最常见的问题有五类：一是以为被监测的输出其实没检查（多为接口控制 pin），还有人误解协议删掉了数据总线低位的检查，这些 pin 在翻转，所以覆盖都显示已覆盖；二是缺少多次复位测试；三是故障被激活了却没传播到 checker，最坏情况下这类故障占 30%；四是缺少负向检查；五是 checker 本身写错（复制粘贴、断言不触发、误解 spec）。
- 怎么用：把"注入一个 bug，TB 能抓到"作为 TB bring-up 的退出条件。注入顺序是先连接级（输出 stuck-at）、再复位、再控制流、最后逻辑运算符。连接级故障抓不到，说明有大洞，先修这个再往下做。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf

### 正反两面都要查："该发生时发生"和"不该发生时不发生"
- 规则/经验：为每个使能/触发类行为写配对的负向检查，例如：没有请求时不得有输出；门控时钟时不得翻转；错误包不得被转发；没有中断源时中断线不得拉起。
- 原因：functional qualification 发现，checker 往往只证明动作在该发生时发生了，没有检查它在不该发生时不发生。让功能"常开"的故障（如本应只在某信号有效时翻转的时钟变成一直翻转）于是检测不到。
- 怎么用：写 checker 时，对每条"A 导致 B"同时写一条"无 A 则无 B"。评审 checker 清单时专门数一下负向检查有多少条。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf

### 复位不只是上电那一次
- 规则/经验：在 DUT 的各种状态下施加复位（传输中、FIFO 非空、进入或退出低功耗途中），并检查复位后所有状态被清干净、可以重新正常工作。
- 原因：ADI 的经验是，几乎所有环境起初都没有在一个测试里多次断言复位的用例，只测了上电复位；常见借口是"难写、monitor 要返工"。Pentium 4 有 3.4% 的 bug 是状态没被正确清除或初始化。Verilab 指出，复位覆盖常因初始复位而显示非零，这是误导，应排除初始复位，只统计后续复位事件。
- 怎么用：每个 agent 和 scoreboard 都要支持复位中途到来（丢弃在途事务、清空期望队列）；vPlan 里列一条"随机时刻复位"场景。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ；https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ；https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### 对"应当透明"的特性做开/关差分验证
- 规则/经验：时钟门控、省电模式、性能优化、旁路/缓存这类按规定不应改变功能的特性，用同一测试分别打开和关闭该特性，逐周期或逐事务比对结果；同时持续监控节能指标，防止后续修改把效果悄悄侵蚀掉。
- 原因：Pentium 4 有约 350 个时钟门控条件，团队要求门控开、关两种情况逐周期等价（temporal divergence testing），并为每个条件写了"是否发生、是否该发生"的 checker。初版硅上时钟门控完全正常，系统级省电约 20W。各模型之间时钟活动的任何上升都要追查原因，防止被 bug fix 或时序 fix 侵蚀。
- 怎么用：识别 DUT 中所有"性能/功耗可变、功能不变"的开关，把"开/关比对"写进 vPlan。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

### 定期"拉远镜头"，决定流片前必须完成什么
- 规则/经验：除了埋头写代码和 debug，要定期（至少每个里程碑）回答三个问题：哪些特性对发现 bug 最有价值？哪些检查和覆盖必须在流片前完成？哪些可以流片后继续、哪些可以砍掉？
- 原因：验证要处理的范围比设计大；而且设计必须在流片前完成，验证则可以在流片后继续。所以验证必须主动排优先级，并跟踪架构、设计热点、进度和客户交付物的变化，这些信息每周都可能变。
- 怎么用：每个里程碑更新一份"流片前必须 / 流片后可做 / 不做"清单，并与设计负责人对齐。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf

---

## C. Spec 评审与验证计划

### 读 spec：分层多遍、边读边写 vPlan、先自己设计再对照
- 规则/经验：第一遍只看范围、目标、接口和内部架构，之后每遍再深入一层。从第一遍起就开 vPlan 草稿。疑点、看似错误或缺失的地方、想到的场景，都随手记下，查不清的先记下继续读。读 spec 给出的解法之前，先自己想一个方案，再对照。
- 原因：一上来就扎进细节会失去全局。对歧义措辞、缺失的引用、信号/寄存器命名不一致、只用文字描述的状态机，都要"神经质"地记录。
- 怎么用：维护一份"spec 问题清单"（编号、位置、问题、影响的特性、状态），作为评审会的输入。
- 来源：https://consulting.amiq.com/?p=1357

### spec 评审时尽早追问的五类问题
- 规则/经验：优先追问五类问题：（1）支持的异常（软复位、协议错误、FIFO 满）的行为写清楚了没有；（2）明确不支持哪些场景，DUT 遇到时是忽略还是复位恢复；（3）同时到达或竞争的情况（两个请求同时到仲裁器）；（4）可配置参数的合法组合；（5）每个场景"期望什么、不期望什么"。
- 原因：Verilab 的要求是：合法异常必须写进设计 spec，spec 也必须写明不支持什么。Codasip 的 Luc 的做法是问设计者"两个请求同时到这个仲裁器会怎样"。如果回答是"不知道，大概会这样"，说明设计者没掌握全局，他就会加重测试这个仲裁器。
- 怎么用：把设计者回答得含糊的点标为高风险，加大激励和检查投入。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf ；https://semiengineering.com/big-changes-in-verification

### 歧义要追到关闭：要么证明不可能，要么说明怎么处理
- 规则/经验：与设计/架构讨论 spec 歧义时坚持立场，直到对方证明该场景不可能发生，或给出处理方式。结论写回 spec 或 vPlan，不留口头约定。
- 原因：AMIQ 提醒"设计者也不是什么都知道"。口头结论在 spec 改版和人员变动时会丢失，而 spec 变更和不完整本来就是功能缺陷的主要根因之一。
- 怎么用：spec 问题清单中每条关闭时都要有书面结论和对应的 vPlan 条目或 checker。
- 来源：https://consulting.amiq.com/?p=1357 ；https://blogs.sw.siemens.com/verificationhorizons/2023/01/09/part-12-the-2022-wilson-research-group-functional-verification-study/

### vPlan 写 WHAT/WHY，按 DUT 功能组织；用"正确/精确/完整"三问评审
- 规则/经验：验证计划按 DUT 功能组织，场景分四类：孤立特性、混合特性、合法异常、非法场景。计划写要验证什么、在什么上下文、何时何处采样；不要写成测试列表、TB 组件清单或具体 bin 值。
- 原因：Verilab 总结的常见失败模式有三种：过早写太多细节（每次变更都要大改）、规划太少（"做完就算完"，只能拿覆盖率和测试数当进度代理，团队得不到信任）、过于关注 TB 组件（完成度无法估计）。临时性的随想式规划会让运气起更大作用，导致 TB 返工、漏场景、bug 发现太晚。
- 怎么用：评审 vPlan 时逐条问三个问题。正确性：DUT 真实现了这个选项吗？行为完全规定了吗？参数允许吗？是有效用例吗？精确性：具体验证的是值域、事件时序、吞吐、访问权限还是资源争用？依赖哪些特性、有哪些取消条件？完整性：列出所有影响变量及其对 DUT 的影响；每个场景期望什么、不期望什么；特性交叉时的所有结果。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf

### 验证者是架构与设计之间的联络人，要为验证代价发声
- 规则/经验：发现会显著增加验证代价的"nice-to-have"模式，或架构上不一致的地方时，主动说明"这样做的验证代价是什么、建议不做或简化"。在 RTL 动工前就约定好分工：谁写块内断言，谁写接口断言。
- 原因：设计者只在较低抽象层实现局部模块，验证者却要实现接口的所有方面，所以多一个模式受影响最大的是验证。Synopsys 的 Mahajan 建议，设计者和验证架构师在写 RTL 之前就坐下来一起规划，由设计者写块级断言、验证者写接口断言。
- 怎么用：spec 评审纪要里专列一栏"验证代价/建议"。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ；https://semiengineering.com/big-changes-in-verification

---

## D. 分层验证与方法分配

### 能在块/簇级验透的，不要留给全芯片；改动先过块级门禁
- 规则/经验：块内功能和 corner case 必须在块/簇级环境做透；SoC 级不重复块内的深度。RTL 改动要先在块/簇级通过、全芯片构建过了 mini-regression，才释放给所有人。
- 原因：Pentium 4 动态仿真发现的 5809 个 bug 中，3411 个（59%）是在簇级测试环境（CTE）中发现的。簇级有全芯片缺乏的可控性：从指令层面激发乱序机器后端的微架构行为"像推绳子"。簇级还能在全芯片模型可用前约 6 个月就开始验证，而且与全芯片的健康度解耦。这套门禁捕获了大多数 CTE 层发现不了的跨单元故障，也避免一个单元的致命 bug 阻塞所有人。
- 怎么用：每个特性在 vPlan 里标明"必须在块级验"还是"可上推"；只有块级无法观测或无法控制的行为才上推。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

### SoC 级不是"拼起来跑通就交付"
- 规则/经验：SoC 级至少要覆盖这些：连接与地址映射、中断/sideband/tie-off、IP 手册规定的集成时序（上下电、复位顺序）、端到端用例链、并发路径与一致性、上下电/安全域切换、性能瓶颈。
- 原因：Breker 指出，只做连接检查加一个基础测试的"stitch and ship"只覆盖了冰山一角，各 IP 都正确仍可能连错，例如总线两端字节序不一致导致数据反转。Arm 给的真实案例：集成者以为 GIC-400 的 AxUSER 没用而把它拉低，结果所有访问都像来自 core 0，GIC 对其他核实际不可用；Cortex-A73 下电时先加 clamp 再断言 nCPUPORESET，可能导致每次下电都挂死。
- 怎么用：每个 tie-off 和悬空端口都要有书面理由；把 IP 集成手册里的硬性要求逐条转成 SoC 检查项。
- 来源：https://www.eejournal.com/archives/articles/20130815-breker ；https://developer.arm.com/community/arm-community-blogs/b/soc-design-and-simulation-blog/posts/finding-design-errors-before-its-too-late

### 按数学特性和 bug 历史选方法：随机打不到的交给 formal
- 规则/经验：算术数据通路、译码逻辑、历史上有 bug 逃逸的区域，优先用 formal 或等价检查；随机仿真只用于能以合理概率命中的状态空间。
- 原因：Pentium 4 用 formal 在浮点单元和指令译码上找到 100 多个 bug，其中约 20 个"高质量" bug 被认为其他手段都找不到。例如一个 FMUL 舍入 bug，纯随机操作数命中的概率约为 1/(5×10^20)。团队选这些区域，正是因为它们过去有 bug 逃逸到量产硅上。
- 怎么用：给每个特性估一下"随机命中概率"，极低的（特定操作数组合、深状态序列）改用 formal 或定向测试。可证明的属性库要能一键回归，以便衍生项目复用。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

### 代码走查和设计评审是独立的 bug 来源
- 规则/经验：把 RTL 走查、集成评审、架构评审列入计划，并把它们发现的问题计入 bug 统计。评审重点放在集成规则、时序/顺序要求、tie-off、跨接口死锁环路。
- 原因：Pentium 4 的代码审查发现了 1554 个 bug，是动态仿真之外最大的一块。Arm 的三个集成错误案例中，两个本应在 RTL 设计评审中发现，第三个（AXI 写数据顺序要求在多级 switch 中形成跨接口死锁环）本应在架构评审中发现。
- 怎么用：对 TB 代码同样做评审，因为 TB 代码量常常大于 RTL，出错概率一样高。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ；https://developer.arm.com/community/arm-community-blogs/b/soc-design-and-simulation-blog/posts/finding-design-errors-before-its-too-late

---

## E. VIP 与复用的信任边界

### VIP 不是 oracle：先写自己的 vPlan，再核对 VIP 能力
- 规则/经验：选用或使用 VIP 前，先按本项目的用例写 vPlan，再逐条核对 VIP 是否支持（模式/配置、错误注入、checker、覆盖、完成度指标）。VIP 不支持的场景要列为显式风险，不能标成"N/A"。
- 原因：一个真实案例：一个流片过多次的自研 IP 用在新 SoC 的新应用里，团队到 SoC 集成写用例时才发现第三方 VIP 不支持某个场景；进度不允许补 VIP 功能，就直接流片，结果硅上应用失败，根因是 IP 自身的 bug，只能 respin。另一案例中，VIP 的局限到 SoC 验证后期才暴露，产品延误到公司只能出售资产。
- 怎么用：评估 VIP 时搭一个 master↔slave 的"短路"环境跑真实场景，检查配置难度、错误注入 API、debug 可观测性，以及它报出的覆盖/指标能否用于判断完成度。
- 来源：https://anysilicon.com/choosing-right-vip/

### VIP 与被验 IP 的"spec 解读"要相互独立
- 规则/经验：尽量让 VIP（checker/覆盖）与被验 IP 来自不同来源（不同供应商或不同团队）。复用别的 VIP 或项目的覆盖模型时，要检查它是否按当前应用调整过。
- 原因：同一来源意味着同一份 spec 误读会同时出现在 DUT 和 checker 中，互相"验证通过"。Icera 的 SD 卡 IP 和 VIP 来自不同供应商，带来了 checker 和覆盖的独立性，VIP 的协议检查器让他们确信设计 IP 符合 spec。
- 怎么用：IP 和 VIP 同源时，在风险清单里注明，并对关键协议点补一套自己写的独立断言。
- 来源：https://us.design-reuse.com/articles/26747/ovm-compliant-vip.html ；https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf

### 复用 IP 在新配置或新用例下等同于新 IP
- 规则/经验：复用 IP 时，列出本项目用到的配置/参数/用例与原验证范围的差异；落在差异"灰区"里的组合必须补验证。
- 原因：在 SoC 集成圆桌上，Atrenta 的 Murphy 说，可配置 IP 会带来测试组合爆炸，很难判断用户的设置是否在供应商预期之内；Synopsys 的 Lefferts 说："如果客户做的事我们在 IP 上没做过，客户就要承担风险"；ARM 的 Aitken 指出，使用者经常预期 IP 会这样，IP 却那样。
- 怎么用：向 IP 提供方索要验证过的配置清单，与本项目配置逐项比对。
- 来源：https://semiengineering.com/experts-at-the-table-soc-integration-mistakes

### 继承的测试与检查要重新审视，祖传测试集不计入完成度
- 规则/经验：从老项目继承的测试和 checker 要逐项确认仍然适用：有没有被部分或全部禁用的检查，老设计成立的假设在新设计里是否还成立。没有文档、覆盖不明的祖传测试，不计入完成度。
- 原因：Pentium 4 从 Pentium Pro 继承的"ancestral"测试集文档很少、覆盖不明，很多只是早期实现的 bug 测试。新测试集完成后拿它做了一次交叉检查，没发现任何有价值的问题，于是退役。另有观察指出，一些"通过"的测试之所以通过，是因为从旧设计继承来的检查被部分或完全禁用了。
- 怎么用：接手已有 TB 时，先盘点所有被注释、被关闭、降级成 warning 的检查，逐条判断。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ；https://semiwiki.com/eda/synopsys/281983-how-good-is-your-testbench/

---

## F. 项目节奏、估算与 sign-off

### 用"可演示的交付物"估算和汇报进度，不要报百分比
- 规则/经验：把工作切成可演示的交付物，每个交付物包含三样东西：Definition of Done（一个动作而不是一个状态，比如"单个包穿过 DUT 并被 scoreboard 比对通过""所有寄存器复位值测试通过""某特性 100% 覆盖"）；完成它需要的全部工作（TB、激励、检查、覆盖、脚本/基础设施）；工时估计。不要汇报"agent 编码完成 80%""测试写了 75%"。
- 原因：按 TB 块估算，是在总工作量还不清楚时就估完成度；需求一变，原来"完成"的东西会变回未完成，而且没人知道变了多少。在 Verilab 的例子里，"加密一次 AES 传输"这个交付物估出 52 人天，其中加解密参考模型占 39 天，参考模型常常是大头。总体看，验证占芯片工程投入的 60–70%，TB 代码量常大于 RTL（ADI 的环境中，RTL 约 9k/18k 行，对应 TB 约 14k/42k 行）。
- 怎么用：交付物按"线性推进"排序，先排能尽早端到端跑通的。估完后与相关方核对：进度是否满足大团队的需求，设计方能否按时提供验证需要的输入，是否需要调整顺序避免空等。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/Proven-Strategies-for-Better-Verification-Planning.pdf ；https://blogs.sw.siemens.com/verificationhorizons/2025/09/03/why-first-silicon-success-is-getting-harder-for-system-companies ；https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf

### 典型里程碑与"特性开荒"
- 规则/经验：按以下顺序推进：TB bring-up（单事务端到端打通、自检能失败、植入一个 bug 能被抓到）→ 特性逐个开荒 → 功能完整（vPlan 每一项都有激励加检查）→ 覆盖收敛（审计覆盖的真实性）→ sign-off。开荒的做法是：某特性第一次进入集成模型时，由负责人自己跑测、排错、推动设计快速修复，稳定后才开放给其他人使用。
- 原因：Pentium 4 用这种 feature pioneering 方式明显加快了集成，也锻炼了团队的全芯片调试能力；配套的分阶段集成计划历时约 12 个月。
- 怎么用：每个里程碑都写明退出标准，没达标不进入下一阶段。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ；通用经验（里程碑划分）

### 尽早书面约定 tape-out readiness 标准
- 规则/经验：项目早期就与设计和管理层书面约定 sign-off 标准，例如：vPlan 全部完成、覆盖目标及豁免规则、bug 率趋势、没有未关闭的高优先级 bug、回归通过率、checker 质量证据（如注入故障的检出情况）。
- 原因：Pentium 4 在流片前一年多就制定并评审了完整的 tapeout-readiness 清单，作者明确说这类标准的制定不应拖到流片迫近时；他们用"运行周期、新增覆盖、发现 bug"三元组作为 RTL 健康度和流片准备度的一阶指标。业内常见的组合标准是：一段时间的随机测试没有新 bug、定向测试完成、覆盖达标、bug 率下降。Siemens 的 Hand 把 sign-off 的本质归结为一个问题：是否已到达自己的风险容忍度。
- 怎么用：标准写进验证计划首页；临近流片时只对照标准，不临时改标准。
- 来源：https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ；https://semiengineering.com/when-is-verification-done-3

### 用历史 bug 密度预测 bug 总数，对照实际到达曲线
- 规则/经验：用团队的历史 bug 密度估出预期 bug 总数（HP 的经验值约为每 150 行 Verilog 1 个 bug；处理器类用 condition coverage 的条件数作规模），画出预测与实际的累计 bug 曲线。实际远低于预测时，先怀疑 TB，不要急着庆祝设计质量。
- 原因：HP 用 Rayleigh 模型做预测，某处理器项目的预测误差小于 1%，用这套方法流片的 10 颗 ASIC 首版成功。有一次曲线明显偏离预测，追查下去发现是 TB 的问题。他们建议找到约 75% 的 bug 时转向 emulation，到 90% 时启动冻结流程。传统指标（测试计划完成度、覆盖、bug 到达率、RTL 变化率）都是"向后看"的，而且容易漏记。
- 怎么用：没有历史数据时，至少按模块规模和复杂度做相对比较。bug 数明显偏少的模块，优先审计它的 TB。
- 来源：https://www.slideshare.net/slideshow/verification-bug-metrics-a-different-approach/19108399

### 读 bug 曲线：滑动平均、找拐点、按单元对照复杂度
- 规则/经验：bug 率用 4 周滑动平均来看。累计曲线通常大致线性，在约 75% 处出现一个明显拐点后趋平。按单元拆分 bug 数并对照各单元的复杂度：复杂单元 bug 少是警报，不是好消息。
- 原因：Arm 的 Williamson 指出，周 bug 数很噪。设计健康度指标（通过率、bug 率、代码稳定性）是滞后指标，脱离测试计划指标单独看会给出错误印象。测试计划指标只能给出"最乐观"的完成日期，而且计划会随测试推进不断增长。覆盖率很快就能到 90% 出头，大部分时间花在最后 5%。
- 怎么用：周报同时给出测试计划完成度和设计健康度两类指标，分单元列出。
- 来源：https://www.slideshare.net/slideshow/arm-validation-metrics/4775602

### 度量会改变行为；直觉说没准备好，多半就是没准备好
- 规则/经验：不要给自己或团队设"每周测试数/仿真周期数"这类硬目标。指标是工具，不是全部答案。
- 原因：Arm 的原话："What you measure will affect what you do"，硬目标会降低测试质量；"If gut feel is that the design is not ready for tapeout, then it probably isn't"。Vtool 的 Arbel 也描述过资深工程师的这种直觉："报告说已覆盖，但我不放心。"
- 怎么用：直觉不安时，把不安具体化成待审计的区域（哪个特性、哪类场景），针对它补审计或补测试，而不是直接签字。
- 来源：https://www.slideshare.net/slideshow/arm-validation-metrics/4775602 ；https://semiengineering.com/when-is-verification-done-3

---

## G. 资深者的"红旗"直觉

### 红旗：bug 率骤降或归零
- 规则/经验：bug 率突然下降或归零时，按以下顺序排查：回归是否真的在跑、跑的是不是最新 RTL；有没有新测试和新种子；checker 是否被关闭或降级；团队精力是否转移到别处；某些单元是否从来没出过 bug。
- 原因：Vtool 的 Arbel 指出，Bugs-Per-Week 统计的是已经找到的 bug，不是剩下的 bug；曲线下降可能只说明团队累了，而不是设计干净了。HP 的预测曲线出现偏离时，追查到的就是 TB 问题。
- 怎么用：bug 率归零后至少换一种手段打一次，比如新的随机约束组合、错误注入、formal 或故障注入，确认真的找不到了再认可。
- 来源：https://semiengineering.com/bug-escapes-and-the-definition-of-done ；https://www.slideshare.net/slideshow/verification-bug-metrics-a-different-approach/19108399

### 红旗：覆盖 100% 加长期全绿
- 规则/经验：把"100% 覆盖 + 长期全绿"当作需要审计的状态，而不是终点。审计覆盖命中是否真实，不只是看哪里还有洞。
- 原因：Verilab 的 Litterick 把覆盖模型的"谎言"分为三类：欺骗（实现错误，例如 min/max 没有单独分 bin）；遗漏（只有事务内容覆盖，没有时序和状态关系）；捏造（例如在写寄存器时采样，而不是在 DUT 使用该值时采样）。激励或检查写错，回归多半会挂；覆盖写错不会让回归失败，所以很难被发现。Arbel 估计，很多有缺陷的首版硅在流片前代码和功能覆盖都是 100%。
- 怎么用：挑几个有代表性的测试，逐条核对"报告的覆盖"是否等于"测试里实际发生的"，没发生的事件不应被计入，每个检查都应有对应覆盖。再把测试属性随时间的分布画出来看是否真的多样：在一个 FIFO 例子中，所有测试的趋势都相同，缺了"满→空→再满"这种场景，补上后就发现了 bug。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/lies-damned-lies-and-coverage.pdf ；https://semiengineering.com/bug-escapes-and-the-definition-of-done

### 红旗：只有定向测试，或只走 happy path
- 规则/经验：一个模块只有定向测试，或者测试只走正常路径（没有错误注入、没有中途复位、没有背压和并发、没有异常路径）时，直接认定验证不完整。
- 原因：Verilab 的原话是："A verification effort that does not do error injection is quite simply incomplete"。Pentium 4 测出 microcode 路径覆盖不到 10%，原因是测试作者为了省仿真时间预先设好了页表，绕开了耗时的缺页处理，于是大量与内存相关的故障和 assist 路径从未被执行；补测这些路径后发现了好几个 bug。教训是：不能假设指定的条件被命中了，要用覆盖反馈去证明。
- 怎么用：评审测试集时统计正常、异常、错误注入、复位中断各类场景的比例，异常类为零就是红旗。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/verification-mind-games.pdf ；https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf

### 红旗：测试"通过"的判据不可靠
- 规则/经验：通过判据必须由统一的消息/报告机制在仿真结束时给出，并且同时满足：仿真正常跑完、错误计数为 0、scoreboard 期望队列已清空、实际比对次数大于 0。不要依赖各测试自己打印，也不要依赖后处理脚本去 grep。
- 原因：ADI 的经验是，让测试作者各自打印错误、再依赖复杂的后处理脚本统计错误，会在回归里制造假通过；pass/fail 判据一旦配错，functional qualification 也会把没检测到的故障误报为检测到。
- 怎么用：每个测试结束时打印比对计数，比对数为 0 的"通过"一律判为失败或待查。
- 来源：https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ；通用经验（比对数 > 0、队列清空）

---

## H. AI/agent 在验证中的使用边界

### AI 生成的检查必须锚定 spec，并经过确定性手段复核
- 规则/经验：用 LLM 或 agent 生成断言、checker、参考模型时，以 spec 作为行为依据。如果需要读 RTL（获取信号名、时序），RTL 的行为不能覆盖 spec 的意图。生成结果要先通过"注入违规会报错"的检验，才能计入进度。
- 原因：DeepAssert、Spec2Assertion 等研究指出，从被测 RTL 生成的断言会继承 RTL 的逻辑错误，质量与 RTL 实现紧密耦合；能被形式证明的断言也可能没有抓住设计意图。Axiomise 的立场是，AI 输出必须由确定性引擎验证，设计意图只能由工程师定义，工程师也容易在没完全理解的情况下信任 AI 输出（注：作者来自 formal 工具厂商）。
- 怎么用：在 checker 的注释里注明对应的 spec 条目。RTL 与 spec 冲突时，上报疑似 DUT bug 或 spec 问题，不要自动"对齐"。
- 来源：https://arxiv.org/pdf/2509.14668 ；https://ar5iv.labs.arxiv.org/html/2505.07995 ；https://semiengineering.com/formal-verification-first-how-ai-supports-but-cannot-replace-it/

### 宣布"完成"前先有预期结果；不得为了通过而削弱检查
- 规则/经验：开始验证任务前，先写下预期结果和判据。完成后逐项对照：根因结论要有仿真证据支持，修复不能引入新问题，覆盖数字不能代替场景审计。checker 失败时，不得为了让测试通过去放宽或删除检查、修改期望值，除非能用 spec 证明是 checker 错了。
- 原因：Agarwal 在 EFY 的文章中指出："如果不知道预期结果，就无法确认任务已成功完成"；即便报告覆盖 100%，也可能漏掉 corner 和压力场景；AI 每次给出的结果不一定一致，信息不全时会给出看似合理但没有证据的根因。至于"迁就 DUT 去改 checker"，在验证里等于把 bug 写进参考模型。
- 怎么用：给 agent 设权限边界（未经批准不改 RTL、不删文件、不推送）。每次修改 checker 都在提交说明里引用 spec 依据。
- 来源：https://www.electronicsforu.com/?p=208608 ；通用经验（不迁就 DUT 修改 checker）
