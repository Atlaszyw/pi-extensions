// Standalone runtime check of the generated chk_pkg (display variant); see chk_pkg_runtime_vcs.log.
// Run with: +CHK_OFF=CHK_DISP_001,CHK_ONCE_001 +CHK_ARB_001_MAX=3
module chk_pkg_runtime_tb;
  import chk_pkg::*;
  initial begin
    chk_register("CHK_ARB_001");
    chk_register("CHK_DISP_001");
    chk_register("CHK_ONCE_001");
    #5 chk_fail("CHK_ARB_001", "first failure");
    #7 chk_fail("CHK_ARB_001", "second failure (counted, not printed)");
    chk_act("CHK_ARB_001"); chk_act("CHK_ARB_001"); chk_act("CHK_ARB_001");
    chk_act("CHK_ONCE_001"); chk_act("CHK_ONCE_001");
    foreach (registered[id])
      $display("RT chk_on(%s)=%0d", id, chk_on(id));
    $display("RT chk_on(CHK_ARB_001) again=%0d, chk_on(CHK_DISP_001) again=%0d", chk_on("CHK_ARB_001"), chk_on("CHK_DISP_001"));
    $display("RT chk_max(CHK_ARB_001,10)=%0d", chk_max("CHK_ARB_001", 10));
    $display("RT chk_max(CHK_ONCE_001,10)=%0d", chk_max("CHK_ONCE_001", 10));
    $finish;
  end
endmodule
