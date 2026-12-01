// generated: status sink agent (valid/ready, slave)
class sts_item extends uvm_sequence_item;
  bit [7:0]         code;
  rand int unsigned ready_delay;
  `uvm_object_utils(sts_item)
  function new(string name = "sts_item"); super.new(name); endfunction
endclass
