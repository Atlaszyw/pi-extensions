class chk;
  virtual lab_if m_vif;
  cfg_t cfg;
  task run();
    if (m_vif.out_valid && !cfg.vif.in_ready)
      `uvm_error("CHK", "handshake broken")
  endtask
endclass
