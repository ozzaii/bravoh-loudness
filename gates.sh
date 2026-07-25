#!/usr/bin/env bash
# Local release gates — run before every push or publish.
# (Stands in for CI while GitHub Actions is unavailable; keep green regardless.)
set -euo pipefail
cd "$(dirname "$0")"

echo "── gate 1/6: secret scan"
if grep -rInE "gho_[A-Za-z0-9]|ghp_[A-Za-z0-9]|sk-[A-Za-z0-9]{20}|AKIA[A-Z0-9]{16}|PRIVATE KEY" \
  --include="*.ts" --include="*.json" --include="*.md" --include="*.yml" --include="*.sh" --include="*.mjs" \
  --exclude=gates.sh --exclude=gates.ps1 \
  --exclude-dir=node_modules --exclude-dir=dist .; then
  echo "✗ potential secret found"; exit 1
fi
echo "✓ clean"

echo "── gate 2/6: typecheck"
npm run --silent typecheck

echo "── gate 3/6: tests (incl. EBU compliance + reference parity)"
npm test --silent

echo "── gate 4/6: build"
npm run --silent build

echo "── gate 5/6: CLI smoke (measurement matches the recorded golden)"
node dist/cli.js test/fixtures/intersample-clipper.wav --json > /tmp/bravoh-loudness-cli.json
node -e '
  const fs = require("node:fs");
  const assert = require("node:assert");
  const cli = JSON.parse(fs.readFileSync("/tmp/bravoh-loudness-cli.json", "utf8"));
  const golden = JSON.parse(fs.readFileSync("test/golden/reference-parity.json", "utf8"));
  const entry = golden.cases.find((c) => c.id === "intersample-clipper.wav");
  const near = (a, b, label) => {
    if (Math.abs(a - b) > 1e-3) { console.error(`✗ ${label}: ${a} vs ${b}`); process.exit(1); }
  };
  near(cli.integratedLufs, entry.ours.integratedLufs, "integrated");
  near(cli.truePeakDbtp, entry.ours.truePeakDbtp, "true peak");
  near(cli.samplePeakDbfs, entry.ours.samplePeakDbfs, "sample peak");
  assert.strictEqual(cli.version, "loudness.v1");
  console.log("✓ CLI receipt matches the golden");
'
node dist/cli.js test/fixtures/programme-dynamic.wav --target ebu-r128 --check > /dev/null
echo "✓ --check exits 0 on a conforming file"

echo "── gate 6/6: pack sanity"
npm pack --dry-run 2>&1 | tail -6

echo ""
echo "ALL GATES GREEN ✓"
