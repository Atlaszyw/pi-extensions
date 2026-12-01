# E-STREAM：流式源与汇

- 源（`stream_src`）：负责速率整形，knob 包括 burst_len、idle_len、包长分布；
- 汇（`stream_sink`）：负责背压，knob 包括 ready 模式 {ALWAYS, RANDOM, BURST, STUCK} 和 ready 占空比。

注入：损坏数据、提前或缺失 EOP，通过 item 的 INJECT 字段实现。
