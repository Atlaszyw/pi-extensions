# Parameter Classification

## External Parameters
**Recognition**: No default or placeholder default. Supplied by parent.
```systemverilog
parameter `BSG_INV_PARAM(tag_sets_p)  // NO default
```

## Derived Localparams
**Recognition**: `localparam` with expression RHS.
```systemverilog
localparam rows_per_set_lp = `BSG_CDIV(num_lce_p, 2);
localparam lg_assoc_lp = `BSG_SAFE_CLOG2(assoc_p);
```
**Key check**: Does expression ever produce 0? (zero-width array hazard).

## Parameter Override Patterns
| Pattern | Purpose |
|---------|---------|
| `.num_lce_p(num_core_p)` | Segment-specific override |
| `.tag_sets_p(BSG_CDIV(sets, num_cce))` | CCE-specific derived value |
| `.width_p(row_width_lp)` | Computed width for child |

## Safety Parameters
```systemverilog
localparam num_cacc_lp = (num_cacc_p == 0) ? 1 : num_cacc_p;
```
Prevents zero-width arrays when parameter is 0.
