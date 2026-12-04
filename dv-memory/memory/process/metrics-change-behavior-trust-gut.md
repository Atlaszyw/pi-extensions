---
name: metrics-change-behavior-trust-gut
description: 不设"每周测试数"硬目标；直觉说没准备好就具体化成待审计区域
category: process
tags: [metrics, gut-feel, signoff, behavior]
source: https://www.slideshare.net/slideshow/arm-validation-metrics/4775602
---

**规则**：不要给自己或团队设"每周测试数/仿真周期数"这类硬目标；指标是工具，不是全部答案。直觉说设计没准备好流片时，多半就是没准备好。

**原因**：Arm 验证指标演讲的备注指出，如果按每周跑的 cycles 或写的测试数来考核，测试或仿真的质量可能下降；指标不能取代资深者凭经验形成的主观判断，若直觉认为设计还没准备好，那很可能就是没准备好，应把指标结果与判断一起权衡。

**怎么用**：不安时把它具体化成待审计的区域（哪个特性、哪类场景），针对它补审计或补测试，而不是直接签字。

**相关**：red-flag-coverage-100-all-green, signoff-multi-evidence-checklist
