// covq fixture: a covergroup declared in a package (instance column = the package).
package covfix_pkg;
  covergroup pcg with function sample(bit v);
    cp_v: coverpoint v;
  endgroup
endpackage
