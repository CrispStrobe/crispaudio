//! Two AAF or portable edits share numbered PCM32 WAVs. Rendered and dry
//! material live in separate edits so opening one never sums them together.
//! No locator from either edit or the history is used as a filesystem path.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

mod text;
pub use super::transfer::BLOCK;
pub use text::{Format, Portable, WaveSpec};
pub type Queue = transfer::Queue<Stage>;
pub type Reservation = transfer::Reservation<Stage>;

const MAX_MEDIA: u64 = 64 << 30;
const MAX_HISTORY: usize = 8 << 20;

fn number(name: &str) -> Result<usize> {
    let n = name
        .strip_prefix("media/")
        .and_then(|s| s.strip_suffix(".wav"))
        .filter(|s| s.len() == 4 && s.bytes().all(|c| c.is_ascii_digit()))
        .and_then(|s| s.parse().ok())
        .filter(|n| (1..=1024).contains(n))
        .ok_or_else(invalid)?;
    Ok(n)
}

fn path(root: &Path, n: usize) -> PathBuf {
    root.join("media").join(format!("{n:04}.wav"))
}

struct Composition {
    edit: Edit,
    numbers: Vec<usize>,
}

impl Composition {
    fn bind(mut edit: Edit, output: &Path, media: &mut BTreeMap<usize, Wave>) -> Result<Self> {
        check(edit.sources.len() <= 512)?;
        let mut numbers = Vec::new();
        for src in &mut edit.sources {
            let n = number(&src.url)?;
            numbers.push(n);
            src.url = pcm::local_url(path(output, n).to_str().ok_or_else(invalid)?)?;
            // Two different file clocks or reel names can describe one WAV.
            let wave = media.entry(n).or_insert(Wave {
                sample_rate: src.rate,
                channels: src.channels,
                bits: 32,
                frames: src.frames,
            });
            check(
                wave.sample_rate == src.rate
                    && wave.channels == src.channels
                    && wave.frames == src.frames,
            )?;
        }
        edit.prepare_export()?;
        Ok(Self { edit, numbers })
    }

    fn write(&self, stage: &Path, name: &str, cancelled: &dyn Fn() -> bool) -> Result<()> {
        let mut summaries = Vec::new();
        for (&n, src) in self.numbers.iter().zip(&self.edit.sources) {
            checkpoint(&cancelled)?;
            summaries.push(pcm::inspect(&path(stage, n), src)?.summary);
        }
        let target = stage.join(name);
        save(&target, &write::encode(&self.edit, &summaries)?)?;
        checkpoint(&cancelled)?;
        check(import(&target)? == self.edit)
    }
}

fn save(target: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = File::create_new(target)?;
    file.write_all(bytes)?;
    file.sync_all()
}

