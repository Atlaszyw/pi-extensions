// 写法样例 uvm_comp。全部 Form=uvm_comp 的检查类放在 checkers/gen/chk_uvm_pkg.sv 这一个文件里：每行一个
// tracker 类，chk_env 继承环境类、在 build_phase 创建 tracker、在 connect_phase 订阅 monitor。不改环境源文件；
// smoke 时工具自动加 +uvm_set_type_override=<env_class>,chk_env。
//
// 假想的 env.toml：env_class="demo_env"  env_pkg="demo_env_pkg"  monitors=["env.in_mon.ap", "env.out_mon.ap"]
//   monitor 类里是 `uvm_analysis_port #(demo_item) ap;`，demo_item 定义在 demo_item_pkg 里：读 monitor 类找到
//   端口的事务类型和它所在的 package，一并 import。demo_item 的字段：rst（monitor 在复位期间发的事务为 1）、
//   id（4 位）、tag（8 位）。
// 两个假想的行：
//   CHK_ORD_902  Form=uvm_comp  Property=同一 id 的完成顺序与接收顺序一致；完成不得早于接收。
//   CHK_ONCE_902 Form=uvm_comp  Property=每个被接收的 tag 恰好完成一次；仿真结束时没有未完成的 tag。
//
// 要点：
// - 类方法里用带标签的立即断言 `a_<ID>: assert (...) else chk_fail(...)` 和 `c_<ID>: cover (...)`。
// - chk_register / chk_on 在 build_phase 里各调一次，结果存进 on_；关闭时 write_* 直接返回。
// - 复位：monitor 的事务能看出复位时（这里 rst=1；有的环境用一种事件类型表示复位）清空账本。
// - 不同 monitor 的 write 在同一拍内谁先谁后没有保证。规则对同拍先后敏感、事务又不带拍号时，改用 sva_bind。
package chk_uvm_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import chk_pkg::*;
  import demo_env_pkg::*;   // <env_pkg>
  import demo_item_pkg::*;  // monitor 端口事务类型所在的 package

  // 每个被订阅的 monitor 端口一个 imp 后缀；整个包只声明一次，各 tracker 共用
  `uvm_analysis_imp_decl(_in)
  `uvm_analysis_imp_decl(_out)

  // ---------------------------------------------------------------- CHK_ORD_902（§87）
  class chk_ord_902_tracker extends uvm_component;
    `uvm_component_utils(chk_ord_902_tracker)
    uvm_analysis_imp_in  #(demo_item, chk_ord_902_tracker) in_imp;
    uvm_analysis_imp_out #(demo_item, chk_ord_902_tracker) out_imp;
    bit       on_;
    bit [7:0] order [bit [3:0]][$];  // 每个 id 一个队列：按接收顺序排的 tag

    function new(string name, uvm_component parent);
      super.new(name, parent);
      in_imp  = new("in_imp", this);
      out_imp = new("out_imp", this);
    endfunction

    function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      chk_register("CHK_ORD_902");
      on_ = chk_on("CHK_ORD_902");
    endfunction

    function void write_in(demo_item t);
      if (!on_) return;
      if (t.rst) begin
        order.delete();
        return;
      end
      if (!order.exists(t.id)) order[t.id] = {};
      order[t.id].push_back(t.tag);
    endfunction

    function void write_out(demo_item t);
      bit pending;
      if (!on_) return;
      if (t.rst) begin
        order.delete();
        return;
      end
      pending = order.exists(t.id) && order[t.id].size() != 0;
      c_CHK_ORD_902: cover (pending);
      if (pending) chk_act("CHK_ORD_902");
      // Property"完成顺序与接收顺序一致；完成不得早于接收"
      a_CHK_ORD_902: assert (pending && order[t.id][0] == t.tag)
        else chk_fail("CHK_ORD_902", !pending
                      ? $sformatf("id=%0d tag=%0d completed with nothing outstanding", t.id, t.tag)
                      : $sformatf("id=%0d tag=%0d completed, expected tag=%0d (oldest)", t.id, t.tag, order[t.id][0]));
      if (pending) void'(order[t.id].pop_front());
    endfunction
  endclass

  // ---------------------------------------------------------------- CHK_ONCE_902（§86）
  class chk_once_902_tracker extends uvm_component;
    `uvm_component_utils(chk_once_902_tracker)
    uvm_analysis_imp_in  #(demo_item, chk_once_902_tracker) in_imp;
    uvm_analysis_imp_out #(demo_item, chk_once_902_tracker) out_imp;
    bit on_;
    bit open [bit [7:0]];  // 已接收、未完成的 tag

    function new(string name, uvm_component parent);
      super.new(name, parent);
      in_imp  = new("in_imp", this);
      out_imp = new("out_imp", this);
    endfunction

    function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      chk_register("CHK_ONCE_902");
      on_ = chk_on("CHK_ONCE_902");
    endfunction

    function void write_in(demo_item t);
      if (!on_) return;
      c_CHK_ONCE_902: cover (!t.rst);  // 前提：一个请求被接收（复位事务不算）
      if (t.rst) begin
        open.delete();
        return;
      end
      chk_act("CHK_ONCE_902");
      open[t.tag] = 1'b1;
    endfunction

    function void write_out(demo_item t);
      if (!on_ || t.rst) return;
      // Property"恰好完成一次"：不重复、不凭空
      a_CHK_ONCE_902: assert (open.exists(t.tag))
        else chk_fail("CHK_ONCE_902", $sformatf("completion of tag %0d which is not outstanding (duplicate or never accepted)",
                                                t.tag));
      open.delete(t.tag);
    endfunction

    // 收尾检查写在 check_phase（早于所有 final 块）
    function void check_phase(uvm_phase phase);
      bit [7:0] k;
      super.check_phase(phase);
      if (!on_) return;
      // Property"仿真结束时没有未完成的 tag"
      a_CHK_ONCE_902_eot: assert (open.size() == 0)
        else begin
          void'(open.first(k));
          chk_fail("CHK_ONCE_902", $sformatf("end of test: %0d accepted tag(s) never completed, e.g. tag %0d", open.size(), k));
        end
    endfunction
  endclass

  // ---------------------------------------------------------------- 替换原环境类的 chk_env
  class chk_env extends demo_env;  // <env_class>
    `uvm_component_utils(chk_env)
    chk_ord_902_tracker  ord_902;
    chk_once_902_tracker once_902;

    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction

    function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      ord_902  = chk_ord_902_tracker::type_id::create("ord_902", this);
      once_902 = chk_once_902_tracker::type_id::create("once_902", this);
    endfunction

    // env.toml 的 monitors 从 test 往下写（env.in_mon.ap）；chk_env 就是那个 env，去掉第一段：in_mon.ap
    function void connect_phase(uvm_phase phase);
      super.connect_phase(phase);
      in_mon.ap.connect(ord_902.in_imp);
      out_mon.ap.connect(ord_902.out_imp);
      in_mon.ap.connect(once_902.in_imp);
      out_mon.ap.connect(once_902.out_imp);
    endfunction
  endclass
endpackage
