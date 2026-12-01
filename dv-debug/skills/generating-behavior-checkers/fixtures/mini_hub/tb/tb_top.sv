module tb_top;
  logic clk = 0, rst_n = 0, en = 1, push = 0, prio0 = 0, prio1 = 0;
  logic [1:0] req = 0, gnt;
  logic lane_busy, disp, done;
  always #5 clk = ~clk;  // period 10
  mini_hub u_dut (.*);
  initial begin
    #25 rst_n = 1;
    #20 push = 1; #10 push = 0;
    #200 $finish;
  end
endmodule
