# Hierarchy Recognition Patterns

## Direct Instantiation
```systemverilog
module_type #(.param(val)) instance_name (.port(signal), ...);
```
Single instance, no generate wrapper. Most basic form.

## Generate-For Array
```systemverilog
for (genvar i = 0; i < N; i++) begin : label
  module_type #(.index(i)) inst (.port(arr[i]), ...);
end
```
N instances. Hierarchical path: `top.label[0].inst`, `top.label[1].inst`, ...

## Generate-If Conditional
```systemverilog
if (PARAM > 0) begin : block
  module_type #(...) inst (...);
end else begin
  always_comb begin /* safe defaults */ end
end
```
Instance exists only when PARAM > 0. Else-block must provide safe defaults matching interface contract.

## Documenting Hierarchy

For each instance, record:
- Instance name → hierarchical path
- Module type
- Conditional flag (if generate-if)
- Parameter overrides (what differs from default?)
- Else-block behavior (if conditional and absent)
