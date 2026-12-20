# Procedural sound beds for video

CrispAudio generates original soundtracks for video from a deterministic DSP +
music-theory engine. No samples, model weights, network services, Python or
external tools are used. This is the sound-for-video side of CrispAudio; song
writing/instrument sequencing remains in CometBeat, and generated model weights
are deliberately out of scope.

## Engine

- **Shared catalog:** `src/lib/soundBedsPresets.json` contains 24 curated
  presets across five categories: Warm / brand, Minimal / studio, Gentle
  rhythmic, Calm / cinematic and Stinger. Each entry carries key/mode,
  scale-degree progression, tempo, meter, energy/brightness/motion/width,
  layer levels, oscillator characters and effect amounts.
- **Native renderer:** `media/src/sound_beds.rs` (CLI) embeds the same catalog
  and writes 48 kHz stereo float WAV with no overwrite. It uses deterministic
  PRNG-seeded decisions, wavetable synthesis, a stereo delay and a seeded
  feedback reverb, then fades and peak-normalises to the preset's target.
- **GUI/web renderer:** `src/lib/soundBeds.ts` renders the same catalog as
  `Float32Array` stereo in the browser/desktop app for preview and Timeline
  insertion. It uses no Web Audio graph synchronously with the native renderer:
  both share the catalog and music-theory rules, while their oscillator/effect
  implementations are independent. Same preset/duration/seed is deterministic
  within each engine.
- **GUI:** Timeline → Tools → **Sound Beds…** (or File in the command search)
  lets you choose a preset, duration (2–600 s) and seed, preview, and insert the
  result at the playhead as an ordinary stereo track named after the preset.
  On desktop the generated AudioBuffer is also written to an owned WAV file via
  `persist_recording`; browser sessions keep the PCM in memory. The insertion is
  one normal project edit and can be undone.
- **CLI:**

  ```sh
  crispaudio sound-bed --list
  crispaudio sound-bed --preset warm-teal --duration 30 --seed 0 --output bed.wav
  # optional overrides
  crispaudio sound-bed --preset bright-steps --duration 20 --key G --tempo 120 --output bed.wav
  ```

  The command prints JSON with output path, preset, duration, sample rate,
  channels and peak. Existing output files are never overwritten.

## Music-theory and DSP rules

1. **Harmony** — mode scale (`major`, `minor`, `dorian`, `lydian`,
   `mixolydian`) and scale-degree root progression; each chord voice uses
   stacked scale thirds (root/third/fifth/seventh) voiced around octave 3–4.
   The progression advances by `meter × barsPerChord` at the chosen BPM.
2. **Melody/arp** — deterministic seeded pattern across chord-tone arpeggio
   pools; step density follows the `motion` and `layers.keys` values; optional
   eighth-note swing and small timing humanisation. No unseeded randomness is
   used.
3. **Rhythm** — preset rhythm modes: `none`, `pulse` (soft kicks on alternate
   beats), `ticks` (soft pulse plus airy high-passed noise ticks), `heartbeat`
   (paired low thumps) and `lift` (pulse + offbeat ticks). All are derived from
   the tempo grid, not recorded loops.
4. **Timbre** — additive wavetables for pads (`soft`, `warm`, `glass`), keys
   (`bell`, `pluck`, `mallet`, `soft`) and low sine-based bass. Note envelopes
   and amplitudes follow the layer levels; panning follows `width`.
5. **Effects/master** — shared-catalog delay feedback/amount, stereo feedback
   reverb with RT60 derived from the preset, smooth fade-in/out, and peak
   normalisation to `0.48 + energy × 0.08` (about −6 dBFS). A 30 s `warm-teal`
   native render measured −16 LUFS integrated / −5.8 dBFS true peak in ~0.15 s
   with the CLI.

## Limits

- These are instrumental ambient/underscore beds, not songs with vocals or
  lyrics; there is no MIDI import, arrangement editor, beat sequencing or
  preset morphing UI yet.
- The TS preview is synchronous on the caller's thread; use the native CLI for
  batch/long exports. The catalog is embedded at build time; adding presets
  requires a rebuild to reach the Rust CLI.
- Presets are parameter recipes, not waveform samples. The procedural engine
  intentionally rejects non-commercial/research-only model weights and never
  invokes a third-party runtime.

## Validation and tests

- `tests/unit/lib/soundBeds.test.ts` covers catalog uniqueness/size, exact
  length, deterministic same-seed output, seed variation, finite/headroom
  checks across all 24 presets and invalid-input rejection.
- `media/src/sound_beds.rs` tests cover the same catalog/determinism/finiteness
  rules, no-overwrite publication and input validation.
- `npx tsc --noEmit` and the targeted Vitest suites check the GUI integration.
