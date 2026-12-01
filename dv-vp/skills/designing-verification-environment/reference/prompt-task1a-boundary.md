# Task 1a: Boundary Layer — Subagent Prompt

## Chapters You Own

7.1.2 `<通用组件>` and 7.1.3 接口 Agent. Write nothing else.

## Inputs to Read

1. `docs/dv-mas/<module>/_work/00_interface_contracts.md` — the contracts
2. `docs/verif/<module>/stage4_tb_architecture.md` §1 (interface list and agent
   partitioning) and §7 (reuse boundary)

## 7.1.2 — the common-component table

Reproduce 表 7-1 with all seven columns:

| 通用组件 | 协议版本 | 发布版本 | 文件夹路径 | 通用组件来源 | 主要用途 | 特殊配置 |

Column by column:

- **协议版本** — derivable: the protocol from the interface contract. Fill it.
- **主要用途** — derivable: which interface this component drives or observes.
  Fill it.
- **特殊配置** — derivable when the contract records a restriction the standard
  protocol does not have (no interleaving, fixed burst type, one outstanding
  transaction). Fill it from the contract's Ordering and Protocol fields. If
  either of those is a `[NEEDS-DESIGNER:D<nn>]` placeholder, carry that same
  placeholder ID into 特殊配置. An unknown ordering is **not** the same as no
  restriction, and configuring VIP as unrestricted because nobody said otherwise
  is how a compliant-looking VIP masks a protocol the DUT actually violates.
- **发布版本**, **文件夹路径**, **通用组件来源** — organisational facts. There is
  no way to derive a vendor's release tag from RTL. Mark each
  `[NEEDS-TEAM:T<nn>]` and add the 附录 A row.

If `stage4_tb_architecture.md` §1 names a specific VIP, carry that name into the
通用组件 column. If it says only "off-the-shelf AXI VIP", the component name is
itself `[NEEDS-TEAM:T<nn>]`.

## 7.1.3 — one subsection per agent

For each agent, all seven bullets are mandatory. Silence is not an answer, and
neither is a bare `NA`: write `NA` only when an input **positively established**
there is nothing here — the passive-agent Driver bullet below is the model. When
no input carries the fact at all, that is a placeholder, not an `NA`.

1. **虚拟接口** — the virtual interface type and which contract it binds
2. **连接到 DUT 哪个接口** — the interface name from the contract, verbatim
3. **Sequence Item** — the main attributes. Derive them from the contract's
   Ports plus Transaction boundary: what one transaction carries
4. **配置** — the agent's main configuration knobs, active/passive included
5. **Driver** — must answer: how it obtains and responds to a sequence item;
   whether multiple threads are used and how they coordinate; whether it checks
   anything internally, e.g. in `check_phase`; and **whether it can be told to
   violate the protocol**. That last one is not optional and not a detail: task
   1c is deciding error-injection stimulus in parallel with you, and a driver
   that can only emit legal traffic silently makes every protocol-violation test
   it plans impossible. Answer `yes, via <mechanism>` or `no`, for every driver
6. **Monitor** — must answer: how a sequence item is assembled in the awkward
   cases (split transactions, out-of-order responses, interleaved channels);
   threading; internal checks
7. **Sequencer** — describe it only if it has behaviour of its own; otherwise
   state it is a plain sequencer

A passive agent still needs 1, 2, 3, 4, 6. Its Driver bullet reads
`NA — passive agent, no driver instantiated`.

Which agents are passive is not yours to decide from scratch:
`stage4_tb_architecture.md` §7 records the passive-monitor / active-agent split
for reuse at the subsystem level. Cite the §7 sentence for every agent you make
passive. If §7 is silent about an interface, the agent is active — a monitor-only
agent nobody chose cannot drive the stimulus task 1c is planning against it.

## Placeholders

`reference/placeholder-conventions.md`. In this chapter, almost every gap is
`[NEEDS-TEAM:T<nn>]`.

**Your ID band is `10`–`19`.** Mint no number outside it. Write a
`## 占位符待汇总` section at the end of your output file with one row per ID
**you** minted, in the 附录 A column format that reference file gives; task 3
merges those sections and cannot invent a row's content for you.

The `D0<n>` IDs you carry forward from `00_interface_contracts.md` into 特殊配置
are task 0's, not yours. Reuse the ID exactly and write **no** row for it — task
0 already wrote one. One question, one row.

## Output File (MANDATORY)

Write to: `docs/dv-mas/<module>/_work/1a_boundary.md`, with the chapter numbers
and titles exactly as `reference/dv-mas-sections.md` gives them.

## Gate-Check Criteria

- The number of agents equals the number of interface contracts. Fewer is
  allowed only with an explicit stated reason for each merge, naming which
  contracts merged and why one agent can serve both.
- Every active agent's Driver bullet answers how it obtains and responds to a
  sequence item. "drives the interface" is a FAIL.
- Every active agent's Driver bullet answers the protocol-violation question
  with `yes, via <mechanism>` or `no`. Silence is a FAIL — task 1c and task 2
  both read this answer, and an unanswered capability question is indistinguish-
  able from a `no` that nobody decided.
- Every agent's 连接到 DUT 哪个接口 bullet names an interface that exists in
  `00_interface_contracts.md`.
- Every 表 7-1 row has 协议版本 and 主要用途 filled from the contract — those two
  are always derivable, so a `[NEEDS-TEAM:T<nn>]` in either is a FAIL. 特殊配置
  is filled from the contract, or carries forward a `[NEEDS-DESIGNER:D<nn>]` from
  a placeholder Ordering/Protocol field. A blank 特殊配置, or one asserting "no
  special configuration" while **either** the contract's Ordering **or** its
  Protocol is a placeholder, is a FAIL.
- `## 占位符待汇总` is present, and has exactly one row per ID you minted —
  every ID in the `10`–`19` band that appears anywhere in your chapters has a
  row, and no row names an ID you never used. Carried-forward `D0<n>` IDs get no
  row. Write the heading with an empty table if you minted none.
- Every ID you minted is in the `10`–`19` band.
- Every `NA` in 7.1.3 names the input that positively established the absence,
  or is the passive-agent Driver bullet. An `NA` resting on an input's silence is
  a FAIL — that case is a `[NEEDS-TEAM:T<nn>]` or `[NEEDS-DESIGNER:D<nn>]`.
- Every agent is declared active or passive, and every passive one cites the
  `stage4_tb_architecture.md` §7 sentence that put it there. §7 records the
  passive-monitor / active-agent split precisely so this decision is not remade
  here; an uncited passive agent is this task overriding stage 4 silently.
