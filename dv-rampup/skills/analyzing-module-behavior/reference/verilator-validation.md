# Verilator Validation: Behavior Analysis Claims

> **Shared setup reference**: See `reference/verilator-setup.md` for Verilator compilation, testbench skeleton, and common patterns.

---

## What Static Analysis Claims

Phase 2 produces these claims that Verilator can ground-truth:

| Claim | Validation Method |
|-------|-------------------|
| Pipeline depth = N cycles | Count clock edges from valid-in to valid-out |
| Backpressure root cause is X | Force the condition, observe stall |
| Handshake type is Y | Monitor signal dependencies over time |
| Throughput = 1 per N cycles | Measure inter-transaction gap |
| Write completes in 1 cycle | Write in cycle C, read back in cycle C+1 |

## Testbench Template

```cpp
#include "V<dut_top>.h"
#include "verilated.h"
#include "verilated_vcd_c.h"
#include <iostream>
#include <cstdlib>
#include <cassert>

// === Config: fill from Phase 2 analysis ===
#define EXPECTED_READ_LATENCY  {{rows_per_set_lp + 1}}
#define EXPECTED_WRITE_LATENCY 1
#define READY_STATE_VALUE      {{ready_state_encoding}}

uint64_t main_time = 0;
V<dut_top>* dut;
VerilatedVcdC* tfp;

auto tick = [](int n = 1) {
    for (int i = 0; i < n; i++) {
        dut->clk_i = 0; dut->eval(); tfp->dump(main_time++);
        dut->clk_i = 1; dut->eval(); tfp->dump(main_time++);
    }
};

void reset() {
    dut->reset_i = 1; tick(10); dut->reset_i = 0; tick(1);
}

#define CHECK(cond, msg) if(!(cond)) { std::cerr << "FAIL @" << main_time << ": " << msg << std::endl; exit(1); }

int main(int argc, char** argv) {
    Verilated::commandArgs(argc, argv);
    dut = new V<dut_top>;
    Verilated::traceEverOn(true);
    tfp = new VerilatedVcdC;
    dut->trace(tfp, 99);
    tfp->open("dump.vcd");

    reset();

    // === Test 1: Validate Read Latency ===
    int wait_init = 0;
    while (dut->busy_o && wait_init++ < 1000) tick();  // wait for INIT to finish
    CHECK(!dut->busy_o, "Stuck in INIT");

    // Issue read
    dut->r_v_i = 1;
    dut->cmd_i = {{rdw_op_encoding}};
    dut->addr_i = 0x1000;
    tick(1);
    dut->r_v_i = 0;

    // Measure cycles until sharers_v_o asserts
    int latency = 0;
    while (!dut->sharers_v_o && latency < 100) { tick(); latency++; }
    CHECK(dut->sharers_v_o, "sharers_v_o never asserted");
    CHECK(latency == EXPECTED_READ_LATENCY,
          ("Read latency mismatch: expected " + std::to_string(EXPECTED_READ_LATENCY) +
           " got " + std::to_string(latency)).c_str());
    std::cout << "PASS: Read latency = " << latency << " (expected " << EXPECTED_READ_LATENCY << ")" << std::endl;
    tick(1);
    CHECK(!dut->sharers_v_o, "sharers_v_o stayed asserted > 1 cycle (should be 1-cycle pulse)");

    // === Test 2: Validate Write Latency ===
    while (dut->busy_o) tick();
    dut->w_v_i = 1;
    dut->cmd_i = {{wde_op_encoding}};
    dut->lce_i = 0;
    dut->way_i = 0;
    tick(1);
    dut->w_v_i = 0;
    CHECK(!dut->busy_o, "busy asserted after write (should complete in 1 cycle)");
    std::cout << "PASS: Write completes in 1 cycle" << std::endl;

    // === Test 3: Validate Backpressure ===
    // Issue read, verify busy_o asserts
    dut->r_v_i = 1; dut->cmd_i = {{rdw_op_encoding}}; tick(1); dut->r_v_i = 0;
    CHECK(dut->busy_o, "busy_o NOT asserted during multi-cycle read");
    // Assert r_v_i while busy — should be ignored
    dut->r_v_i = 1; tick(1); dut->r_v_i = 0;
    // Wait for read to finish
    while (dut->busy_o) tick();
    std::cout << "PASS: Backpressure (busy_o) asserts during read" << std::endl;

    // === Test 4: Validate Throughput ===
    // Issue two back-to-back reads (when allowed), measure gap
    int gap_start = main_time;
    dut->r_v_i = 1; dut->cmd_i = {{rdw_op_encoding}}; tick(1); dut->r_v_i = 0;
    while (!dut->sharers_v_o) tick();
    tick(1); // consume sharers
    while (dut->busy_o) tick();
    // Issue second read
    dut->r_v_i = 1; dut->cmd_i = {{rdw_op_encoding}}; tick(1); dut->r_v_i = 0;
    while (!dut->sharers_v_o) tick();
    int gap_end = main_time;
    int gap = (gap_end - gap_start) / 2; // 2 edges per cycle
    std::cout << "INFO: Back-to-back read gap = " << gap << " edges (~" << gap/2 << " cycles)" << std::endl;

    std::cout << "\n=== ALL TESTS PASSED ===" << std::endl;

    dut->final();
    tfp->close();
    delete tfp;
    delete dut;
    return 0;
}
```

## Compile & Run

```bash
verilator --cc --trace --build -j \
  -I<dut>/include \
  --top-module <dut_top> \
  <dut>/rtl/*.sv \
  --exe tb_validate_behavior.cpp \
  -Gnum_core_p=<N> -Gnum_cce_p=<M>

./obj_dir/V<dut_top> +trace
gtkwave dump.vcd  # inspect waveforms if any test fails
```

## Discrepancy Resolution

| If Verilator says... | Your Phase 2 claim... | Action |
|---|---|---|
| Latency = N (differs) | Latency = M | Re-count registers. Off-by-one is common. Check SRAM read latency (1 vs 2 cycles). |
| bus_o never asserts | Backpressure exists | Check FSM states. Maybe read completes in 1 cycle under your params. |
| sharers_v_o stays high | 1-cycle pulse | Output is level, not pulse. Update handshake classification. |
| Write takes 2 cycles | Write takes 1 | Check if FSM enters a write state vs staying in READY. |
```
