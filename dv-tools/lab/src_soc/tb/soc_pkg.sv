package soc_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"

  // reference byte substitution, same formula the ROM was generated from
  function automatic bit [7:0] ref_lut(bit [7:0] i);
    return 8'((({24'h0, i} * 29 + 7) ^ ({24'h0, i} >> 3)) & 32'hFF);
  endfunction

  class soc_item extends uvm_sequence_item;
    rand bit [15:0] data;
    rand bit [3:0]  tag;
    rand int unsigned gap;
    int port;
    constraint c_gap { gap dist {0 := 5, 1 := 3, 3 := 2}; }
    `uvm_object_utils_begin(soc_item)
      `uvm_field_int(data, UVM_ALL_ON)
      `uvm_field_int(tag,  UVM_ALL_ON)
    `uvm_object_utils_end
    function new(string name = "soc_item"); super.new(name); endfunction
  endclass

  class soc_seq extends uvm_sequence #(soc_item);
    `uvm_object_utils(soc_seq)
    int unsigned n = 200;
    function new(string name = "soc_seq"); super.new(name); endfunction
    task body();
      repeat (n) begin
        req = soc_item::type_id::create("req");
        start_item(req);
        if (!req.randomize()) `uvm_fatal("SEQ", "randomize failed")
        finish_item(req);
      end
    endtask
  endclass

  class soc_driver extends uvm_driver #(soc_item);
    `uvm_component_utils(soc_driver)
    virtual soc_if vif;
    int port;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    task drive(bit v, bit [15:0] d, bit [3:0] t);
      if (port == 0) begin vif.p0_valid <= v; vif.p0_data <= d; vif.p0_tag <= t; end
      else           begin vif.p1_valid <= v; vif.p1_data <= d; vif.p1_tag <= t; end
    endtask
    function bit ready();
      return port == 0 ? vif.p0_ready : vif.p1_ready;
    endfunction
    task run_phase(uvm_phase phase);
      drive(0, 0, 0);
      @(posedge vif.rst_n);
      forever begin
        seq_item_port.get_next_item(req);
        repeat (req.gap) @(posedge vif.clk);
        drive(1, req.data, req.tag);
        do @(posedge vif.clk); while (!ready());
        drive(0, req.data, req.tag);
        seq_item_port.item_done();
      end
    endtask
  endclass

  class soc_monitor extends uvm_monitor;
    `uvm_component_utils(soc_monitor)
    virtual soc_if vif;
    bit is_out;
    uvm_analysis_port #(soc_item) ap;
    function new(string name, uvm_component parent);
      super.new(name, parent);
      ap = new("ap", this);
    endfunction
    task run_phase(uvm_phase phase);
      forever begin
        @(posedge vif.clk);
        if (!vif.rst_n) continue;
        if (!is_out) begin
          if (vif.p0_valid && vif.p0_ready) send(vif.p0_data, vif.p0_tag, 0);
          if (vif.p1_valid && vif.p1_ready) send(vif.p1_data, vif.p1_tag, 1);
        end else if (vif.out_valid && vif.out_ready) begin
          if ($isunknown(vif.out_data))
            `uvm_error("SCB", $sformatf("X_ON_DATA out_data=%h", vif.out_data))
          send(vif.out_data, 0, 0);
        end
      end
    endtask
    function void send(bit [15:0] d, bit [3:0] t, int p);
      soc_item it = soc_item::type_id::create("mon_t");
      it.data = d; it.tag = t; it.port = p;
      ap.write(it);
    endfunction
  endclass

  `uvm_analysis_imp_decl(_in)
  `uvm_analysis_imp_decl(_out)

  class soc_scoreboard extends uvm_scoreboard;
    `uvm_component_utils(soc_scoreboard)
    uvm_analysis_imp_in  #(soc_item, soc_scoreboard) in_imp;
    uvm_analysis_imp_out #(soc_item, soc_scoreboard) out_imp;
    bit [15:0] exp_q[$];
    int unsigned n_in, n_out;
    function new(string name, uvm_component parent);
      super.new(name, parent);
      in_imp = new("in_imp", this);
      out_imp = new("out_imp", this);
    endfunction
    function void write_in(soc_item t);
      exp_q.push_back({ref_lut(t.data[15:8]), ref_lut(t.data[7:0])} ^ {4{t.tag}});
      n_in++;
    endfunction
    function void write_out(soc_item t);
      bit [15:0] exp;
      n_out++;
      if (exp_q.size() == 0) begin
        `uvm_error("SCB", $sformatf("UNEXPECTED output #%0d data=%h", n_out, t.data))
        return;
      end
      exp = exp_q.pop_front();
      if (t.data !== exp)
        `uvm_error("SCB", $sformatf("MISMATCH output #%0d exp=%h got=%h", n_out, exp, t.data))
    endfunction
  endclass

  class soc_env extends uvm_env;
    `uvm_component_utils(soc_env)
    uvm_sequencer #(soc_item) sqr0, sqr1;
    soc_driver     drv0, drv1;
    soc_monitor    in_mon, out_mon;
    soc_scoreboard scb;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    function void build_phase(uvm_phase phase);
      virtual soc_if vif;
      if (!uvm_config_db#(virtual soc_if)::get(this, "", "vif", vif))
        `uvm_fatal("ENV", "no vif")
      sqr0 = uvm_sequencer#(soc_item)::type_id::create("sqr0", this);
      sqr1 = uvm_sequencer#(soc_item)::type_id::create("sqr1", this);
      drv0 = soc_driver::type_id::create("drv0", this);
      drv1 = soc_driver::type_id::create("drv1", this);
      in_mon  = soc_monitor::type_id::create("in_mon", this);
      out_mon = soc_monitor::type_id::create("out_mon", this);
      scb = soc_scoreboard::type_id::create("scb", this);
      drv0.vif = vif; drv1.vif = vif; drv1.port = 1;
      in_mon.vif = vif; out_mon.vif = vif; out_mon.is_out = 1;
    endfunction
    function void connect_phase(uvm_phase phase);
      drv0.seq_item_port.connect(sqr0.seq_item_export);
      drv1.seq_item_port.connect(sqr1.seq_item_export);
      in_mon.ap.connect(scb.in_imp);
      out_mon.ap.connect(scb.out_imp);
    endfunction
  endclass

  class soc_test extends uvm_test;
    `uvm_component_utils(soc_test)
    soc_env env;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    function void build_phase(uvm_phase phase);
      env = soc_env::type_id::create("env", this);
    endfunction
    task run_phase(uvm_phase phase);
      soc_seq s0 = soc_seq::type_id::create("s0");
      soc_seq s1 = soc_seq::type_id::create("s1");
      phase.raise_objection(this);
      fork
        begin
          fork
            s0.start(env.sqr0);
            s1.start(env.sqr1);
          join
          wait (env.scb.n_out == s0.n + s1.n);
        end
        begin
          #300us;
          `uvm_fatal("TIMEOUT", $sformatf("no progress: sent=%0d received=%0d",
                     env.scb.n_in, env.scb.n_out))
        end
      join_any
      disable fork;
      phase.drop_objection(this);
    endtask
  endclass
endpackage
