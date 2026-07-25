# Local release gates (Windows) — parity with gates.sh.
# Run before every push or publish while GitHub Actions is unavailable.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "-- gate 1/6: secret scan"
$pattern = 'gho_[A-Za-z0-9]|ghp_[A-Za-z0-9]|sk-[A-Za-z0-9]{20}|AKIA[A-Z0-9]{16}|PRIVATE KEY'
$hits = Get-ChildItem -Recurse -Include *.ts,*.json,*.md,*.yml,*.sh,*.ps1,*.mjs |
  Where-Object { $_.FullName -notmatch '\\node_modules\\|\\dist\\' -and $_.Name -notin @('gates.ps1','gates.sh') } |
  Select-String -Pattern $pattern
if ($hits) { Write-Error "potential secret found"; exit 1 }
Write-Host "clean"

Write-Host "-- gate 2/6: typecheck"
npm run --silent typecheck
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "-- gate 3/6: tests (incl. EBU compliance + reference parity)"
npm test --silent
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "-- gate 4/6: build"
npm run --silent build
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "-- gate 5/6: CLI smoke (measurement matches the recorded golden)"
node dist/cli.js test/fixtures/intersample-clipper.wav --json > $env:TEMP\bravoh-loudness-cli.json
node -e "const fs=require('node:fs');const cli=JSON.parse(fs.readFileSync(process.env.TEMP+'/bravoh-loudness-cli.json','utf8'));const golden=JSON.parse(fs.readFileSync('test/golden/reference-parity.json','utf8'));const entry=golden.cases.find(c=>c.id==='intersample-clipper.wav');for(const k of ['integratedLufs','truePeakDbtp','samplePeakDbfs']){if(Math.abs(cli[k]-entry.ours[k])>1e-3){console.error('diverged: '+k);process.exit(1)}}console.log('CLI receipt matches the golden')"
if ($LASTEXITCODE -ne 0) { exit 1 }

node dist/cli.js test/fixtures/programme-dynamic.wav --target ebu-r128 --check > $null
if ($LASTEXITCODE -ne 0) { Write-Error "--check should pass on a conforming file"; exit 1 }
Write-Host "--check exits 0 on a conforming file"

Write-Host "-- gate 6/6: pack sanity"
npm pack --dry-run

Write-Host ""
Write-Host "ALL GATES GREEN"
