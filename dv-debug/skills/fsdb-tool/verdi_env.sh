# Sourced by fsdbq and covq: load the Verdi environment for pynpi.
# Sets py (the Python to run) and exports VERDI_HOME, PYTHONPATH and
# LD_LIBRARY_PATH. On failure prints why and returns 1; the caller picks the
# exit code. Set who=<tool name> before sourcing for the messages.
# Verdi comes from VERDI_HOME (or NOVAS_HOME); if neither is set, ~/.bashrc
# is sourced to find it. FSDBQ_LICENSE overrides the license server(s): when
# several are listed and NPI checkout stalls, name only the one serving NPI.
if [ -z "${VERDI_HOME:-}${NOVAS_HOME:-}" ]; then
	source ~/.bashrc >/dev/null 2>&1
fi
export VERDI_HOME=${VERDI_HOME:-$NOVAS_HOME}
if [ -z "$VERDI_HOME" ]; then
	echo "${who:-verdi_env}: VERDI_HOME (or NOVAS_HOME) is not set; point it at the Verdi install" >&2
	return 1
fi
if [ -n "${FSDBQ_LICENSE:-}" ]; then
	export SNPSLMD_LICENSE_FILE=$FSDBQ_LICENSE
	export LM_LICENSE_FILE=$FSDBQ_LICENSE
fi
# pynpi is built for the Python Verdi bundles (3.6 up to 2022, 3.11 in
# 2025.x): take the newest python3.N there, else python3 from PATH.
py=${FSDBQ_PYTHON:-}
if [ -z "$py" ]; then
	py=$(ls -1 "$VERDI_HOME"/platform/linux64/Python/bin/ 2>/dev/null |
		grep -E '^python3\.[0-9]+$' | sort -t. -k2,2n | tail -1)
	py=${py:+$VERDI_HOME/platform/linux64/Python/bin/$py}
	py=${py:-$(command -v python3)}
fi
if [ ! -x "$py" ]; then
	echo "${who:-verdi_env}: no Python found under $VERDI_HOME/platform/linux64/Python/bin; set FSDBQ_PYTHON" >&2
	return 1
fi
export PYTHONPATH=${FSDBQ_PYNPI:-$VERDI_HOME/share/NPI/python}
if [ -d "$VERDI_HOME/share/NPI/lib/linux64" ]; then
	export LD_LIBRARY_PATH=$VERDI_HOME/share/NPI/lib/linux64${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
fi
