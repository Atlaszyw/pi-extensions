---
name: debug-hypothesis-before-waveform-time-box
description: 开波形前先写假设，约 90 分钟无进展就停下记录并求助
category: debug
tags: [debug, hypothesis, playbook, waveform]
source: https://silicontalksdv.blogspot.com/2026/04/how-i-debug-failing-regression-at-2am.html
---

**规则**：打开波形之前先写下：第一个错误的时间、TB 当时在做什么、怀疑的部件（DUT/driver/monitor/scoreboard）、支持和反对该假设的证据，以及要看的信号。波形只用来验证假设。同一个失败约 90 分钟仍排除不了任何假设，就停下，写"已知 / 已排除 / 当前最佳假设"，然后换人或求助。

**原因**：没有假设地翻波形，会淹没在数百万周期的信号历史里；失败的原因可能在二十万周期之前。写下已排除项，换人接手时不用重复劳动。

**怎么用**：失败定位后给个人 playbook 追加一条：症状、根因模式、识别方法、关键信号、新增的 directed test 名。以后遇到同类（地址回绕、复位缺口、采样相位错）能很快认出。波形的具体操作见 skill `debugging-with-waveforms`。
