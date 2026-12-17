// lab_pipe: valid/ready in -> 2-stage transform pipeline -> 4-deep FIFO -> valid/ready out
//
//   s1: register the accepted (data, tag)
//   s2: data' = rotl4(data) ^ {4{tag}} ^ aux, where aux is the low nibble of
//       the most recent tag==4'hF payload (0 after reset)
//   FIFO: pointer-based occupancy for empty, `count` for full
module lab_pipe (
  input  logic        clk,
  input  logic        rst_n,
  // input side
  input  logic        in_valid,
  output logic        in_ready,
  input  logic [15:0] in_data,
  input  logic [3:0]  in_tag,
  // output side
  output logic        out_valid,
  input  logic        out_ready,
  output logic [15:0] out_data,
  // perf: consecutive cycles the head entry waited on out_ready
  output logic [1:0]  perf_wait
);

  // ------------------------------------------------------------ pipeline
  logic        s1_valid, s2_valid;
  logic [15:0] s1_data, s2_data;
  logic [3:0]  s1_tag, s2_aux, tag_q;
  logic        s1_en, s2_en, push, pop;
  logic        full;
  logic [2:0]  count;

  assign push     = s2_valid && !full;
  assign s2_en    = !s2_valid || push;
  assign s1_en    = !s1_valid || s2_en;
  assign in_ready = s1_en;

  // tag seen on the input bus last cycle
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) tag_q <= 4'h0;
    else        tag_q <= in_tag;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      s1_valid <= 1'b0;
      s1_data  <= 16'h0;
      s1_tag   <= 4'h0;
    end else if (s1_en) begin
      s1_valid <= in_valid;
      if (in_valid) begin
        s1_data <= in_data;
`ifdef BUG_MISMATCH
        s1_tag  <= (count == 3'd3) ? tag_q : in_tag;   // ANSWER:BUG_MISMATCH DIV:tb_top.dut.s1_tag
`else
        s1_tag  <= in_tag;
`endif
      end
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      s2_valid <= 1'b0;
      s2_data  <= 16'h0;
    end else if (s2_en) begin
      s2_valid <= s1_valid;
      if (s1_valid)
        s2_data <= {s1_data[11:0], s1_data[15:12]} ^ {4{s1_tag}} ^ {12'h0, s2_aux};
    end
  end

  // aux: low nibble of the last tag-F payload
  always_ff @(posedge clk) begin
`ifndef BUG_XPROP
    if (!rst_n)
      s2_aux <= 4'h0;
    else
`endif
    if (s2_en && s1_valid && s1_tag == 4'hF)
      s2_aux <= s1_data[3:0];   // ANSWER:BUG_XPROP DIV:tb_top.dut.s2_aux
  end

  // ------------------------------------------------------------ FIFO
  logic [15:0] mem [4];
  logic [2:0]  wr_ptr, rd_ptr;          // extra bit: occupancy = wr_ptr - rd_ptr
  logic        empty, rd_block;
  logic [1:0]  wait_cnt;

  assign empty = (wr_ptr == rd_ptr);
  assign full  = (count == 3'd4);
  assign pop   = out_valid && out_ready;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      wr_ptr <= 3'd0;
      rd_ptr <= 3'd0;
    end else begin
      if (push) begin
        mem[wr_ptr[1:0]] <= s2_data;
        wr_ptr <= wr_ptr + 3'd1;
      end
      if (pop)
        rd_ptr <= rd_ptr + 3'd1;
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n)
      count <= 3'd0;
    else begin
      case ({push, pop})
        2'b10:   count <= count + 3'd1;
`ifdef BUG_HANG
        2'b01:   count <= (count == 3'd4) ? count : count - 3'd1;   // ANSWER:BUG_HANG DIV:tb_top.dut.count
`else
        2'b01:   count <= count - 3'd1;
`endif
        default: count <= count;
      endcase
    end
  end

  // head-of-line wait counter (saturating), exported for performance probes
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n)
      wait_cnt <= 2'd0;
    else if (out_valid && !out_ready)
      wait_cnt <= (wait_cnt == 2'd3) ? 2'd3 : wait_cnt + 2'd1;
    else
      wait_cnt <= 2'd0;
  end
  assign perf_wait = wait_cnt;

`ifdef BUG_PROTO
  assign rd_block  = (wait_cnt == 2'd2);   // ANSWER:BUG_PROTO DIV:tb_top.dut.rd_block
`else
  assign rd_block  = 1'b0;
`endif
  assign out_valid = !empty && !rd_block;
  assign out_data  = mem[rd_ptr[1:0]];

endmodule
