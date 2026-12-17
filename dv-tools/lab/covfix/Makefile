CM = line+cond+fsm+tgl+branch+assert

all: covfix.vdb

covfix.vdb: covfix_pkg.sv covfix.sv
	vcs -full64 -sverilog -cm $(CM) -cm_dir covfix.vdb covfix_pkg.sv covfix.sv -o simv -l comp.log
	./simv -cm $(CM) -cm_name t_a -l run_a.log
	./simv -cm $(CM) -cm_name t_b +MODE=1 -l run_b.log
	./simv -cm $(CM) -cm_name t_c +MODE=2 -l run_c.log
	urg -dir covfix.vdb -format text -report urg_all -log urg_all.log

clean:
	rm -rf simv simv.daidir csrc covfix.vdb urg_all *.log ucli.key novas* verdiLog
