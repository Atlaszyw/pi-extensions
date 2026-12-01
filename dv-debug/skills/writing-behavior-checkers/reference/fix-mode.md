# 修复模式

派发文档标题是 `stage 3 修复 <Chk_ID>` 时读本文件。裁判已经判定：按规则原文，DUT 在失败窗口里的行为是合规的（`DUT_CONFORMS`，`fix_class=code`），所以这一行的 checker 是错的。你要找出代码哪里写错并改正，**而且只能改实现，不能改 checker 检查的是什么**。这时你同时看得到 RTL、失败证据和 checker 代码，正是 checker 拟合 DUT 最容易发生的地方：改到"不报了"不等于改对了。不是实现错误的，转 pending，交给人。

---

## 1. 输入

派发文档给出：

- 这一行（JSON）和它用到的 signal_map 行；
- 裁判的结论：`verdict`、`fix_class`、`reason`（裁判认为哪里不对）、`evidence`（拍号、Concept、取值）；
- 信号值窗口 `window.tsv`（有的话）：第一行是列名（Concept 名），之后每行是一拍的采样值，覆盖首次失败前 32 拍到后 2 拍；
- 这一行的 Artifact 文件（在 `checkers/gen/` 下），就是你要修的代码。

## 2. 步骤

1. **复现失败。** 读 Artifact 文件，找到 `a_<ID>`。用窗口里的值，从首次失败往前逐拍推一遍：checker 在每一拍看到的前提、模型状态（计数器、账本、队列）各是什么，它为什么在那一拍判失败。把这张推导表写进报告。
2. **对照规则找差异。** 用同一段窗口，按这一行的 Property、Preconditions、Switches、Threshold 和 signal_map 的 Align 再推一遍"规则说应该怎样"。两张表开始不一样的那一拍，就是代码出错的地方。
3. **归类**（只能归一类）：

| 类别 | 例子 | 怎么处理 |
|---|---|---|
| 复位、disable 写错 | 模型没随复位清空，中途复位后带着旧状态误报；复位条件极性写反；复位线为 X 时断言没有被关掉 | 修代码（第 4 步） |
| 建模 bug | 计数器差一拍或差一；同拍处理顺序与本行 Switches 写的不一致；队列出队、入队顺序错；回绕、饱和写错；数组下标用错了携带编号的信号；代码里多了 Property 引用不出来的检查（反向检查、"别处不得出现"），删掉它 | 修代码 |
| 对齐写错 | 代码的推迟拍数与 signal_map 的 Align 不一致（conventions.md 第 7 节）；把 comb 信号当成晚一拍的用了 | 修代码 |
| 连接写错 | bind 连的信号、切片与 signal_map 的 Signal 不一致；端口位宽、数组元素类型不对 | 修代码 |
| **需要语义修改** | 要让检查通过，只能放宽条件、加例外、调大阈值、改 Switches 的读法、关掉检查；本行没定的同拍先后、复位、例外正是失败的原因；或者你认为规则本身写错了 | **转 pending**（第 5 步），问题以"需要语义修改："开头 |
| **映射疑似错误** | 问题出在映射本身：信号不是 doc 的那个概念、Align 或 Width 填错、本行 Map_Keys 里少了一个需要的概念（不管 signal_map 里有没有；包括代码用别的概念拼了"等价前提"来顶替缺的那个） | **转 pending**（第 5 步），问题以"映射疑似错误："开头；缺概念写成"映射疑似错误：缺概念 <名>"。修复模式下 `remap` 会被工具拒绝（它要求 Status=mapped），不要用 |

判断是不是实现修复，问一句：**改完之后，checker 检查的是不是仍然是这一行 Property、Preconditions、Switches、Threshold 写的同一件事？** 是，就是实现修复。检查的内容变了，哪怕只变了一点，就是语义修改。代码里多出来的、Property 里引用不出来的检查（conventions.md 第 4 节第 2、3 条），删掉它属于实现修复：删掉以后 checker 检查的正是 Property 写的那件事。反过来，要补一个缺的条件才能改对，就不是实现修复。

