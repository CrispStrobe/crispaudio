//! Procedural sound beds for video: deterministic DSP and music-theory
//! presets. No samples, model weights, network or external tools are used.
//! The shared catalog is `src/lib/soundBedsPresets.json` (used by the GUI/TS
//! renderer too). Output is 48 kHz stereo float WAV.
use crate::Result;
use hound::{SampleFormat, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::path::Path;

const RATE: usize = 48000;
const TABLE_SIZE: usize = 2048;
const PRESET_JSON: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../src/lib/soundBedsPresets.json"
));

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundBedLayers {
    pub pad: f64,
    pub keys: f64,
    pub pulse: f64,
    pub bass: f64,
    pub shimmer: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundBedPreset {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub tempo: f64,
    pub meter: u32,
    pub key: String,
    pub mode: String,
    pub progression: Vec<i32>,
    pub bars_per_chord: u32,
    pub energy: f64,
    pub brightness: f64,
    pub motion: f64,
    pub width: f64,
    pub swing: f64,
    pub layers: SoundBedLayers,
    pub pad_wave: String,
    pub key_wave: String,
    pub rhythm: String,
    pub reverb: f64,
    pub delay: f64,
    pub default_duration: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundBedOptions {
    pub preset_id: String,
    pub duration: f64,
    #[serde(default)]
    pub seed: u32,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub tempo: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct SoundBedAudio {
    pub preset: SoundBedPreset,
    pub duration: f64,
    pub sample_rate: u32,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}
impl SoundBedAudio {
    pub fn peak(&self) -> f32 {
        self.left
            .iter()
            .chain(self.right.iter())
            .fold(0.0_f32, |peak, sample| peak.max(sample.abs()))
    }
}

pub fn presets() -> Result<Vec<SoundBedPreset>> {
    serde_json::from_str(PRESET_JSON).map_err(|error| format!("Invalid sound-bed catalog: {error}"))
}

pub fn preset(id: &str) -> Result<SoundBedPreset> {
    presets()?
        .into_iter()
        .find(|preset| preset.id == id)
        .ok_or_else(|| format!("Unknown sound bed preset: {id}"))
}

fn key_semitone(name: &str) -> Result<i32> {
    match name {
        "C" => Ok(0),
        "C#" | "Db" => Ok(1),
        "D" => Ok(2),
        "D#" | "Eb" => Ok(3),
        "E" => Ok(4),
        "F" => Ok(5),
        "F#" | "Gb" => Ok(6),
        "G" => Ok(7),
        "G#" | "Ab" => Ok(8),
        "A" => Ok(9),
        "A#" | "Bb" => Ok(10),
        "B" => Ok(11),
        _ => Err(format!("Unknown sound bed key: {name}")),
    }
}

fn scale(mode: &str) -> Result<&'static [i32; 7]> {
    match mode {
        "major" => Ok(&[0, 2, 4, 5, 7, 9, 11]),
        "minor" => Ok(&[0, 2, 3, 5, 7, 8, 10]),
        "dorian" => Ok(&[0, 2, 3, 5, 7, 9, 10]),
        "lydian" => Ok(&[0, 2, 4, 6, 7, 9, 11]),
        "mixolydian" => Ok(&[0, 2, 4, 5, 7, 9, 10]),
        _ => Err(format!("Unknown sound bed mode: {mode}")),
    }
}

fn midi_to_hz(midi: f64) -> f64 {
    440.0 * 2.0_f64.powf((midi - 69.0) / 12.0)
}

fn scale_note(scale: &[i32; 7], degree: i32) -> i32 {
    let octave = degree.div_euclid(7);
    let index = degree.rem_euclid(7) as usize;
    scale[index] + 12 * octave
}

struct Rng(u32);
impl Rng {
    fn new(seed: u32) -> Self {
        Self(seed ^ 0x9e37_79b9)
    }
    fn next(&mut self) -> f64 {
        let mut s = self.0 ^ (self.0 >> 16);
        s = s.wrapping_mul(0x21f0_aaad);
        s ^= s >> 15;
        s = s.wrapping_mul(0x735a_2d97);
        s ^= s >> 15;
        self.0 = s;
        f64::from(s) / 4_294_967_296.0
    }
}

fn make_table(partials: &[(f64, f64)]) -> Vec<f64> {
    let mut table = vec![0.0; TABLE_SIZE];
    let mut peak = 0.0_f64;
    for (index, slot) in table.iter_mut().enumerate() {
        let phase = std::f64::consts::TAU * index as f64 / TABLE_SIZE as f64;
        let mut value = 0.0;
        for &(harmonic, amplitude) in partials {
            value += (phase * harmonic).sin() * amplitude;
        }
        *slot = value;
        peak = peak.max(value.abs());
    }
    if peak > 0.0 {
        for slot in &mut table {
            *slot /= peak;
        }
    }
    table
}

fn pad_table(wave: &str) -> Vec<f64> {
    match wave {
        "warm" => make_table(&[(1.0, 1.0), (2.0, 0.42), (3.0, 0.17), (4.0, 0.07)]),
        "glass" => make_table(&[(1.0, 1.0), (2.01, 0.30), (3.02, 0.13), (4.98, 0.05)]),
        _ => make_table(&[(1.0, 1.0), (2.0, 0.28), (3.0, 0.09)]),
    }
}

fn key_table(wave: &str) -> Vec<f64> {
    match wave {
        "pluck" => make_table(&[(1.0, 1.0), (2.0, 0.38), (3.0, 0.17), (4.0, 0.07)]),
        "mallet" => make_table(&[(1.0, 1.0), (3.0, 0.22), (4.02, 0.08)]),
        "soft" => make_table(&[(1.0, 1.0), (2.0, 0.18), (3.0, 0.05)]),
        _ => make_table(&[(1.0, 1.0), (2.01, 0.24), (3.03, 0.09), (4.98, 0.035)]),
    }
}

fn read_table(table: &[f64], phase: f64) -> f64 {
    let x = (phase - phase.floor()) * TABLE_SIZE as f64;
    let index = (x.floor() as usize) & (TABLE_SIZE - 1);
    let fraction = x - x.floor();
    let a = table[index];
    let b = table[(index + 1) & (TABLE_SIZE - 1)];
    a + (b - a) * fraction
}

fn smooth(value: f64) -> f64 {
    let t = value.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn add_pan(left: &mut [f32], right: &mut [f32], index: usize, value: f64, pan: f64) {
    let angle = (pan.clamp(-1.0, 1.0) + 1.0) * std::f64::consts::FRAC_PI_4;
    left[index] += (value * angle.cos()) as f32;
    right[index] += (value * angle.sin()) as f32;
}

fn apply_delay(
    input_l: &[f32],
    input_r: &[f32],
    delay_seconds: f64,
    amount: f64,
    left: &mut [f32],
    right: &mut [f32],
) {
    if amount <= 0.0 {
        return;
    }
    let wait = ((delay_seconds.clamp(0.05, 2.0) * RATE as f64).round() as usize).max(1);
    let mut buf_l = vec![0.0_f32; wait];
    let mut buf_r = vec![0.0_f32; wait];
    let feedback = (0.18 + amount * 0.22).clamp(0.0, 0.55) as f32;
    let mut pos = 0;
    for i in 0..input_l.len() {
        let delayed_l = buf_l[pos];
        let delayed_r = buf_r[pos];
        buf_l[pos] = input_l[i] + (delayed_l * 0.72 + delayed_r * 0.28) * feedback;
        buf_r[pos] = input_r[i] + (delayed_r * 0.72 + delayed_l * 0.28) * feedback;
        left[i] += delayed_l * (amount * 0.72) as f32;
        right[i] += delayed_r * (amount * 0.72) as f32;
        pos = (pos + 1) % wait;
    }
}

fn apply_reverb(
    send_l: &[f32],
    send_r: &[f32],
    amount: f64,
    decay_seconds: f64,
    left: &mut [f32],
    right: &mut [f32],
) {
    if amount <= 0.0 {
        return;
    }
    let base = [1557_usize, 1617, 1491, 1422];
    let rt60 = (1.4 + decay_seconds * 2.4).clamp(0.8, 5.0);
    let process = |input: &[f32], output: &mut [f32], offset: usize| {
        let delays: Vec<usize> = base
            .iter()
            .map(|delay| (delay + offset).max(15))
            .collect();
        let mut buffers: Vec<Vec<f32>> = delays.iter().map(|delay| vec![0.0_f32; *delay]).collect();
        let mut positions = [0_usize; 4];
        let mut damp = [0.0_f32; 4];
        let feedback: Vec<f32> = delays
            .iter()
            .map(|delay| 10.0_f64.powf(-3.0 * (*delay as f64 / RATE as f64) / rt60) as f32)
            .collect();
        let gain = (0.25 * amount) as f32;
        for i in 0..input.len() {
            let dry = input[i];
            let mut wet = 0.0_f32;
            for k in 0..4 {
                let p = positions[k];
                let delayed = buffers[k][p];
                damp[k] = delayed * 0.82 + damp[k] * 0.18;
                buffers[k][p] = dry + damp[k] * feedback[k];
                positions[k] = (p + 1) % buffers[k].len();
                wet += delayed;
            }
            output[i] += wet * gain;
        }
    };
    process(send_l, left, 0);
    process(send_r, right, 23);
}

struct ChordSlot {
    start: f64,
    tones: [i32; 4],
}

pub fn render(options: &SoundBedOptions) -> Result<SoundBedAudio> {
    let preset = preset(&options.preset_id)?;
    if !options.duration.is_finite() || !(2.0..=600.0).contains(&options.duration) {
        return Err("Sound bed duration must be between 2 and 600 seconds".into());
    }
    let key_name = options.key.as_deref().unwrap_or(&preset.key);
    let key = key_semitone(key_name)?;
    let tempo = options.tempo.unwrap_or(preset.tempo);
    if !tempo.is_finite() || !(40.0..=220.0).contains(&tempo) {
        return Err("Sound bed tempo must be between 40 and 220 BPM".into());
    }
    let mode = scale(&preset.mode)?;
    let frames = (options.duration * RATE as f64).round() as usize;
    let mut left = vec![0.0_f32; frames];
    let mut right = vec![0.0_f32; frames];
    let mut send_l = vec![0.0_f32; frames];
    let mut send_r = vec![0.0_f32; frames];
    let mut delay_l = vec![0.0_f32; frames];
    let mut delay_r = vec![0.0_f32; frames];
    let mut rng = Rng::new(
        options.seed
            ^ (preset.tempo as u32).wrapping_mul(2_654_435_761)
            ^ (preset.progression.len() as u32).wrapping_mul(40_503),
    );
    let beat = 60.0 / tempo;
    let chord_beats = preset.meter.max(1) as f64 * preset.bars_per_chord.max(1) as f64;
    let chord_seconds = (chord_beats * beat).max(0.4);
    let root_midi = 48 + key;
    let mut slots = Vec::new();
    if !preset.progression.is_empty() {
        let slot_count = ((options.duration / chord_seconds).ceil() as usize).max(1);
        for slot in 0..slot_count {
            let start = slot as f64 * chord_seconds;
            if start >= options.duration - 0.02 {
                break;
            }
            let degree = preset.progression[slot % preset.progression.len()];
            let tones = std::array::from_fn(|k| root_midi + scale_note(mode, degree + [0, 2, 4, 6][k]));
            slots.push(ChordSlot { start, tones });
        }
    }

    // Pad layer.
    if preset.layers.pad > 0.001 {
        let table = pad_table(&preset.pad_wave);
        let attack = 0.9_f64.min(chord_seconds * 0.28);
        let release = 1.25_f64.min(chord_seconds * 0.36);
        let active_length = chord_seconds + release;
        for slot in &slots {
            let start_frame = (slot.start * RATE as f64).round() as usize;
            let end_frame = frames.min(((slot.start + active_length) * RATE as f64).round() as usize);
            if end_frame <= start_frame {
                continue;
            }
            let length = end_frame - start_frame;
            for (j, note) in slot.tones.iter().enumerate() {
                let freq = midi_to_hz(f64::from(*note));
                let detune = (j as f64 - 1.5) * 0.0022 * (0.6 + preset.width);
                let pan = ((j as f64 - 1.5) / 1.5) * preset.width.clamp(0.0, 1.0) * 0.55;
                let angle = (pan.clamp(-1.0, 1.0) + 1.0) * std::f64::consts::FRAC_PI_4;
                let (gl, gr) = (angle.cos(), angle.sin());
                let amp = preset.layers.pad * 0.085;
                let mut phase_l = (j as f64 * 0.173 + slot.start * 0.071).rem_euclid(1.0);
                let mut phase_r = (j as f64 * 0.291 + slot.start * 0.113 + 0.37).rem_euclid(1.0);
                let inc_l = freq * (1.0 + detune) / RATE as f64;
                let inc_r = freq * (1.0 - detune) / RATE as f64;
                for i in 0..length {
                    let t = i as f64 / RATE as f64;
                    let env = (t / attack).min(1.0) * ((active_length - t) / release).min(1.0);
                    if env <= 0.0 {
                        continue;
                    }
                    let v_l = read_table(&table, phase_l) * env * amp;
                    let v_r = read_table(&table, phase_r) * env * amp;
                    let idx = start_frame + i;
                    left[idx] += (v_l * gl) as f32;
                    right[idx] += (v_r * gr) as f32;
                    let send = ((v_l + v_r) * 0.5 * (preset.reverb * 1.5).min(1.0)) as f32;
                    send_l[idx] += send;
                    send_r[idx] += send;
                    phase_l += inc_l;
                    if phase_l >= 1.0 {
                        phase_l -= 1.0;
                    }
                    phase_r += inc_r;
                    if phase_r >= 1.0 {
                        phase_r -= 1.0;
                    }
                }
            }
        }
    }

    // Bass layer.
    if preset.layers.bass > 0.001 {
        let table = pad_table("soft");
        for slot in &slots {
            let freq = midi_to_hz(f64::from(slot.tones[0] - 12));
            let start_frame = (slot.start * RATE as f64).round() as usize;
            let active = chord_seconds.min(options.duration - slot.start);
            if active <= 0.0 {
                continue;
            }
            let end_frame = frames.min(start_frame + (active * RATE as f64).round() as usize);
            let attack = 0.18_f64.min(active * 0.15);
            let inc = freq / RATE as f64;
            let mut phase = 0.0;
            for i in 0..end_frame.saturating_sub(start_frame) {
                let t = i as f64 / RATE as f64;
                let env = (t / attack).min(1.0) * ((active - t) / 0.25).min(1.0);
                if env <= 0.0 {
                    continue;
                }
                let value = read_table(&table, phase) * env * preset.layers.bass * 0.12;
                let idx = start_frame + i;
                left[idx] += (value * 0.72) as f32;
                right[idx] += (value * 0.72) as f32;
                phase += inc;
                if phase >= 1.0 {
                    phase -= 1.0;
                }
            }
        }
    }

    // Key / arpeggio layer.
    if preset.layers.keys > 0.001 {
        let table = key_table(&preset.key_wave);
        let decay_rate = match preset.key_wave.as_str() {
            "bell" => 3.1,
            "pluck" => 4.4,
            "mallet" => 5.2,
            _ => 2.4,
        };
        let steps = ((chord_beats * 2.0).round() as usize).max(4);
        let gate = (0.20 + preset.motion * 0.60).clamp(0.12, 0.88);
        for (slot_index, slot) in slots.iter().enumerate() {
            if slot.start >= options.duration - 0.05 {
                continue;
            }
            let pool: Vec<i32> = slot
                .tones
                .iter()
                .map(|note| note + 12)
                .chain(std::iter::once(slot.tones[0] + 24))
                .collect();
            for step in 0..steps {
                if step > 0 && rng.next() > gate * preset.layers.keys {
                    continue;
                }
                let step_time = step as f64 * beat * 0.5
                    + if step % 2 == 1 { preset.swing * beat * 0.14 } else { 0.0 };
                let when = slot.start + step_time + (rng.next() - 0.5) * beat * 0.02;
                if when >= options.duration - 0.03 {
                    continue;
                }
                let contour = slot_index * 3 + step;
                let index = (step + contour) % pool.len();
                let note = pool[index] + if rng.next() < 0.12 { 12 } else { 0 };
                let velocity = 0.62 + rng.next() * 0.38;
                let pan = ((step + 1) as f64 * 1.7 + slot_index as f64 * 0.8)
                    .sin()
                    * preset.width.clamp(0.0, 1.0)
                    * 0.65;
                let angle = (pan.clamp(-1.0, 1.0) + 1.0) * std::f64::consts::FRAC_PI_4;
                let (gl, gr) = (angle.cos(), angle.sin());
                let start_frame = (when * RATE as f64).round() as usize;
                let active = 2.2_f64.min(options.duration - when);
                let end_frame = frames.min(start_frame + (active * RATE as f64).round() as usize);
                let inc = midi_to_hz(f64::from(note)) / RATE as f64;
                let amp = preset.layers.keys * 0.13 * velocity * (0.75 + preset.brightness * 0.35);
                let mut phase = 0.0;
                for i in 0..end_frame.saturating_sub(start_frame) {
                    let t = i as f64 / RATE as f64;
                    let env = (1.0 - (-t * 180.0).exp()) * (-t * decay_rate).exp();
                    if env < 0.0001 && t > 0.05 {
                        break;
                    }
                    let value = read_table(&table, phase) * env * amp;
                    let idx = start_frame + i;
                    let (vl, vr) = ((value * gl) as f32, (value * gr) as f32);
                    left[idx] += vl;
                    right[idx] += vr;
                    delay_l[idx] += vl;
                    delay_r[idx] += vr;
                    let send = (preset.reverb * 1.4).min(1.0) as f32;
                    send_l[idx] += vl * send;
                    send_r[idx] += vr * send;
                    phase += inc;
                    if phase >= 1.0 {
                        phase -= 1.0;
                    }
                }
            }
        }
    }

    // Shimmer / chime accents.
    if preset.layers.shimmer > 0.001 {
        let table = pad_table("glass");
        for (slot_index, slot) in slots.iter().enumerate() {
            if slot_index % 2 != 0 && slot_index != 0 {
                continue;
            }
            let note = slot.tones[(slot_index + options.seed as usize) % slot.tones.len()] + 24;
            let when = slot.start + 0.35_f64.min(chord_seconds * 0.12);
            if when >= options.duration - 0.05 {
                continue;
            }
            let active = 3.2_f64.min(options.duration - when);
            let start_frame = (when * RATE as f64).round() as usize;
            let end_frame = frames.min(start_frame + (active * RATE as f64).round() as usize);
            let inc = midi_to_hz(f64::from(note)) / RATE as f64;
            let pan = if slot_index % 2 == 0 { -1.0 } else { 1.0 }
                * preset.width.clamp(0.0, 1.0)
                * 0.45;
            let angle = (pan.clamp(-1.0, 1.0) + 1.0) * std::f64::consts::FRAC_PI_4;
            let (gl, gr) = (angle.cos(), angle.sin());
            let amp = preset.layers.shimmer * 0.055;
            let mut phase = 0.0;
            for i in 0..end_frame.saturating_sub(start_frame) {
                let t = i as f64 / RATE as f64;
                let env = (t / 0.06).min(1.0) * (-t * 1.6).exp();
                let value = read_table(&table, phase) * env * amp;
                let idx = start_frame + i;
                left[idx] += (value * gl) as f32;
                right[idx] += (value * gr) as f32;
                send_l[idx] += (value * gl * 1.3) as f32;
                send_r[idx] += (value * gr * 1.3) as f32;
                phase += inc;
                if phase >= 1.0 {
                    phase -= 1.0;
                }
            }
        }
    }

    // Pulse / rhythm layer.
    if preset.rhythm != "none" && preset.layers.pulse > 0.001 {
        let pulse_amp = preset.layers.pulse;
        let beat_count = ((chord_seconds / beat).round() as usize).max(1);
        let add_kick = |left: &mut [f32], right: &mut [f32], when: f64, strength: f64, low: bool| {
            if when < 0.0 || when >= options.duration - 0.03 {
                return;
            }
            let start_frame = (when * RATE as f64).round() as usize;
            let len = (0.42 * RATE as f64).round() as usize;
            let len = len.min(frames.saturating_sub(start_frame));
            let (base, sweep) = if low { (40.0, 42.0) } else { (52.0, 58.0) };
            let mut phase = 0.0;
            for i in 0..len {
                let t = i as f64 / RATE as f64;
                let f = base + sweep * (-t * 32.0).exp();
                phase += std::f64::consts::TAU * f / RATE as f64;
                let env = (t / 0.004).min(1.0) * (-t * if low { 15.0 } else { 12.0 }).exp();
                let value = phase.sin() * env * strength * pulse_amp * 0.14;
                let idx = start_frame + i;
                left[idx] += (value * 0.76) as f32;
                right[idx] += (value * 0.76) as f32;
            }
        };
        let add_tick = |left: &mut [f32], right: &mut [f32], rng: &mut Rng, when: f64, pan: f64, strength: f64| {
            if when < 0.0 || when >= options.duration - 0.02 {
                return;
            }
            let start_frame = (when * RATE as f64).round() as usize;
            let len = ((0.07 * RATE as f64).round() as usize).min(frames.saturating_sub(start_frame));
            let mut prev = 0.0;
            for i in 0..len {
                let t = i as f64 / RATE as f64;
                let noise = rng.next() * 2.0 - 1.0;
                let high = noise - prev * 0.86;
                prev = noise;
                let value = high * (-t * 75.0).exp() * pulse_amp * 0.028 * strength;
                add_pan(left, right, start_frame + i, value, pan);
            }
        };
        for slot in &slots {
            for b in 0..beat_count {
                let when = slot.start + b as f64 * beat;
                match preset.rhythm.as_str() {
                    "pulse" => {
                        if b % 2 == 0 {
                            add_kick(&mut left, &mut right, when, 1.0, false);
                        }
                    }
                    "heartbeat" => {
                        if b % 2 == 0 {
                            add_kick(&mut left, &mut right, when, 0.85, true);
                            add_kick(&mut left, &mut right, when + 0.19 * beat, 0.55, true);
                        }
                    }
                    "ticks" => {
                        if b % 2 == 0 {
                            add_kick(&mut left, &mut right, when, 0.55, true);
                        }
                        add_tick(&mut left, &mut right, &mut rng, when + beat * 0.25, -0.25 * preset.width, 0.7);
                        add_tick(&mut left, &mut right, &mut rng, when + beat * 0.75, 0.25 * preset.width, 0.8);
                    }
                    "lift" => {
                        if b % 2 == 0 {
                            add_kick(&mut left, &mut right, when, 0.95, false);
                        }
                        if b % 2 == 1 {
                            add_tick(&mut left, &mut right, &mut rng, when + beat * 0.25, -0.2, 0.65);
                        }
                        add_tick(&mut left, &mut right, &mut rng, when + beat * 0.5, 0.2, 0.8);
                    }
                    _ => {}
                }
            }
        }
    }

    apply_delay(
        &delay_l,
        &delay_r,
        ((60.0 / tempo) * 0.75).clamp(0.12, 1.4),
        preset.delay,
        &mut left,
        &mut right,
    );
    apply_reverb(
        &send_l,
        &send_r,
        preset.reverb,
        0.7 + preset.reverb,
        &mut left,
        &mut right,
    );

    let fade_in = 1.2_f64.min(options.duration * 0.12);
    let fade_out = 2.4_f64.min(options.duration * 0.20);
    let target_peak = 0.48 + preset.energy * 0.08;
    let mut peak = 0.0_f64;
    for i in 0..frames {
        let t = i as f64 / RATE as f64;
        let env = smooth(t / fade_in) * smooth((options.duration - t) / fade_out);
        left[i] = (f64::from(left[i]) * env) as f32;
        right[i] = (f64::from(right[i]) * env) as f32;
        peak = peak.max(f64::from(left[i]).abs()).max(f64::from(right[i]).abs());
    }
    if peak > 1e-8 {
        let gain = (target_peak / peak) as f32;
        for i in 0..frames {
            left[i] *= gain;
            right[i] *= gain;
        }
    }
    if left.iter().chain(right.iter()).any(|sample| !sample.is_finite()) {
        return Err("Sound bed synthesis produced a non-finite sample".into());
    }
    Ok(SoundBedAudio {
        preset,
        duration: frames as f64 / RATE as f64,
        sample_rate: RATE as u32,
        left,
        right,
    })
}

pub fn render_to_wav(options: &SoundBedOptions, output: &str) -> Result<SoundBedAudio> {
    if Path::new(output).exists() {
        return Err("Output already exists; choose a new filename".into());
    }
    let audio = render(options)?;
    let target = Path::new(output);
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let staging = tempfile::tempdir_in(parent).map_err(|e| e.to_string())?;
    let staged = staging.path().join("sound-bed.wav");
    {
        let spec = WavSpec {
            channels: 2,
            sample_rate: audio.sample_rate,
            bits_per_sample: 32,
            sample_format: SampleFormat::Float,
        };
        let mut writer = WavWriter::create(&staged, spec).map_err(|e| e.to_string())?;
        for (left, right) in audio.left.iter().zip(audio.right.iter()) {
            writer.write_sample(*left).map_err(|e| e.to_string())?;
            writer.write_sample(*right).map_err(|e| e.to_string())?;
        }
        writer.finalize().map_err(|e| e.to_string())?;
    }
    std::fs::hard_link(&staged, target).map_err(|e| {
        if target.exists() {
            "Output already exists; choose a new filename".to_owned()
        } else {
            format!("Cannot publish sound bed: {e}")
        }
    })?;
    Ok(audio)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_unique_curated_presets() {
        let list = presets().unwrap();
        assert!(list.len() >= 24);
        let mut ids = std::collections::HashSet::new();
        for preset in &list {
            assert!(ids.insert(preset.id.clone()), "duplicate {}", preset.id);
            assert!(preset.progression.len() >= 2);
            assert!((40.0..=220.0).contains(&preset.tempo));
        }
    }

    #[test]
    fn renders_deterministically_and_varies_with_seed() {
        let options = SoundBedOptions {
            preset_id: "warm-teal".into(),
            duration: 4.0,
            seed: 7,
            key: None,
            tempo: None,
        };
        let a = render(&options).unwrap();
        let b = render(&options).unwrap();
        assert_eq!(a.left, b.left);
        assert_eq!(a.right, b.right);
        let c = render(&SoundBedOptions { seed: 8, ..options }).unwrap();
        let max_diff = a
            .left
            .iter()
            .zip(c.left.iter())
            .map(|(x, y)| (x - y).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_diff > 0.001);
        assert_eq!(a.left.len(), 192_000);
    }

    #[test]
    fn every_preset_is_finite_and_has_headroom() {
        for preset in presets().unwrap() {
            let audio = render(&SoundBedOptions {
                preset_id: preset.id.clone(),
                duration: 2.0,
                seed: 3,
                key: None,
                tempo: None,
            })
            .unwrap();
            assert_eq!(audio.left.len(), 96_000);
            assert!(audio.peak() > 0.15, "{} is too quiet", preset.id);
            assert!(audio.peak() <= 0.57, "{} clips", preset.id);
            assert!(audio.left.iter().chain(audio.right.iter()).all(|sample| sample.is_finite()));
        }
    }

    #[test]
    fn validates_inputs_and_does_not_overwrite() {
        let folder = tempfile::tempdir().unwrap();
        let output = folder.path().join("bed.wav");
        let options = || SoundBedOptions {
            preset_id: "crisp-open".into(),
            duration: 2.0,
            seed: 1,
            key: None,
            tempo: None,
        };
        render_to_wav(&options(), output.to_str().unwrap()).unwrap();
        assert!(render_to_wav(&options(), output.to_str().unwrap()).is_err());
        assert!(render(&SoundBedOptions { preset_id: "missing".into(), ..options() }).is_err());
        assert!(render(&SoundBedOptions { duration: 1.0, ..options() }).is_err());
        assert!(render(&SoundBedOptions { key: Some("H".into()), ..options() }).is_err());
        assert!(render(&SoundBedOptions { tempo: Some(10.0), ..options() }).is_err());
    }
}