// The sidecar is inert. Check the render-to-edit links without treating
// effect parameters as commands or input paths, and preserve the exact JSON.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    version: u32,
    sample_rate: u32,
    items: Vec<Render>,
    #[serde(default)]
    gain_automation: Vec<GainLane>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GainLane {
    track: u32,
    keyframes: usize,
    physical_keys: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Render {
    file: String,
    mode: String,
    start: u64,
    length: u64,
    tail_frames: u64,
    padding_frames: Option<u64>,
    inputs: Vec<Input>,
}

#[derive(Deserialize)]
struct Input {
    clips: Vec<Recording>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recording {
    file: String,
    start_time: f64,
    source_offset: f64,
    duration: f64,
}

// The same sample grid as toAaf. Never quantize an off-grid input just to
// make a render history agree with the editable original.
fn sample(time: f64, rate: u32) -> Result<u64> {
    let frame = time * rate as f64;
    check(frame >= 0.0 && (frame - frame.round()).abs() <= 0.00005)?;
    Ok(frame.round() as u64)
}

fn validate(history: &str, timeline: &Composition, originals: &Composition) -> Result<()> {
    check(history.len() <= MAX_HISTORY && timeline.edit.clock == originals.edit.clock)?;
    let history: History = serde_json::from_str(history)?;
    check(history.version == 1 && !history.items.is_empty())?;
    // Account for each dry clip occurrence exactly once, either as an
    // unaffected cut or as an input to one print. Repeated cuts and aliases
    // can have the same file number and timing.
    let mut dry = HashMap::new();
    let mut expected = Vec::new();
    let mut used = Vec::new();
    for track in &originals.edit.tracks {
        for clip in &track.clips {
            let n = originals.numbers[clip.source];
            dry.insert(n, track.rate);
            expected.push((n, clip.start, clip.offset, clip.length));
        }
    }
    let mut rendered = HashMap::new();
    for track in &timeline.edit.tracks {
        for clip in &track.clips {
            let n = timeline.numbers[clip.source];
            if dry.contains_key(&n) {
                used.push((n, clip.start, clip.offset, clip.length));
            } else {
                check(
                    track.rate == history.sample_rate
                        && clip.offset == 0
                        && clip.length == timeline.edit.sources[clip.source].frames
                        && clip.gain == 1.0
                        && clip.fade_in == 0
                        && clip.fade_out == 0
                        && rendered.insert(n, (track, clip)).is_none(),
                )?;
            }
        }
    }
    for item in history.items {
        let (track, clip) = rendered.remove(&number(&item.file)?).ok_or_else(invalid)?;
        check(
            match item.mode.as_str() {
                "clip" => item.inputs.len() == 1 && item.inputs[0].clips.len() == 1,
                "track" | "group" => {
                    track.volume == 1.0
                        && track.gain_points.is_empty()
                        && track.clips.len() == 1
                        && clip.start == 0
                }
                _ => false,
            } && item.start == clip.start
                && item.length == clip.length
                && item.padding_frames.is_none()
                && item.tail_frames < item.length
                && item.inputs.iter().any(|i| !i.clips.is_empty()),
        )?;
        // Match streamingMixer's project clock independently of the dry
        // source clock. Round absolute endpoints, never the duration alone.
        // Strips start at zero and run through the last contributing cut.
        let hz = f64::from(history.sample_rate);
        let mut last = 0.0_f64;
        for input in item.inputs {
            for recording in input.clips {
                let n = number(&recording.file)?;
                let rate = *dry.get(&n).ok_or_else(invalid)?;
                used.push((
                    n,
                    sample(recording.start_time, rate)?,
                    sample(recording.source_offset, rate)?,
                    sample(recording.duration, rate)?,
                ));
                check(used.len() <= expected.len())?;
                let first = (recording.start_time * hz).round();
                let end = ((recording.start_time + recording.duration) * hz).round();
                check(end > first && (item.mode != "clip" || first == clip.start as f64))?;
                last = last.max(end);
            }
        }
        check(last == (clip.start + clip.length - item.tail_frames) as f64)?;
    }
    used.sort_unstable();
    expected.sort_unstable();
    check(rendered.is_empty() && used == expected)
}

enum Edits {
    Aaf(Box<(Composition, Composition)>),
    Text(text::Pair),
}

pub struct Stage {
    // Close pending output before removing the directory on Windows.
    file: Option<File>,
    dir: tempfile::TempDir,
    output: PathBuf,
    parent: PathBuf,
    edits: Edits,
    history: String,
    waves: Vec<Wave>,
    hashes: Vec<String>,
    offset: u64,
    hash: Sha256,
}

impl Stage {
    fn open(output: PathBuf, edit: Edit, originals: Edit, history: String) -> Result<Self> {
        let mut media = BTreeMap::new();
        let timeline = Composition::bind(edit, &output, &mut media)?;
        let originals = Composition::bind(originals, &output, &mut media)?;
        check(media.keys().copied().eq(1..=media.len()))?;
        let edits = Edits::Aaf(Box::new((timeline, originals)));
        Self::create(output, edits, history, media.into_values().collect())
    }

    fn create(output: PathBuf, edits: Edits, history: String, waves: Vec<Wave>) -> Result<Self> {
        let parent = destination(&output)?;
        let mut bytes = 0;
        for wave in &waves {
            bytes += wave.bytes();
            if !riff_payload(wave.payload()) || bytes > MAX_MEDIA {
                return Err(ErrorKind::FileTooLarge.into());
            }
        }
        match &edits {
            Edits::Aaf(pair) => validate(&history, &pair.0, &pair.1)?,
            Edits::Text(pair) => bytes += pair.bytes(),
        }
        let dir = staging(&parent, bytes + history.len() as u64)?;
        fs::create_dir(dir.path().join("media"))?;
        Ok(Self {
            file: None,
            dir,
            output,
            parent,
            edits,
            history,
            waves,
            hashes: Vec::new(),
            offset: 0,
            hash: Sha256::new(),
        })
    }

    fn write(&mut self, n: usize, offset: u64, bytes: &[u8]) -> Result<()> {
        check(
            n == self.hashes.len() + 1
                && offset == self.offset
                && (1..=BLOCK).contains(&bytes.len()),
        )?;
        let wave = self.waves.get(n - 1).ok_or_else(invalid)?;
        let end = self.offset + bytes.len() as u64;
        check(end <= wave.bytes() && end >= 44 && (end - 44).is_multiple_of(wave.stride() as u64))?;
        if let Edits::Text(pair) = &self.edits {
            pair.check_padding(n, wave, end, bytes)?;
        }
        if self.offset == 0 {
            check(bytes.starts_with(&wave.header()))?;
            self.file = Some(File::create_new(path(self.dir.path(), n))?);
        }
        let file = self.file.as_mut().ok_or_else(invalid)?;
        file.write_all(bytes)?;
        self.hash.update(bytes);
        self.offset = end;
        if end == wave.bytes() {
            file.sync_all()?;
            check(file.metadata()?.len() == end)?;
            self.file = None;
            self.hashes
                .push(format!("{:x}", self.hash.finalize_reset()));
            self.offset = 0;
        }
        Ok(())
    }

    fn verify(&self, cancelled: &dyn Fn() -> bool) -> Result<()> {
        check(self.hashes.len() == self.waves.len())?;
        let stage = self.dir.path();
        for (i, hash) in self.hashes.iter().enumerate() {
            checkpoint(&cancelled)?;
            let (len, actual) = portable::digest(&path(stage, i + 1), cancelled)?;
            check(len == self.waves[i].bytes() && &actual == hash)?;
        }
        match &self.edits {
            Edits::Aaf(pair) => {
                pair.0.write(stage, "Timeline.aaf", cancelled)?;
                pair.1.write(stage, "Originals.aaf", cancelled)?;
            }
            Edits::Text(pair) => pair.write(stage, cancelled)?,
        }
        let sidecar = stage.join("processing.json");
        save(&sidecar, self.history.as_bytes())?;
        check(load(&sidecar)? == self.history.as_bytes())
    }

    fn publish(self) -> Result<()> {
        publish(self.dir, &self.output, &self.parent)
    }
}

impl Reservation {
    pub fn open_portable(self, output: PathBuf, request: Portable) -> Result<String> {
        self.start(request.stage(output))
    }

    pub fn open(
        self,
        output: PathBuf,
        edit: Edit,
        originals: Edit,
        history: String,
    ) -> Result<String> {
        self.start(Stage::open(output, edit, originals, history))
    }
}

impl Queue {
    pub fn write(
        &self,
        owner: &str,
        token: &str,
        file: usize,
        offset: u64,
        bytes: &[u8],
    ) -> Result<()> {
        self.update(owner, token, |stage| stage.write(file, offset, bytes))
    }

    pub fn publish(&self, owner: &str, token: &str) -> Result<()> {
        self.finish(owner, token, Stage::verify, Stage::publish)
    }
}

#[cfg(test)]
mod tests;
