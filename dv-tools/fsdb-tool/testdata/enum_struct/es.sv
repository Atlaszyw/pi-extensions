`timescale 1ns/1ps
package es_pkg;
  typedef enum logic [1:0] {IDLE = 0, RUN = 2, DONE = 3} st_e;
  typedef struct packed { logic [3:0] a; st_e s; logic b; } pk_t;
  typedef struct { logic [7:0] x; st_e s; } up_t;
  typedef struct { logic [7:0] d [2]; logic v; } sa_t;
endpackage
module es;
  import es_pkg::*;
  logic clk = 0;
  always #5 clk = ~clk;
  st_e st; pk_t pk; up_t up; st_e arr [2]; pk_t pka [2]; logic [7:0] mem [2];
  logic [7:0] memd [1:0]; logic [3:0][7:0] pm; sa_t sa; st_e [1:0] pe;
  initial begin
    st = IDLE; pk = '0; up.x = 0; up.s = IDLE; arr[0] = IDLE; arr[1] = RUN;
    pka[0] = '0; pka[1] = '0; mem[0] = 8'h11; mem[1] = 8'h22;
    memd[1] = 8'h33; memd[0] = 8'h44; pm = 32'h01020304; sa.d[0] = 8'h55; sa.d[1] = 8'h66; sa.v = 1;
    pe[1] = RUN; pe[0] = IDLE;
    #10 st = RUN; pk.a = 4'h5; pk.s = DONE; pk.b = 1; up.x = 8'h3c; up.s = RUN; pka[1].s = RUN;
    #10 st = st_e'(1); pk.a = 4'bx01x;
    #10 st = st_e'(2'bx0);
    #10 st = DONE;
    #10 $finish;
  end
  initial begin $fsdbDumpfile("es.fsdb"); $fsdbDumpvars(0, es, "+all"); end
endmodule
