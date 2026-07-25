#!/usr/bin/env node
/**
 * Cross-check this meter against two independent implementations and write the
 * result to `test/golden/reference-parity.json`.
 *
 *   ffmpeg      — libebur128, the reference C implementation everyone leans on
 *   pyloudnorm  — the Python meter BRAVOH's production DSP service runs
 *
 * The committed golden lets `npm test` verify the agreement without either
 * tool installed. Regenerate with:
 *
 *   npm run build
 *   PYLOUDNORM_PYTHON=/path/to/venv/bin/python node scripts/verify-references.mjs
 *
 * ffmpeg reports one decimal place, so agreement is asserted to ±0.1.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COMPLIANCE_CASES, analyzeLoudness, encodeWav, loudnessFromWav } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const workDir = mkdtempSync(join(tmpdir(), "bravoh-loudness-"));
const pythonPath = process.env.PYLOUDNORM_PYTHON ?? "";
/** `--check` verifies the tolerances against live references without rewriting the golden. */
const checkOnly = process.argv.includes("--check");

function ffmpegVersion() {
  const out = execFileSync("ffmpeg", ["-version"], { encoding: "utf8" });
  return out.split("\n")[0].trim();
}

/** Parse ffmpeg's ebur128 summary block — which it prints on stderr. */
function measureWithFfmpeg(file) {
  const run = spawnSync(
    "ffmpeg",
    [
      "-nostats",
      "-hide_banner",
      "-i",
      file,
      "-filter_complex",
      "ebur128=peak=true",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  const output = run.stderr ?? "";
  if (!output.includes("Summary:")) {
    throw new Error(`ffmpeg produced no ebur128 summary for ${file}:\n${output.slice(-500)}`);
  }
  const summary = output.slice(output.lastIndexOf("Summary:"));
  const pick = (label) => {
    const match = summary.match(new RegExp(`${label}:\\s*(-?\\d+(?:\\.\\d+)?)`));
    return match ? Number(match[1]) : null;
  };
  return {
    integratedLufs: pick("I"),
    loudnessRangeLu: pick("LRA"),
    truePeakDbtp: pick("Peak"),
  };
}

const PYTHON_SNIPPET = `
import json, sys
import numpy as np, soundfile as sf, pyloudnorm as pyln
data, rate = sf.read(sys.argv[1], dtype="float64", always_2d=True)
meter = pyln.Meter(rate)
print(json.dumps({"integratedLufs": float(meter.integrated_loudness(data))}))
`;

function measureWithPyloudnorm(file) {
  if (!pythonPath) return null;
  const run = spawnSync(pythonPath, ["-c", PYTHON_SNIPPET, file], { encoding: "utf8" });
  if (run.status !== 0) {
    // pyloudnorm refuses anything above five channels, so 5.1 has no Python
    // column. Record why rather than dropping the row silently.
    const reason = (run.stderr ?? "").trim().split("\n").at(-1) ?? "failed";
    return { unavailable: reason };
  }
  return JSON.parse(run.stdout);
}

function pyloudnormVersion() {
  if (!pythonPath) return null;
  const out = execFileSync(
    pythonPath,
    ["-c", "import importlib.metadata as m; print(m.version('pyloudnorm'))"],
    { encoding: "utf8" },
  );
  return `pyloudnorm ${out.trim()}`;
}

const cases = [];

// 1. The generated EBU conformance programmes.
for (const testCase of COMPLIANCE_CASES) {
  const programme = testCase.build();
  const ours = analyzeLoudness(programme.channels, {
    sampleRateHz: programme.sampleRateHz,
    ...(programme.channelRoles ? { channelRoles: programme.channelRoles } : {}),
  });
  const file = join(workDir, `${testCase.id}.wav`);
  writeFileSync(file, encodeWav(programme.channels, programme.sampleRateHz, { format: "float32" }));
  cases.push({
    id: testCase.id,
    source: "generated",
    description: testCase.description,
    durationSeconds: Number((ours.durationMs / 1000).toFixed(3)),
    ours: round(ours),
    ffmpeg: measureWithFfmpeg(file),
    pyloudnorm: measureWithPyloudnorm(file),
  });
  console.log(`✓ ${testCase.id}`);
}

// 2. The committed fixtures, read from disk exactly as the test suite reads them.
for (const name of ["programme-dynamic.wav", "intersample-clipper.wav", "quiet-room.wav"]) {
  const file = join(root, "test", "fixtures", name);
  const ours = loudnessFromWav(readFileSync(file));
  cases.push({
    id: name,
    source: "fixture",
    description: `${ours.channels} ch · ${ours.sampleRateHz} Hz · ${(ours.durationMs / 1000).toFixed(2)} s`,
    durationSeconds: Number((ours.durationMs / 1000).toFixed(3)),
    ours: round(ours),
    ffmpeg: measureWithFfmpeg(file),
    pyloudnorm: measureWithPyloudnorm(file),
  });
  console.log(`✓ ${name}`);
}

function round(result) {
  const fix = (value, digits = 4) =>
    Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
  return {
    integratedLufs: fix(result.integratedLufs),
    loudnessRangeLu: fix(result.loudnessRangeLu),
    momentaryMaxLufs: fix(result.momentaryMaxLufs),
    shortTermMaxLufs: fix(result.shortTermMaxLufs),
    truePeakDbtp: fix(result.truePeakDbtp),
    samplePeakDbfs: fix(result.samplePeakDbfs),
  };
}

const golden = {
  note: "Regenerate with scripts/verify-references.mjs. ffmpeg prints one decimal, so parity is asserted to ±0.1.",
  references: [ffmpegVersion(), pyloudnormVersion()].filter(Boolean),
  cases,
};

const target = join(root, "test", "golden", "reference-parity.json");
if (checkOnly) {
  console.log("\n--check: not writing the golden, asserting tolerances instead");
} else {
  writeFileSync(target, `${JSON.stringify(golden, null, 2)}\n`);
  console.log(`\nwrote ${target}`);
}

// A console table so divergence is obvious, plus a hard fail under --check.
// Tolerances: ±0.1 for what ffmpeg prints to one decimal; LRA only where the
// programme is long enough for two full 3 s windows (see README).
const TOLERANCE = 0.1;
const MIN_SECONDS_FOR_LRA = 4;
let failures = 0;

for (const entry of cases) {
  const deltas = [];
  const compare = (label, ours, theirs, tolerance = TOLERANCE) => {
    if (ours == null || theirs == null) return;
    const delta = ours - theirs;
    deltas.push(`${label} ${delta >= 0 ? "+" : ""}${delta.toFixed(2)}`);
    if (Math.abs(delta) > tolerance) {
      failures += 1;
      deltas.push(`✗ ${label} exceeds ±${tolerance}`);
    }
  };
  compare("ffmpeg I", entry.ours.integratedLufs, entry.ffmpeg.integratedLufs);
  compare("TP", entry.ours.truePeakDbtp, entry.ffmpeg.truePeakDbtp);
  if ((entry.durationSeconds ?? 0) >= MIN_SECONDS_FOR_LRA) {
    compare("LRA", entry.ours.loudnessRangeLu, entry.ffmpeg.loudnessRangeLu);
  }
  compare("pyln I", entry.ours.integratedLufs, entry.pyloudnorm?.integratedLufs ?? null);
  console.log(`${entry.id.padEnd(26)} ${deltas.join("  ")}`);
}

if (failures > 0) {
  console.error(`\n${failures} reference comparison(s) outside tolerance`);
  process.exit(1);
}
console.log("\nall reference comparisons within tolerance ✓");
