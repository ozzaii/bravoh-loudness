#!/usr/bin/env node
/**
 * `bravoh-loudness track.wav` — measure a file, or check it against a target.
 *
 * Exit codes: 0 pass, 1 a `--check` failed, 2 usage or read error. That makes
 * it usable as a delivery gate in CI, not just something to look at.
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { planNormalization } from "./targets.js";
import { TARGETS, type TargetName } from "./targets.js";
import type { LoudnessResult } from "./types.js";
import { loudnessFromWav } from "./wav.js";
import type { ChannelLayoutName } from "./types.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "0.0.0-dev";

const USAGE = `bravoh-loudness ${VERSION} — ITU-R BS.1770-4 / EBU R128 loudness

Usage:
  bravoh-loudness <file.wav> [more.wav …] [options]

Options:
  --target <name>     ${Object.keys(TARGETS).join(", ")} (default: streaming)
  --lufs <n>          custom loudness target, overrides --target
  --peak <n>          custom true-peak ceiling in dBTP, overrides --target
  --check             exit 1 if the file misses the target (see --tolerance)
  --tolerance <lu>    loudness tolerance for --check (default: 1.0 LU)
  --layout <name>     mono, stereo, 5.1, 7.1 (default: from channel count)
  --no-true-peak      skip oversampling — faster, sample peak only
  --json              print the measurement receipt as JSON
  -h, --help          this text
  -v, --version       print version

Notes:
  Reads uncompressed WAV. For other formats, decode first:
    ffmpeg -i track.mp3 -f wav - | bravoh-loudness /dev/stdin`;

interface CliOptions {
  files: string[];
  target: TargetName;
  lufs?: number;
  peak?: number;
  check: boolean;
  tolerance: number;
  layout?: ChannelLayoutName;
  truePeak: boolean;
  json: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions | { help: true } | { version: true } {
  const options: CliOptions = {
    files: [],
    target: "streaming",
    check: false,
    tolerance: 1,
    truePeak: true,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "-h":
      case "--help":
        return { help: true };
      case "-v":
      case "--version":
        return { version: true };
      case "--target": {
        const value = next();
        if (!(value in TARGETS)) throw new Error(`unknown target: ${value}`);
        options.target = value as TargetName;
        break;
      }
      case "--lufs":
        options.lufs = Number(next());
        break;
      case "--peak":
        options.peak = Number(next());
        break;
      case "--check":
        options.check = true;
        break;
      case "--tolerance":
        options.tolerance = Number(next());
        break;
      case "--layout":
        options.layout = next() as ChannelLayoutName;
        break;
      case "--no-true-peak":
        options.truePeak = false;
        break;
      case "--json":
        options.json = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
        options.files.push(arg);
    }
  }
  return options;
}

function formatLufs(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)} LUFS` : "silent";
}

function formatDbtp(value: number): string {
  if (Number.isNaN(value)) return "not measured";
  return Number.isFinite(value) ? `${value.toFixed(2)} dBTP` : "-∞ dBTP";
}

/** A 30-column scale from −36 to −6 LUFS with the target marked. */
function ruler(measuredLufs: number, targetLufs: number): string {
  const low = -36;
  const high = -6;
  const width = 30;
  const position = (value: number): number =>
    Math.max(0, Math.min(width - 1, Math.round(((value - low) / (high - low)) * (width - 1))));
  const cells = Array.from({ length: width }, () => "·");
  if (Number.isFinite(targetLufs)) cells[position(targetLufs)] = "│";
  if (Number.isFinite(measuredLufs)) cells[position(measuredLufs)] = "▓";
  return `${low}  ${cells.join("")}  ${high}`;
}

