# pyslang Usage for RTL Analysis

`pyslang` is the Python binding for [slang](https://github.com/MikePopoloski/slang), an MIT-licensed C++ SystemVerilog frontend. It can parse, lint, elaborate, and statically analyze RTL — no simulator required. The ramp-up phases use it to make structural claims (ports, parameters, signals, always blocks, FSM registers) *mechanical* instead of grep-guessed. This file is verified against pyslang 11.0.0 / slang release/11.0 on Python 3.10–3.14.

## When to use pyslang vs. reading the RTL

| Task | pyslang | Read RTL directly |
|---|---|---|
| Port inventory, resolved parameter values (`$clog2` evaluated) | ✅ definitive — no regex, no missed continuation lines | fallback only |
| Signal catalog (every declared `logic`/`net`, with type + array dims) | ✅ mechanical — Phase 4 Pass 1 needs every signal | error-prone by eye |
| always/always_ff/always_comb block list with line numbers | ✅ mechanical | manual |
| FSM registers: localparam state decls, `case(state)` sites | ✅ locates them with line numbers | manual |
| Syntax error / lint diagnostics | ✅ free | — |
| Handshake dependency check ("does ready depend on valid?") | ✅ via analysis sensitivity lists | manual |
| Transaction semantics, why, designer intent | ❌ | ✅ always |

**Rule:** use pyslang to *enumerate* (ports, signals, blocks, FSMs, dependencies); read RTL to *interpret* (what the enumerated things mean).

## Installation

```bash
pip install pyslang        # wheels for CPython 3.9–3.14, Linux/macOS/Windows
```
PEP-668 externally-managed systems: `python3 -m venv /tmp/pyslang-venv && /tmp/pyslang-venv/bin/pip install pyslang`.

## One-shot: compile, elaborate, and report diagnostics

The documented driver pattern (works on any slang CLI argument, e.g. include dirs / defines):

```python
import sys
from pyslang import driver, ast, syntax

d = driver.Driver()
d.addStandardArgs()
d.parseCommandLine('probe ' + ' '.join(sys.argv[1:]),   # argv[0] is skipped — pass a placeholder program name
                   driver.CommandLineOptions())
d.processOptions()
d.parseAllSources()
ok = d.runFullCompilation(quiet=True)                    # parses + elaborates + reports to console
comp = d.createCompilation()                             # the elaborated compilation
for diag in comp.getAllDiagnostics():
    print(diag.code, diag.isError())                     # lint result; None → clean
```

**Pitfall:** `parseCommandLine` drops the first token as the program name. Always prepend a dummy (`'probe ...'`) or it treats your file as the program name and finds no sources.

`comp.sourceManager` gives `getFileName(loc)`, `getLineNumber(loc)`, `getColumnNumber(loc)` for any symbol/range — every claim below can be cited with `file:line`.

## Ports, parameters, and localparams (Phase 1 §1, §2)

Symbol level, after elaboration — widths resolved, `$clog2` evaluated, `localparam` flagged:

```python
inst = comp.getRoot().topInstances[0]
body = inst.body
sm = comp.sourceManager
def loc(l): return f"{sm.getFileName(l)}:{sm.getLineNumber(l)}"

for p in body.portList:                                  # exact port inventory
    print(p.direction, p.name, p.type, loc(p.location))  # ArgumentDirection.In/Out, "logic[7:0]"
for p in body.parameters:
    print(p.name, "=", p.value, "localparam:", p.isLocalParam, loc(p.location))
```
`p.value` is the *elaborated* value — `localparam int IDX_W = $clog2(DEPTH)` prints `IDX_W = 3`. Use this to catch parameter-boundary defects (Phase 2 width laws) with real numbers.

## Signal catalog (Phase 4 Pass 1)

Every declared signal with type and packed/unpacked dimensions. Symbol-level visit yields `VariableSymbol`/`NetSymbol` only:

```python
class SigCollector:
    def __init__(self): self.sigs = []
    def __call__(self, obj):
        if isinstance(obj, ast.VariableSymbol):          # logic/reg/bit vars
            self.sigs.append((obj.name, str(obj.type), obj.location))

sc = SigCollector()
body.visit(sc)
for name, t, l in sc.sigs:
    print(name, t, loc(l))
```
Array types print as `logic[7:0]$[0:3][0:7]` (packed `$`, then unpacked dims) — distinguish memory (`mem[N][D]`) from scalar registers instantly.

## always blocks and case statements (Phase 1 §4/§6, Phase 4 Pass 2)

**Syntax-level visit** — visit the syntax tree root, NOT the symbol scope (symbol visit yields symbols only):

```python
tree = comp.getSyntaxTrees()[0]

class Collector:
    def __init__(self): self.always, self.cases, self.lparams = [], [], []
    def __call__(self, obj):
        if isinstance(obj, syntax.ProceduralBlockSyntax):   # always / always_ff / always_comb
            self.always.append((obj.keyword, obj.sourceRange))
        elif isinstance(obj, syntax.CaseStatementSyntax):   # case/casez/casex on any signal
            self.cases.append(obj.sourceRange)
        elif isinstance(obj, syntax.ParameterDeclarationSyntax):
            self.lparams.append(obj.sourceRange)

c = Collector()
tree.root.visit(c)                                   # <-- tree.root, not body
for kw, rng in c.always: print(kw, loc(rng.start))   # "always_ff", line number
for r in c.cases:      print("case", loc(r.start))
```
This gives Phase 1 the always-block inventory and every `case(...)` site — candidates for FSM registers even when the register is not named `state`. Count `always_comb` vs `always_ff` to catch `BlockingInAlwaysFF` style defects.

## Whole-tree JSON dump

```python
print(tree.root.to_json())     # full parse tree as JSON — one node per construct
```
Use as a fallback map when a construct has no dedicated helper — grep the JSON, find the node kind, then target it in a visitor.

## Expression / constant evaluation

```python
s = ast.ScriptSession()
s.eval("$clog2(8)")            # → 3
s.eval("(4'd5 + 3'd3) * 2")    # → 16 (SV literal semantics, four-state aware)
```
Useful to resolve width relations and to sanity-check constants when parameter values interact.

## Signal dependency check — "does X depend on Y?" (Phase 3 handshakes, Phase 4 Pass 3f)

The analysis pass computes real sensitivity lists and read sets:

```python
mgr = d.runAnalysis(comp)                                   # after elaboration
scope = mgr.getAnalyzedScope(comp.getRoot().topInstances[0].body)
for proc in scope.procedures:
    print(proc.analyzedSymbol.name,
          proc.sensitivityList.kind,                         # Explicit/Implicit
          [r.symbol.name for r in proc.sensitivityList.reads])  # e.g. ['clk','rst_n']
```
Verifies Phase 3 claims like "ready is combinational and does not depend on valid": if the procedure writing `ready` reads `valid`, the claim is wrong. This is the machine-checkable half of Pass 3f.

## Phase mapping

| Ramp-up phase | pyslang output feeds |
|---|---|
| Phase 1 (structural topology) | port inventory, resolved parameters, always-block inventory, `case` sites, CDC signal candidates |
| Phase 3 (behavior) | sensitivity/dependency verification for handshake and backpressure claims |
| Phase 4 (audit) | Pass 1 signal catalog (COVERED/GAP/DEAD), Pass 2 always-block inventory, Pass 3f dependency check |

## API gotchas (bindings are namespaced — not the README examples)

- `SyntaxTree` is `pyslang.syntax.SyntaxTree`; `Compilation`/`ScriptSession` are `pyslang.ast.*`; `Driver` is `pyslang.driver.Driver`; `SyntaxKind` is `pyslang.syntax.SyntaxKind`.
- `comp.isElaborated` is a **property**, not a method.
- `body.portList` (not `.ports`); `ParameterSymbol.value` (not `.getValue()`).
- Symbol-level `visit` yields symbols; syntax nodes require visiting `tree.root`.
- On a PEP-668 system use a venv; the driver pattern above works unchanged inside it.
