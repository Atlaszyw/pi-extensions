// copy of personalize/skills/slang-lint/vcs-compat.f (dv-debug does not depend on the personalize package)
// slang command file: ignore VCS-only compile options so a VCS filelist can be fed to slang.
// Pass it BEFORE the VCS filelist:  slang -f vcs-compat.f -f files.f ...
// Rule syntax: --cmd-ignore <token>,<number of following words the option consumes>
//   -name=value   is matched by a rule on -name
//   +name+value   is matched by a rule on +name
//   +name=value and -name+value are matched only by the exact full token (add those yourself)
// Kept on purpose (slang understands them the same way): +incdir+ +define+ -y -v +libext+ -f -F
//   -timescale= -top -j -q

// would otherwise be misread as slang's -f / -C / -L and silently eat words
--cmd-ignore -full64,0
--cmd-ignore -fgp,0
--cmd-ignore -CFLAGS,1
--cmd-ignore -LDFLAGS,1

// flags with no argument (or with an =value part)
--cmd-ignore -sverilog,0
--cmd-ignore -kdb,0
--cmd-ignore -lca,0
--cmd-ignore -debug_all,0
--cmd-ignore -debug_pp,0
--cmd-ignore -debug,0
--cmd-ignore -debug_region,0
--cmd-ignore -R,0
--cmd-ignore -V,0
--cmd-ignore -notice,0
--cmd-ignore -nc,0
--cmd-ignore -line,0
--cmd-ignore -Mupdate,0
--cmd-ignore -Mdir,0
--cmd-ignore -xprop,0
--cmd-ignore -error,0
--cmd-ignore -suppress,0
--cmd-ignore -reportstats,0
--cmd-ignore -picarchive,0
--cmd-ignore -partcomp,0
--cmd-ignore -override_timescale,0
--cmd-ignore -debug_access+all,0
--cmd-ignore -debug_access+pp,0
--cmd-ignore -debug_access+r,0
--cmd-ignore -debug_access+class,0
--cmd-ignore -debug_acc+all,0
--cmd-ignore -debug_acc+pp,0

// options followed by one word
--cmd-ignore -ntb_opts,1
--cmd-ignore -l,1
--cmd-ignore -o,1
--cmd-ignore -P,1
--cmd-ignore -cm,1
--cmd-ignore -cm_dir,1
--cmd-ignore -cm_hier,1
--cmd-ignore -cm_name,1
--cmd-ignore -assert,1
--cmd-ignore -cpp,1
--cmd-ignore -cc,1
--cmd-ignore -ld,1
--cmd-ignore -ignore,1

// plus options (a rule on +name also covers +name+anything)
--cmd-ignore +vcs,0
--cmd-ignore +v2k,0
--cmd-ignore +vpi,0
--cmd-ignore +notimingcheck,0
--cmd-ignore +nospecify,0
--cmd-ignore +neg_tchk,0
--cmd-ignore +memcbk,0
--cmd-ignore +lint,0
--cmd-ignore +warn,0
--cmd-ignore +error,0
--cmd-ignore +cli,0
--cmd-ignore +systemverilogext,0
--cmd-ignore +verilog2001ext,0
--cmd-ignore +verilog1995ext,0
--cmd-ignore +sdfverbose,0
--cmd-ignore +plusarg_save,0
