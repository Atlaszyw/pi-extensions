// generated: peer-engine agent (slave/responder), one instance per engine
class eng_item extends uvm_sequence_item;
  rand bit [1:0]    op;
  rand int unsigned ready_delay;
  rand int unsigned done_delay;
  rand int unsigned idle_release_delay;
  `uvm_object_utils(eng_item)
  function new(string name = "eng_item"); super.new(name); endfunction
endclass
