# Verilator Setup & Shared Infrastructure

How to compile any RTL module with Verilator and run a C++ testbench against it. This file is referenced by per-skill validation documents.

## Quick Start

```bash
# Compile
verilator --cc --trace --build -j \
  -I<include_dir> \
  --top-module <dut_top> \
  <rtl_files...> \
  --exe <testbench>.cpp

# Run
./obj_dir/V<dut_top> +trace
```

## Minimal Testbench Skeleton

```cpp
#include "V<dut_top>.h"
#include "verilated.h"
#include "verilated_vcd_c.h"

int main(int argc, char** argv) {
    Verilated::commandArgs(argc, argv);
    V<dut_top>* dut = new V<dut_top>;

    Verilated::traceEverOn(true);
    VerilatedVcdC* tfp = new VerilatedVcdC;
    dut->trace(tfp, 99);
    tfp->open("dump.vcd");

    // --- Stimulus and checking here ---

    dut->eval();
    tfp->dump(main_time);

    delete dut;
    tfp->close();
    delete tfp;
    return 0;
}
```

## Signal Access

- `dut->clk_i = 1;` — drive input
- `dut->clk_i` — read current value
- `dut->rootp-><module>->__PVT__<signal>` — access internal signal (hierarchical)
- `dut-><signal>` — access top-level port

## Common Patterns

### Clock Toggle
```cpp
uint64_t main_time = 0;
auto tick = [&](int n = 1) {
    for (int i = 0; i < n; i++) {
        dut->clk_i = 0; dut->eval(); tfp->dump(main_time++);
        dut->clk_i = 1; dut->eval(); tfp->dump(main_time++);
    }
};
```

### Reset Sequence
```cpp
dut->reset_i = 1;
tick(10);  // hold reset
dut->reset_i = 0;
tick(1);   // release
```

### Assertion Check (C++ side)
```cpp
#define VERIFY(cond, msg) \
    if (!(cond)) { std::cerr << "FAIL @" << main_time << ": " << msg << std::endl; exit(1); }
```

### Cycle Counter for Latency Measurement
```cpp
int cycle_count = 0;
bool measuring = false;
// Start measuring when condition met
if (!measuring && /* start_condition */) { measuring = true; cycle_count = 0; }
// Count cycles
if (measuring) cycle_count++;
// Stop when finish condition met, check expected
if (measuring && /* finish_condition */) {
    measuring = false;
    VERIFY(cycle_count == EXPECTED, "Latency mismatch");
}
```

## Parameters

Verilator compiles with default parameter values. To override:
```bash
verilator ... -G<PARAM>=<value>
# e.g.: -Gnum_core_p=4 -Gicache_assoc_p=8
```
