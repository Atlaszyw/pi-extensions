// generated: doorbell agent (valid/ready, master)
class db_item extends uvm_sequence_item;
  rand bit [3:0]    qid;
  rand int unsigned delay;
  constraint c_delay_legal { delay <= 32; }
  `uvm_object_utils(db_item)
  function new(string name = "db_item"); super.new(name); endfunction
endclass
