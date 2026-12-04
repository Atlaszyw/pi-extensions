---
name: scoreboard-timeout-drain-forgivable-windows
description: 每笔期望带超时，结束时队列须空，复位/切换窗口内的期望标"宽恕"
category: tb
tags: [scoreboard, timeout, reset]
source: https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf ; https://dvcon-proceedings.org/wp-content/uploads/systemverilog-frameworkstm-scoreboard-an-open-source-implementation-using-uvm.pdf
---

**规则**：(1) 每个期望表项带截止时间，或有全局兜底超时，超时即报错。(2) check_phase 检查期望队列和 fifo 为空，未匹配项逐笔打印。(3) 配置变更、低功耗切换、复位、错误注入前后窗口内入队的期望打 "uncertain" 标记，这些表项超时或缺失时不报错，但晚到的游离输出仍要报。

**原因**：没有超时的 scoreboard 被未匹配项悄悄填满，到仿真结束才失败，离现场已很远。不处理不确定窗口，就只能每次模式切换时关比较、清队列，这些窗口里的行为就完全没被检查。

**怎么用**：没有元数据机制时，最低限度是"变化事件"发生时关闭比较、清空数据结构，之后重新同步。配对时两笔相关事务同时在手，跨接口覆盖（A 口某类输入对应 X 口某类输出）在这里采样最方便。

**相关**：scoreboard-carrier-object-metadata, scoreboard-must-prove-it-compared, end-of-test-phase-ready-to-end-drain
