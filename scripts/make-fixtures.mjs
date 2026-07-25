#!/usr/bin/env node
/**
 * Regenerate `test/fixtures/*.wav`.
 *
 * The programmes are synthetic but deliberately awkward — a dynamic programme
 * that exercises gating and loudness range, a tone whose peaks live between
 * samples, and a room tone quiet enough to sit near the absolute gate. Every
 * one is deterministic, so regenerating them is a no-op unless this file
 * changes.
 *
 * Run: npm run build && npm run fixtures
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeWav } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, "..", "test", "fixtures");

/** Deterministic noise — a plain LCG, so fixtures are reproducible anywhere. */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000 - 0.5;
  };
}

function dbToLinear(db) {
  return 10 ** (db / 20);
}

/**
 * A dynamic "programme": a steady bed, two loud sections, a quiet section and
 * a near-silent tail — enough movement for LRA and both gates to matter.
 */
function programmeDynamic(sampleRateHz = 44_100, seconds = 8) {
  const frames = Math.round(seconds * sampleRateHz);
  const out = new Float32Array(frames);
  const random = makeRandom(0x9e37);
  const sections = [
    { untilS: 1.5, db: -30 },
    { untilS: 3.0, db: -14 },
    { untilS: 4.5, db: -26 },
    { untilS: 6.0, db: -12 },
    { untilS: 7.0, db: -34 },
    { untilS: seconds, db: -68 },
  ];
  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    const seconds_ = i / sampleRateHz;
    const section = sections.find((entry) => seconds_ < entry.untilS) ?? sections.at(-1);
    const level = dbToLinear(section.db);
    // A little inharmonic content so this isn't a pure tone.
    phase += (2 * Math.PI * 220) / sampleRateHz;
    const tone =
      0.6 * Math.sin(phase) + 0.25 * Math.sin(phase * 2.51) + 0.15 * Math.sin(phase * 4.02);
    const beat = 0.5 + 0.5 * Math.sin(2 * Math.PI * 2 * seconds_);
    out[i] = level * (tone * (0.7 + 0.3 * beat) + 0.05 * random());
  }
  return { channels: [out], sampleRateHz };
}

/** A tone whose crests fall between samples: sample peak −4 dBFS, true peak −1 dBTP. */
function intersampleClipper(sampleRateHz = 48_000, seconds = 1.5) {
  const frames = Math.round(seconds * sampleRateHz);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const peak = dbToLinear(-1);
  const fade = Math.round(0.05 * sampleRateHz);
  for (let i = 0; i < frames; i += 1) {
    let gain = 1;
    if (i < fade) gain = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    if (i > frames - 1 - fade) {
      gain = 0.5 - 0.5 * Math.cos((Math.PI * (frames - 1 - i)) / fade);
    }
    const angle = (2 * Math.PI * (sampleRateHz / 4) * i) / sampleRateHz;
    left[i] = gain * peak * Math.sin(angle + Math.PI / 4);
    right[i] = gain * peak * Math.sin(angle - Math.PI / 4);
  }
  return { channels: [left, right], sampleRateHz };
}

/** Room tone a hair above the absolute gate, plus one short cough of signal. */
function quietRoom(sampleRateHz = 48_000, seconds = 3) {
  const frames = Math.round(seconds * sampleRateHz);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const random = makeRandom(0x51ed);
  const bed = dbToLinear(-62);
  for (let i = 0; i < frames; i += 1) {
    const seconds_ = i / sampleRateHz;
    const burst = seconds_ > 1.2 && seconds_ < 1.6 ? dbToLinear(-24) : 0;
    const tone = Math.sin((2 * Math.PI * 700 * i) / sampleRateHz);
    left[i] = bed * random() * 2 + burst * tone;
    right[i] = bed * random() * 2 + burst * tone * 0.8;
  }
  return { channels: [left, right], sampleRateHz };
}

const FIXTURES = {
  "programme-dynamic.wav": programmeDynamic(),
  "intersample-clipper.wav": intersampleClipper(),
  "quiet-room.wav": quietRoom(),
};

mkdirSync(fixturesDir, { recursive: true });
for (const [name, programme] of Object.entries(FIXTURES)) {
  const bytes = encodeWav(programme.channels, programme.sampleRateHz);
  writeFileSync(join(fixturesDir, name), bytes);
  const seconds = (programme.channels[0].length / programme.sampleRateHz).toFixed(2);
  console.log(
    `${name}: ${programme.channels.length} ch · ${programme.sampleRateHz} Hz · ${seconds} s · ${(bytes.length / 1024).toFixed(0)} KiB`,
  );
}
