# E-CLKRST：时钟、复位、电源

- `clkrst`：时钟频率和频率比、复位的施加和释放；
- 生命周期注入器（`Kind=injector`）：由 L4 调用。在随机时刻（可以按 probe 指向的状态加权）施加复位，等待复位释放后通知 base vseq 重新启动引擎和服务。每个场景的 `reset_safe` 决定它能否被打断。

运行中途复位**不要**做成某个场景里的 L2 步骤。这样做只能覆盖这一个场景的状态，而注入器可以覆盖所有 reset_safe 场景的所有状态。

```
Infra_ID=rst_inj Kind=injector Entry=E-CLKRST Interfaces=rst_n
Policies=assert_at:{RANDOM,ON_STATE}:RANDOM;hold_cycles:[1:16]:1
```
