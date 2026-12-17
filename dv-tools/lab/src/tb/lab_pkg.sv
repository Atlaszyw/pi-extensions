package lab_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"

  class lab_item extends uvm_sequence_item;
    rand bit [15:0] data;
    rand bit [3:0]  tag;
    rand int unsigned gap;
    constraint c_gap { gap dist {0 := 6, 1 := 3, 2 := 1}; }
    `uvm_object_utils_begin(lab_item)
      `uvm_field_int(data, UVM_ALL_ON)
      `uvm_field_int(tag,  UVM_ALL_ON)
    `uvm_object_utils_end
    function new(string name = "lab_item"); super.new(name); endfunction
  endclass

  class lab_seq extends uvm_sequence #(lab_item);
    `uvm_object_utils(lab_seq)
    int unsigned n = 200;
    function new(string name = "lab_seq"); super.new(name); endfunction
    task body();
      repeat (n) begin
        req = lab_item::type_id::create("req");
        start_item(req);
        if (!req.randomize()) `uvm_fatal("SEQ", "randomize failed")
        finish_item(req);
      end
    endtask
  endclass

  class in_driver extends uvm_driver #(lab_item);
    `uvm_component_utils(in_driver)
    virtual lab_if vif;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    task run_phase(uvm_phase phase);
      vif.in_valid <= 1'b0;
      @(posedge vif.rst_n);
      forever begin
        seq_item_port.get_next_item(req);
        repeat (req.gap) @(posedge vif.clk);
        vif.in_valid <= 1'b1;
        vif.in_data  <= req.data;
        vif.in_tag   <= req.tag;
        do @(posedge vif.clk); while (!vif.in_ready);
        vif.in_valid <= 1'b0;
        seq_item_port.item_done();
      end
    endtask
  endclass

  // Samples one side of the DUT: in (valid/ready/data/tag) or out (valid/ready/data)
  class lab_monitor extends uvm_monitor;
    `uvm_component_utils(lab_monitor)
    virtual lab_if vif;
    bit is_out;
    uvm_analysis_port #(lab_item) ap;
    function new(string name, uvm_component parent);
      super.new(name, parent);
      ap = new("ap", this);
    endfunction
    task run_phase(uvm_phase phase);
      forever begin
        @(posedge vif.clk);
        if (!vif.rst_n) continue;
        if (!is_out && vif.in_valid && vif.in_ready) begin
          lab_item t = lab_item::type_id::create("in_t");
          t.data = vif.in_data; t.tag = vif.in_tag;
          ap.write(t);
        end
        if (is_out && vif.out_valid && vif.out_ready) begin
          lab_item t = lab_item::type_id::create("out_t");
          if ($isunknown(vif.out_data))
            `uvm_error("SCB", $sformatf("X_ON_DATA out_data=%h", vif.out_data))
          t.data = vif.out_data;
          ap.write(t);
        end
      end
    endtask
  endclass

  `uvm_analysis_imp_decl(_in)
  `uvm_analysis_imp_decl(_out)

  class lab_scoreboard extends uvm_scoreboard;
    `uvm_component_utils(lab_scoreboard)
    uvm_analysis_imp_in  #(lab_item, lab_scoreboard) in_imp;
    uvm_analysis_imp_out #(lab_item, lab_scoreboard) out_imp;
    bit [15:0] exp_q[$];
    bit [3:0]  aux;
    int unsigned n_in, n_out, n_err;
    function new(string name, uvm_component parent);
      super.new(name, parent);
      in_imp = new("in_imp", this);
      out_imp = new("out_imp", this);
    endfunction
    // reference model: rotl4(data) ^ {4{tag}} ^ aux; aux <= data[3:0] on tag F
    function void write_in(lab_item t);
      exp_q.push_back({t.data[11:0], t.data[15:12]} ^ {4{t.tag}} ^ {12'h0, aux});
      if (t.tag == 4'hF) aux = t.data[3:0];
      n_in++;
    endfunction
    function void write_out(lab_item t);
      bit [15:0] exp;
      n_out++;
      if (exp_q.size() == 0) begin
        `uvm_error("SCB", $sformatf("UNEXPECTED output #%0d data=%h", n_out, t.data))
        return;
      end
      exp = exp_q.pop_front();
      if (t.data !== exp) begin
        n_err++;
        `uvm_error("SCB", $sformatf("MISMATCH output #%0d exp=%h got=%h", n_out, exp, t.data))
      end
    endfunction
  endclass

  class lab_env extends uvm_env;
    `uvm_component_utils(lab_env)
    uvm_sequencer #(lab_item) sqr;
    in_driver      drv;
    lab_monitor    in_mon, out_mon;
    lab_scoreboard scb;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    function void build_phase(uvm_phase phase);
      virtual lab_if vif;
      if (!uvm_config_db#(virtual lab_if)::get(this, "", "vif", vif))
        `uvm_fatal("ENV", "no vif")
      sqr     = uvm_sequencer#(lab_item)::type_id::create("sqr", this);
      drv     = in_driver::type_id::create("drv", this);
      in_mon  = lab_monitor::type_id::create("in_mon", this);
      out_mon = lab_monitor::type_id::create("out_mon", this);
      scb     = lab_scoreboard::type_id::create("scb", this);
      drv.vif = vif; in_mon.vif = vif; out_mon.vif = vif;
      out_mon.is_out = 1;
    endfunction
    function void connect_phase(uvm_phase phase);
      drv.seq_item_port.connect(sqr.seq_item_export);
      in_mon.ap.connect(scb.in_imp);
      out_mon.ap.connect(scb.out_imp);
    endfunction
  endclass

  class lab_test extends uvm_test;
    `uvm_component_utils(lab_test)
    lab_env env;
    function new(string name, uvm_component parent); super.new(name, parent); endfunction
    function void build_phase(uvm_phase phase);
      env = lab_env::type_id::create("env", this);
    endfunction
    task run_phase(uvm_phase phase);
      lab_seq seq = lab_seq::type_id::create("seq");
      phase.raise_objection(this);
      fork
        begin
          seq.start(env.sqr);
          wait (env.scb.n_out == seq.n);
        end
        begin
          #200us;
          `uvm_fatal("TIMEOUT", $sformatf("no progress: sent=%0d received=%0d",
                     env.scb.n_in, env.scb.n_out))
        end
      join_any
      disable fork;
      phase.drop_objection(this);
    endtask
  endclass
endpackage