function report(file: string, result: LoudnessResult, options: CliOptions): boolean {
  const base = TARGETS[options.target];
  const target = {
    ...base,
    ...(options.lufs === undefined ? {} : { lufs: options.lufs, label: "custom" }),
    ...(options.peak === undefined ? {} : { truePeakDbtp: options.peak, label: "custom" }),
  };
  const plan = planNormalization(result, target);
  const deltaLu = result.integratedLufs - target.lufs;
  const peakOver = Number.isFinite(result.truePeakDbtp)
    ? result.truePeakDbtp - target.truePeakDbtp
    : Number.NEGATIVE_INFINITY;
  const loudnessOk = Math.abs(deltaLu) <= options.tolerance;
  const peakOk = !(peakOver > 0);

  const lines = [
    "",
    `  ${basename(file)}`,
    `  ${"─".repeat(Math.max(12, basename(file).length))}`,
    `  integrated     ${formatLufs(result.integratedLufs)}`,
    `  range (LRA)    ${result.loudnessRangeLu.toFixed(1)} LU`,
    `  short-term max ${formatLufs(result.shortTermMaxLufs)}`,
    `  momentary max  ${formatLufs(result.momentaryMaxLufs)}`,
    `  true peak      ${formatDbtp(result.truePeakDbtp)}`,
    `  sample peak    ${Number.isFinite(result.samplePeakDbfs) ? `${result.samplePeakDbfs.toFixed(2)} dBFS` : "-∞ dBFS"}`,
    `  crest          ${Number.isFinite(result.crestDb) ? `${result.crestDb.toFixed(1)} dB` : "n/a"}`,
    `  duration       ${(result.durationMs / 1000).toFixed(2)} s · ${result.sampleRateHz} Hz · ${result.channels} ch`,
    "",
    `  vs ${target.label} (${target.lufs} LUFS / ${target.truePeakDbtp} dBTP)`,
    `  ${ruler(result.integratedLufs, target.lufs)}`,
    `  ${plan.summary}`,
  ];
  if (options.check) {
    lines.push(
      `  loudness ${loudnessOk ? "PASS" : "FAIL"} (${deltaLu >= 0 ? "+" : ""}${deltaLu.toFixed(1)} LU, tolerance ±${options.tolerance})`,
      `  peak     ${peakOk ? "PASS" : "FAIL"} (${peakOver >= 0 ? "+" : ""}${Number.isFinite(peakOver) ? peakOver.toFixed(2) : "-∞"} dB vs ceiling)`,
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return loudnessOk && peakOk;
}

/** JSON.stringify turns ±Infinity into null; be explicit about it instead. */
function jsonSafe(result: LoudnessResult): Record<string, unknown> {
  const replaceNonFinite = (value: unknown): unknown =>
    typeof value === "number" && !Number.isFinite(value) ? null : value;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    out[key] = Array.isArray(value) ? value.map(replaceNonFinite) : replaceNonFinite(value);
  }
  return out;
}

function main(argv: readonly string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${USAGE}\n`);
    return 2;
  }
  if ("help" in parsed) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if ("version" in parsed) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (parsed.files.length === 0) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }

  const receipts: Record<string, unknown>[] = [];
  let allPassed = true;
  for (const file of parsed.files) {
    let result: LoudnessResult;
    try {
      result = loudnessFromWav(readFileSync(file), {
        ...(parsed.layout ? { layout: parsed.layout } : {}),
        truePeak: parsed.truePeak,
      });
    } catch (error) {
      process.stderr.write(`${file}: ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.json) {
      receipts.push({ file, ...jsonSafe(result) });
    } else if (!report(file, result, parsed)) {
      allPassed = false;
    }
    if (parsed.json && parsed.check) {
      const target = TARGETS[parsed.target];
      const lufsTarget = parsed.lufs ?? target.lufs;
      const peakTarget = parsed.peak ?? target.truePeakDbtp;
      if (
        Math.abs(result.integratedLufs - lufsTarget) > parsed.tolerance ||
        result.truePeakDbtp > peakTarget
      ) {
        allPassed = false;
      }
    }
  }
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(receipts.length === 1 ? receipts[0] : receipts)}\n`);
  } else {
    process.stdout.write("\n");
  }
  return parsed.check && !allPassed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
