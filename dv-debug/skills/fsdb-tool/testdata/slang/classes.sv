// slang_db class-index test design. Lines the tests look up end with "// L:<name>".
package tpkg;
  class base_sb;
    int match_cnt;
    int q[$];
    function void write(int v);
      match_cnt++;                                       // L:w_inc
      q.push_back(v);                                    // L:w_push
    endfunction
  endclass
  class my_sb extends base_sb;
    int miss;
    function void check(int a, int b);
      if (a != b) miss = miss + 1;                       // L:c_miss
      match_cnt += 0;                                    // L:c_inc
    endfunction
  endclass
  class ext_sb;
    int miss;
    extern function void g();
  endclass
  function void ext_sb::g();
    miss = 7;                                            // L:ext_g
  endfunction
  class item;
    rand bit [7:0] addr;
  endclass
  class seq;
    function void body(item t);
      t.addr = 8'h10;                                    // L:s_addr
    endfunction
  endclass
endpackage

module top;
  import tpkg::*;
  my_sb s = new;
endmodule
