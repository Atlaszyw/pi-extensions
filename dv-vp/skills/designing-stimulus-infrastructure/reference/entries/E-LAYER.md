# E-LAYER：分层协议翻译

`translator` 是运行在下层 sequencer 上的翻译 seq，从上层 sequencer 拉取 item，再拆分成下层 item。监测侧需要配一个重组 monitor。

knob：拆分方式、分片边界、分片间隔。注入可以发生在任一层：上层用上层 item 的 INJECT 字段，下层用下层 item 的 INJECT 字段。
