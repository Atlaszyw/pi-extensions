all: fixture.fsdb

fixture.fsdb: fixture.sv
	vcs -full64 -sverilog -kdb -lca -debug_access+all fixture.sv -o simv -l comp.log
	./simv -l run.log

clean:
	rm -rf simv simv.daidir csrc fixture.fsdb* *.log ucli.key novas* verdiLog