4. **修代码**（只在前四类时）。只改这一行的 Artifact 文件。chk_uvm_pkg.sv 这种多行共用的文件，只改这一行的 tracker 类和 chk_env 里属于它的那几行。别的文件一个字节都不动，scaffold 生成的文件除外（重新运行 `scaffold` 得到的内容不变）。改动其他文件，lint 报 `s3/out-of-scope-edit`。
   - **复核**：用改好的代码把第 1 步的窗口再推一遍，失败消失的原因必须正是第 3 步找到的那个实现错误。如果窗口里 DUT 的行为按这一行写的规则其实是违规的，说明你的"修复"是在拟合 DUT：撤回它，改走第 5 步。
   - **登记**：`python3 <chkgen> set checkers --dir=<chk> --as-stage=3 --key=Chk_ID=<Chk_ID> --set=Status=generated`（Form、Artifact 不变）。然后跳到第 6 步。
5. **转 pending**（后两类时）。裁判已经判定这个 checker 是错的，所以不能让它保持原样继续报错：
   - 把这一行的代码删到只剩一行注释 `// TODO(pending:<Chk_ID>) <一句话原因>`。独占文件的，整个文件就是这一行；chk_uvm_pkg.sv 里，只删它的 tracker 类和 chk_env 里属于它的那几行，在原处留这一行注释。不能留下 `a_<ID>`，否则 lint 报 `s3/pending-active`。
   - `python3 <chkgen> set checkers --dir=<chk> --as-stage=3 --key=Chk_ID=<Chk_ID> --set=Status=pending`（Form、Artifact 不变）。
   - `python3 <chkgen> pending --dir=<chk> --as-stage=3 --chk=<Chk_ID> --ref='<Spec_Ref>' --question='需要语义修改：<要改什么、为什么>'`，映射问题写成 `--question='映射疑似错误：<哪个 Concept、窗口里哪一拍的哪个值说明它不对>'`。问题只写一行。
6. **scaffold、lint。** 重新运行 `scaffold`，再运行 `lint --stage=3`：与这一行有关的 ERROR 为 0。

## 3. 报告必须写

- 归类（上表六类之一）；
- 证据：首次失败的拍号，窗口里起决定作用的那几拍的 Concept 和取值；第 1、2 步的两张推导表在哪一拍分开；
- 修代码时：改动前后的代码行（只贴改动的那几行），以及一句话说明改动后检查的仍是哪条 Property、哪个 Switch；
- 转 pending 时：登记的问题原文；需要语义修改的，写要改哪条语义列、相关 doc 原文（`sections --show` 查到的）；映射疑似错误的，写哪个 Concept、依据是什么。

## 4. 禁止事项

| 你可能会想 | 实际情况 |
|---|---|
| "前提再加一个条件就不报了" | 前提来自 Preconditions。代码里的前提比 Preconditions 多了条件，就是在改语义 |
| "阈值调大一点、等待拍数放宽一拍" | 阈值只来自 Threshold。觉得 doc 的值不对：需要语义修改，转 pending |
| "这个场景是特例，加个 `if` 跳过" | 例外就是语义修改，除非 Switches 里写了它 |
| "缺的那个概念，用别的信号拼一个等价的条件" | 等价前提也是改语义；缺概念是映射问题：修复模式下不能 `remap`（要求 Status=mapped），转 pending，问题写"映射疑似错误：缺概念 <名>" |
| "读一下 RTL 的判定逻辑，照着它写就对了" | RTL 只用来确认端口名和时序对齐。照 RTL 写，checker 只是在复述 DUT |
| "换一个看起来更合适的信号" | 信号由 signal_map 决定；它不对就是映射疑似错误，转 pending |
| "把断言注释掉、或用 chk_on 关掉，Status 留着 generated" | 关掉检查是语义修改。走第 5 步：删到只剩 TODO 注释，并且 `Status=pending` 加登记问题 |
| "顺手把别的 ID 也改好" | 只改这一行的文件和这一行的代码 |
