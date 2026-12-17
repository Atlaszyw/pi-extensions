// soc_xform: byte-wise LUT substitution, then fold the tag into every nibble.
module soc_xform (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        a_valid,
  input  logic [15:0] a_data,
  input  logic [3:0]  a_tag,
  input  logic [4:0]  a_seq,
  output logic        x_valid,
  output logic [15:0] x_data,
  output logic [4:0]  x_seq
);
  logic [7:0] hi_sub, lo_sub;

  soc_lut u_lut_hi (.idx(a_data[15:8]), .val(hi_sub));
  soc_lut u_lut_lo (.idx(a_data[7:0]),  .val(lo_sub));

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      x_valid <= 1'b0;
      x_data  <= 16'h0;
      x_seq   <= 5'd0;
    end else begin
      x_valid <= a_valid;
      if (a_valid) begin
        x_data <= {hi_sub, lo_sub} ^ {4{a_tag}};
        x_seq  <= a_seq;
      end
    end
  end
endmodule
