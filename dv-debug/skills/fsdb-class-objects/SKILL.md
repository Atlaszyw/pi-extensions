---
name: fsdb-class-objects
description: Use when you need the value of a SystemVerilog class variable — a UVM component member (scoreboard counter, state), a transaction field, or any class object property — at a time in a finished simulation that has an FSDB, instead of adding $display and rerunning.
---

# fsdb-class-objects (`objq`)

Class members (`sb.match_cnt`, `item.addr`) are not RTL signals, but if the simulation dumped
class objects, `objq` reads them from the same FSDB. It needs no Verdi license and starts no
fsdbq server: only `g++` and Verdi's FsdbReader, which it uses to build a small reader,
`fsdbobj`, on first use. Times and values as in fsdb-tool; RTL signals stay fsdbq's.

## 1. Check the FSDB has objects

```
obj_list cwd=<dir> fsdb=novas.fsdb                           # object  class  uvm_path  born  fields
obj_list cwd=<dir> fsdb=novas.fsdb class='$unit.my_sb'       # substring filters, case-sensitive: class, grep
```

`objq <cmd>` is the MCP tool `obj_<cmd>`, its words the parameters as in fsdb-tool's "Call it":
the tables below write calls as objq commands (`objq fields F my_sb@1 @25000ps` is
`obj_fields fsdb=F object=my_sb@1 at=25000ps`). Without the MCP tools, run them as written:
`objq` is a command of the dv-tools package, on PATH once it is installed.

`(none)` under the header = nothing was dumped: use section 2.

## 2. Enable the dump (rerun the simulation)

UVM components — compile with `-lca -debug_access+all +define+UVM_VERDI_COMPWAVE`, run with `+UVM_VERDI_TRACE=COMPWAVE`.

Any class — compile with `-lca -debug_access+all`, and in the testbench:

```systemverilog
initial $fsdbDumpClassObjectByFile("obj.config", "+object_level=2");   // next to $fsdbDumpvars
```
```
*uvm_pkg*.uvm_component
*<your_class>*
```

`obj.config` has one wildcard per line, matching package.class (no comments in the file):
the first line dumps UVM components (with inherited fields such as `m_name`), the second your
own class, e.g. `*my_item*`.

`+object_level=2` also records objects referenced by a dumped object as objects of their own,
so handle fields can be followed; without it a referenced object may be missing from the FSDB.

## 3. Query

Names: `my_sb@1` (class + creation index; `pa::item@1` if two packages have `item`) or the UVM
path `uvm_test_top.env.sb.match_cnt`. Inherited fields work with or without `super.`.
The one RTL name objq takes is `--clk`, a 1-bit clock (`tb_top.clk`): `sample` edges, `cyc`
terms, the `rel` column.

| Question | Command |
|---|---|
| Which objects / when born | `objq list F --class my_item -b 15ns -e 25ns` (`--class my_item` also matches the UVM factory registry; exact: `--class '$unit.my_item'`) |
| All fields of one object at t | `objq fields F my_sb@1 @25000ps` → `field width value` (`@T` is required; a UVM path names the object too) |
| Field value at t | `objq value F my_sb@1.match_cnt @25000ps` |
| Several objects at once | `objq value F my_sb@1.match_cnt my_item@3.data @30000ps` |
| Field changes | `objq changes F my_sb@1.match_cnt -b 0 -e 40ns` → `time<TAB>value` (`40000ps<TAB>32'h00000004`) |
| First time field == v | `objq find F my_sb@1.match_cnt --eq 3` |
| Field per clock | `objq sample F --clk tb_top.clk my_sb@1.match_cnt -e 40ns` (value just before the edge) |
| Clock table filtered by a field | `objq sample F --clk tb_top.clk --when 'my_sb@1.match_cnt == 3' my_sb@1.match_cnt` |
| Follow a handle field | `objq value F my_sb@1.last.addr @25000ps` → `my_sb@1.last.addr (=my_item@2.addr)<TAB>8'h10` |
| Where a field changes in the code | `objq writers F my_sb@1.match_cnt` → `class method file:line statement`: every assignment, `++`/`+=` and queue method on it in the class's methods (and its base classes'), from the design's sources (`simv.daidir` beside the FSDB, `--kdb DIR`; slang, no license). Works for queues too, which the FSDB does not hold. UVM base classes need `FSDBQ_UVM` |

Handle fields hold the target object name (`my_item@2`) or `null`. Only `value` dereferences
`a.handle.field`; `changes`/`find`/`sample` exit 1 (the command does not apply to a handle chain) with a hint — read the handle with
`changes`, then query the target object by name. A field of an object before its birth prints
empty in `value`/`sample`; `changes`/`find` of an object born inside the window start at its birth.

objq and fsdbq each refuse the other's names with exit 1, before any license is taken: an RTL
name in objq gets the `fsdbq` command as `try:`, an object field (or `fsdbq objs`) in fsdbq the
`objq` one; both kinds in one call need two calls. In fsdbq a UVM path exits 2 with
`# note: not an RTL name; class object fields (UVM paths included) are read by objq`.
Unknown name: exit 2 with close matches (ambiguous names list every candidate).

## 4. Limits

- Direct members only: queues, dynamic/associative arrays and nested contents are not recorded;
  handles are just names (strings).
- An object exists only from creation; earlier times are empty.
- Needs the dump enabled at simulation time (section 2). VCS only; encrypted VIPs are not dumped.
- Exit 3 = the helper `fsdbobj` could not be built or run (needs `g++` and Verdi's FsdbReader
  under VERDI_HOME; stderr says why, `OBJQ_DEBUG=1` adds the compiler output). A read-only tool
  dir builds in `~/.cache/objq/`; otherwise set `OBJQ_BUILDDIR=<writable dir>`. Exit 4 = the FSDB
  cannot be opened, or an internal error.

## 5. Fallback when the data was not dumped: UCLI rerun

Same seed and plusargs, compile with `-debug_access+all+class`, then `./simv -ucli -i q.tcl +ntb_random_seed=... <plusargs>`:

```tcl
run 1000ns                      ;# stops BEFORE the events at that time run
puts [get {uvm_pkg::uvm_top.m_children["uvm_test_top"].m_children["env"].m_children["sb"].match_cnt}]
stop -file sb.sv -line 120 -condition {cnt == 3}   ;# line breakpoint instead of time
run
puts [get {...}]
quit
```

| Pitfall | Instead |
|---|---|
| `get` of `q.size()` fails (no method calls) | read the members; count in Tcl |
| Global `stop -condition` on a class member is unreliable | `stop -file F -line N -condition {...}` |
| `run t` stops before time-t events | `run t+1` (or stop at a line) |
