---
name: ral-backdoor-four-pitfalls
description: backdoor 会改 mirror、依赖路径权限、写了可能不生效、不触发副作用
category: tb
tags: [ral, backdoor, debug]
source: https://blogs.synopsys.com/vip-central/2015/01/06/using-uvm-register-model/ ; 通用经验
---

**规则**：(1) `peek()`/`poke()` 内部无条件调 `do_predict`，会更新 mirror。(2) HDL 路径要仿真器开启读写访问权限（PLI/ACC 或 debug access），开局用 `uvm_hdl_check_path` 或 `uvm_reg_mem_hdl_paths_seq` 统一校验。(3) poke 返回 `UVM_IS_OK` 不代表值保持住：写到 wire，或写到下一拍会被组合逻辑重算的触发器，会立刻被覆盖。(4) backdoor 不产生总线事务，DUT 的写触发副作用（启动、清中断）不发生，monitor 和显式 predictor 也看不到。

**原因**：这些现象都表现为"状态 OK、mirror 也对，但 DUT 行为不对"，很难定位。单个 bit field 的路径写错，会导致整个寄存器的 backdoor 读返回 NOT_OK。

**怎么用**：backdoor 只用于初始化、快速检查、读取难以前门访问的状态，不拿来触发功能。路径最好由 IP-XACT 等寄存器描述自动生成。
