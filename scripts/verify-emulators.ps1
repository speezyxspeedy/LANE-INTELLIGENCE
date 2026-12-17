$ErrorActionPreference = 'Stop'
$env:LANE_EMULATOR_TEST = '1'
firebase emulators:exec --only auth,firestore --project demo-lane "npm test"
exit $LASTEXITCODE
