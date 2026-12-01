// 写法样例 LAT（精确或有界的时延承诺）。Form=sva_bind，过程式：A 发生时记下"到期拍 + 期望值"，到期那拍核对 B。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_LAT_901  Spec_Ref=§92
//   Property=通道 c 的取数发起拍为 t、所选表项为 e 时，第 t+N 拍 rd_req[c]=1 且 rd_tag[c] 等于表项 e 的 tag。
//   Preconditions=第 t 拍 fetch_go[c]=1。  Threshold=1@§92  Switches=exact=yes@§92
//   signal_map（全部 comb）：
//     取数发起 -> fetch_go（4）     取数表项 -> fetch_ent（3x4）   表项 tag -> ent_tag（4x8）
//     读请求   -> rd_req（4）       读请求 tag -> rd_tag（4x4）
//
// 要点：
// - N 来自 Threshold，用 chk_max() 读进变量，可被 +CHK_LAT_901_MAX=<n> 覆盖；所以不能写成 `##N`
//   （##N 要求编译期常数）。改用拍号 + 队列，N=0 也成立。
// - "恰好第 N 拍"只要求第 N 拍出现 B，不等于"别的拍不得出现 B"。只有本行 Property / Switches 明确这样写时
//   （"仅当""只在""此前不得"），才另加一条 a_<ID>_<后缀> 检查，并在它旁边的注释里引用 Property 的那句话。
// - Threshold 是 csr:<NAME>@§x 时，不用 chk_max：把映射好的 `CSR <NAME>` 端口的当前值当作 N。前提只写本行
//   Preconditions 里写了的条件（例如它写了"<NAME>≠0"就照写）；Spec_Quote 里有、Preconditions 里没有的规定
//   不自己加进前提，缺了它检查就不对时，这一行 pending。
// - 队列、关联数组只在过程块里用立即断言判定；并发断言里不要引用它们。
module chk_lat_901_rd_req (
  input logic       clk,
  input logic       rst_n,
  input logic [3:0] fetch_go,       // 取数发起（4，comb）
  input logic [2:0] fetch_ent [4],  // 取数表项（3x4，comb）
  input logic [3:0] ent_tag [8],    // 表项 tag（4x8，comb）
  input logic [3:0] rd_req,         // 读请求（4，comb）
  input logic [3:0] rd_tag [4]      // 读请求 tag（4x4，comb）
);
  import chk_pkg::*;

  typedef struct {
    longint unsigned due;  // 应当核对 B 的拍号
    logic [3:0]      tag;  // A 那一拍记下的期望值
  } exp_t;

  bit              on_;
  int              n_;          // Threshold 1@§92
  longint unsigned cyc;         // 复位释放后的拍号
  exp_t            pend [4][$]; // 每个通道一个待核对队列

  initial begin
    chk_register("CHK_LAT_901");
    on_ = chk_on("CHK_LAT_901");
    n_  = chk_max("CHK_LAT_901", 1);
  end

  // 时钟沿上读到的是本拍（沿前）的值：DUT 和环境都在时钟沿用非阻塞赋值更新
  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      cyc = 0;
      foreach (pend[c]) pend[c].delete();
    end else begin
      for (int c = 0; c < 4; c++) begin
        // 1. 登记本拍的前提 A（Preconditions"第 t 拍 fetch_go[c]=1"）
        c_CHK_LAT_901: cover (fetch_go[c] === 1'b1);
        if (fetch_go[c] === 1'b1) begin
          chk_act("CHK_LAT_901");
          pend[c].push_back('{due: cyc + longint'(n_), tag: ent_tag[fetch_ent[c]]});
        end
        // 2. 核对本拍到期的期望（先登记后核对，N=0 时就在 A 的同一拍核对）
        //    Switches exact=yes：B 必须正好在第 N 拍。若为"至多 N 拍"（exact=no），改成：due 之前任一拍见到 B
        //    就出队，到 due 仍未见到才失败。
        while (pend[c].size() != 0 && pend[c][0].due <= cyc) begin
          a_CHK_LAT_901: assert (rd_req[c] === 1'b1 && rd_tag[c] === pend[c][0].tag)
            else chk_fail("CHK_LAT_901", $sformatf("ch=%0d: %0d cycle(s) after fetch rd_req=%b rd_tag=%0d, expected 1/%0d",
                                                  c, n_, rd_req[c], rd_tag[c], pend[c][0].tag));
          void'(pend[c].pop_front());
        end
      end
      cyc++;
    end
  end
endmodule

bind demo_dut chk_lat_901_rd_req u_chk_lat_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .fetch_go  (fetch_go),
  .fetch_ent (fetch_ent),
  .ent_tag   (ent_tag),
  .rd_req    (rd_req),
  .rd_tag    (rd_tag)
);
