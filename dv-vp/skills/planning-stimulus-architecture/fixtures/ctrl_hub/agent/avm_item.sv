// generated: Avalon-MM agent (slave/responder: the TB plays memory)
class avm_item extends uvm_sequence_item;
  rand bit [31:0]   address;
  rand bit [31:0]   readdata;
  rand int unsigned waitrequest_cycles;
  rand int unsigned readdatavalid_latency;
  constraint c_wait_legal { waitrequest_cycles <= 16; }
  `uvm_object_utils(avm_item)
  function new(string name = "avm_item"); super.new(name); endfunction
endclass
