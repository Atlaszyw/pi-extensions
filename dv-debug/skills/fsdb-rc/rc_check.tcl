# Headless round-trip used by `fsdbq rc --check/--verify`: Verdi has already
# loaded the FSDB and the rc under test (-ssf/-sswr); save what it kept.
set win [wvGetCurrentWindow]
wvSaveSignal -win $win $env(FSDBQ_RC_OUT)
debExit
