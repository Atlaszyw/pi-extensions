// A package that is not in the sources, and a module that is not either.
module err import missing_pkg::*; (input logic clk, input logic rst_n, input logic go, output logic q);
  logic busy_q, x_q;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) x_q <= 1'b0;
    else begin
      x_q    <= go;
      busy_q <= go;
      x_q    <= MISSING_CONST;
    end
  ip_core u_ip (.clk(clk), .q(q));
endmodule
