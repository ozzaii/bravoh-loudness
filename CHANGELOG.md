# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project uses
[semantic versioning](https://semver.org/).

## [0.1.0] — 2026-07-25

First public release.

### Added

- **Integrated loudness (LUFS)** per ITU-R BS.1770-4, with the −70 LUFS
  absolute and −10 LU relative gates, and a gating report that says how many
  400 ms blocks survived.
- **Loudness range (LU)** per EBU Tech 3342: 3 s windows at 10 Hz, −20 LU
  relative gate, 95th − 10th percentile.
- **Momentary (400 ms) and short-term (3 s)** loudness, live and as running
  maxima.
- **True peak (dBTP)** by polyphase oversampling — 4× below 96 kHz, 2× below
  192 kHz — per channel and overall, plus plain sample peak for comparison.
- **`LoudnessMeter`**, a streaming meter that accepts planar or interleaved
  audio in any chunk size and matches the one-shot result to nine decimals.
- **`analyzeLoudness` / `loudnessFromWav`** for one-call measurement, returning
  a self-describing `loudness.v1` receipt.
- **`planNormalization`** — the gain a target's loudness asks for, the gain its
  true-peak ceiling actually allows, and the limiter gain reduction between
  them. Targets: `ebu-r128`, `atsc-a85`, `streaming`, `apple-music`, `podcast`,
  or your own.
- **Channel weighting** for mono/stereo/5.1/7.1 or explicit per-channel roles:
  surrounds +1.5 dB, LFE excluded.
- **K-weighting derived from the analog prototype**, reproducing BS.1770-4's
  48 kHz coefficient table exactly and generalising to every sample rate.
- **`COMPLIANCE_CASES`** — EBU Tech 3341 cases 1–6 and Tech 3342 cases 1–2,
  generated as code so the conformance suite runs in-process at any sample rate.
- **CLI** (`npx bravoh-loudness track.wav`) with `--target`, `--json` and a
  `--check` mode that exits 1 when a file misses its target.
- **Zero-dependency WAV reader** (8/16/24/32-bit PCM, 32/64-bit float,
  `WAVE_FORMAT_EXTENSIBLE`) and a matching writer.
- **Reference parity harness** (`scripts/verify-references.mjs`) cross-checking
  every case against ffmpeg/libebur128 and pyloudnorm, with the results
  committed as a golden so `npm test` verifies the agreement anywhere.

[0.1.0]: https://github.com/ozzaii/bravoh-loudness/releases/tag/v0.1.0
