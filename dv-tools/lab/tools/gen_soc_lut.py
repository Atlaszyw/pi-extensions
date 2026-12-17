#!/usr/bin/env python3
"""Generate lab/src_soc/rtl/soc_lut.sv: a 256-entry byte substitution ROM.
lut(i) = ((i * 29 + 7) ^ (i >> 3)) & 0xFF -- the TB reference model uses the
same formula. With --bug-index N, entry N gets a one-bit error under
`ifdef BUG_HARD_LUT (marked for strip_bugs.py)."""
import argparse


def lut(i):
    return ((i * 29 + 7) ^ (i >> 3)) & 0xFF


def main():
    p = argparse.ArgumentParser()
    p.add_argument("out")
    p.add_argument("--bug-index", type=lambda s: int(s, 0), required=True)
    a = p.parse_args()
    lines = [
        "// soc_lut: byte substitution ROM used by the transform stage",
        "module soc_lut (",
        "  input  logic [7:0] idx,",
        "  output logic [7:0] val",
        ");",
        "  always_comb begin",
        "    unique case (idx)",
    ]
    for i in range(256):
        v = lut(i)
        if i == a.bug_index:
            lines += ["`ifdef BUG_HARD_LUT",
                      "      8'h%02x: val = 8'h%02x;   // ANSWER:BUG_HARD_LUT" % (i, v ^ 0x10),
                      "`else",
                      "      8'h%02x: val = 8'h%02x;" % (i, v),
                      "`endif"]
        else:
            lines.append("      8'h%02x: val = 8'h%02x;" % (i, v))
    lines += ["    endcase", "  end", "endmodule", ""]
    open(a.out, "w").write("\n".join(lines))


if __name__ == "__main__":
    main()
