# Handshake Protocol Reference

How to identify and document handshake protocols from RTL signal behavior.

## Protocol Decision Tree

```
Port group includes ready/accept output?
├── YES → Active handshake
│   ├── Both valid and ready → Valid-Ready
│   │   ├── Ready depends on valid → AXI-Stream (valid independent)
│   │   └── Ready independent → Simple Valid-Ready
│   └── Ready only (no valid) → APB-style (2-phase: setup, access)
├── NO → Implicit handshake or no handshake
    ├── Module has busy output → Busy-gated valid
    ├── Module has fixed-cycle timing → Fixed-latency
    └── Neither → Valid-only (fire-and-forget)
```

## Protocol Documentation Template

For each port group, document:
1. Protocol type
2. Who drives which signals
3. Handshake rules with RTL line evidence
4. Timing diagram (ASCII art)

### Example: Valid-Only with Busy Gate
```
Ports: r_v_i (producer→module), busy_o (module→producer)
Rules:
  1. r_v_i must be 1-cycle pulse (bp_cce_dir_segment.sv:322)
  2. r_v_i only accepted when busy_o=0 (FSM must be in READY)
  3. No explicit ready/acknowledge from module
Timing:
  clk   _/‾\_/‾\_/‾\_/‾\_/‾\_
  busy  ‾‾‾‾\_______________/‾‾‾
  r_v   ________/‾‾\___________
  data  XXXXXXXX╳══╳XXXXXXXXXX
```

### Example: Valid-Ready
```
Ports: valid_i (producer→consumer), ready_o (consumer→producer), data_i (producer→consumer)
Rules:
  1. Transfer when valid_i && ready_o at same posedge
  2. valid_i must remain asserted until handshake
  3. ready_o CAN depend on valid_i (AXI rule)
Timing:
  clk    _/‾\_/‾\_/‾\_/‾\_/‾\_
  valid  ____/‾‾‾‾‾‾‾‾\_______
  ready  _/‾‾‾‾‾‾‾‾‾‾‾\_______
  data   XXXX╳════════╳XXXXXX
```

## Signal Dependency Analysis

For each handshake, check:
- Does valid depend on ready? (AXI violation if yes)
- Does ready depend on valid? (Allowed)
- Is ready registered or combinational? (Combinational = same-cycle response)
- Can ready deassert while valid is high before handshake? (AXI violation)
