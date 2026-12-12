//! Consolidate approved PCM into trimmed WAVs or embedded AAF. Preview and export use
//! the same immutable plan. Staging is private until all readbacks succeed.
use super::*;
use std::{
    fs,
    io::{ErrorKind, SeekFrom},
    path::{Component, PathBuf},
};

mod extract;
pub use extract::{extract, extract_with_cancel, ExtractionQueue, LinkedExtraction};
pub mod otioz;
mod platform;
pub mod portable;
mod queue;
pub mod selective;
mod transfer;
pub use queue::{Queue, Review};

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channels {
    #[default]
    Keep,
    Split,
    Left,
    Right,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    Left,
    Right,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    output: PathBuf,
    handles: u32,
    embedded: bool,
    channels: Channels,
    pcm_bytes: u64,
    copied_wav_bytes: u64,
    media: Vec<Window>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    name: String,
    clip_name: String,
    channel: Option<Side>,
    #[serde(flatten)]
    wave: Wave,
    head: u64,
    tail: u64,
    duration: u64,
    #[serde(skip)]
    source: usize,
    #[serde(skip)]
    first: u64,
}

pub struct Plan {
    preview: Preview,
    output: PathBuf,
    parent: PathBuf,
    inputs: Vec<pcm::Pcm>,
    identities: Vec<(usize, String)>,
    edit: Edit,
}

#[derive(Debug)]
pub struct SourceChanged;
impl std::fmt::Display for SourceChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PCM source changed after review")
    }
}
impl std::error::Error for SourceChanged {}

fn changed(_: io::Error) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, SourceChanged)
}

fn checkpoint(cancelled: &impl Fn() -> bool) -> Result<()> {
    if cancelled() {
        Err(ErrorKind::Interrupted.into())
    } else {
        Ok(())
    }
}

fn vacant(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Ok(_) => Err(ErrorKind::AlreadyExists.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

impl Clock {
    // Add the start of the retained sample interval to the file clock.
    // Bounds checked by Edit::validate keep the products well within u128.
    fn advance(&self, first: u64, hz: u32) -> Result<Self> {
        let (n, d) = self.sub.unwrap_or((0, 1));
        let scale = hz as u128 * self.den as u128;
        let numerator = n as u128 * scale + first as u128 * self.num as u128 * d as u128;
        let denominator = d as u128 * scale;
        let remainder = numerator % denominator;
        let mut clock = self.clone();
        clock.frame += (numerator / denominator) as u64;
        clock.sub = if remainder == 0 {
            None
        } else {
            let (mut a, mut b) = (denominator, remainder);
            while b != 0 {
                (a, b) = (b, a % b);
            }
            check(denominator / a < 1u128 << 53)?;
            Some(((remainder / a) as u64, (denominator / a) as u64))
        };
        clock.validate()?;
        Ok(clock)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Wave {
    sample_rate: u32,
    channels: u32,
    bits: u32,
    frames: u64,
}

impl Wave {
    fn stride(&self) -> u32 {
        self.channels * (self.bits / 8)
    }
    fn payload(&self) -> u64 {
        self.frames * self.stride() as u64
    }
    fn header_size(payload: u64) -> u64 {
        if riff_payload(payload) {
            44
        } else {
            80
        }
    }

    fn file_size(payload: u64) -> u64 {
        Self::header_size(payload) + payload + payload % 2
    }

    fn bytes(&self) -> u64 {
        Self::file_size(self.payload())
    }

    fn header(&self) -> Vec<u8> {
        let payload = self.payload();
        let mut header = Vec::with_capacity(Self::header_size(payload) as usize);
        let data_size = if riff_payload(payload) {
            header.extend(b"RIFF");
            header.extend(((self.bytes() - 8) as u32).to_le_bytes());
            header.extend(b"WAVE");
            payload as u32
        } else {
            header.extend(b"RF64");
            header.extend(u32::MAX.to_le_bytes());
            header.extend(b"WAVEds64");
            header.extend(28u32.to_le_bytes());
            header.extend((self.bytes() - 8).to_le_bytes());
            header.extend(payload.to_le_bytes());
            header.extend(self.frames.to_le_bytes());
            header.extend(0u32.to_le_bytes());
            u32::MAX
        };
        header.extend(b"fmt ");
        header.extend(16u32.to_le_bytes());
        header.extend(1u16.to_le_bytes());
        header.extend((self.channels as u16).to_le_bytes());
        header.extend(self.sample_rate.to_le_bytes());
        header.extend((self.sample_rate * self.stride()).to_le_bytes());
        header.extend((self.stride() as u16).to_le_bytes());
        header.extend((self.bits as u16).to_le_bytes());
        header.extend(b"data");
        header.extend(data_size.to_le_bytes());
        header
    }

    fn write(
        &self,
        path: &Path,
        src: &Source,
        fill: impl FnOnce(&mut File) -> Result<()>,
    ) -> Result<Vec<u8>> {
        check((1..=MAX_PCM).contains(&self.payload()))?;
        let mut output = File::create_new(path)?;
        let header = self.header();
        output.write_all(&header)?;
        fill(&mut output)?;
        if !self.payload().is_multiple_of(2) {
            output.write_all(&[0])?;
        }
        output.sync_all()?;
        check(output.metadata()?.len() == self.bytes())?;
        drop(output);
        let wav = pcm::inspect_for(path, src, !riff_payload(self.payload()))?;
        check(wav.summary == header[..header.len() - 8] && wav.offset == header.len() as u64)?;
        Ok(wav.summary)
    }
}

impl Window {
    // Always read complete input frames. Selecting a channel changes the
    // destination stride but never the source seek or the time axis.
    fn blocks(
        &self,
        pcm: &pcm::Pcm,
        cancelled: &impl Fn() -> bool,
        mut consume: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<()> {
        let mut input = pcm.open_unchanged().map_err(changed)?;
        input.seek(SeekFrom::Start(pcm.offset + self.first * pcm.stride as u64))?;
        let stride = pcm.stride as usize;
        let width = (self.wave.bits / 8) as usize;
        let mut buffer = vec![0u8; 65536 * stride];
        let mut remaining = self.wave.frames;
        while remaining > 0 {
            checkpoint(cancelled)?;
            let count = remaining.min(65536) as usize;
            let block = &mut buffer[..count * stride];
            input.read_exact(block).map_err(changed)?;
            if let Some(side) = self.channel {
                let offset = usize::from(side == Side::Right) * width;
                for i in 0..count {
                    let from = i * stride + offset;
                    block.copy_within(from..from + width, i * width);
                }
            }
            let samples = &mut block[..count * self.wave.stride() as usize];
            if pcm.summary.starts_with(b"FORM") {
                for sample in samples.chunks_exact_mut(width) {
                    sample.reverse();
                }
            }
            consume(samples)?;
            remaining -= count as u64;
        }
        pcm.verify(&input).map_err(changed)
    }
}

// Split stereo into consecutive mono tracks. In a mixed lane retain mono
// events once, leaving filler at those positions on the second track.
fn lanes(track: &Track, sources: &[Source], mode: Channels) -> &'static [Option<Side>] {
    if !track
        .clips
        .iter()
        .any(|clip| sources[clip.source].channels == 2)
    {
        return &[None];
    }
    match mode {
        Channels::Keep => &[None],
        Channels::Left => &[Some(Side::Left)],
        Channels::Right => &[Some(Side::Right)],
        Channels::Split => &[Some(Side::Left), Some(Side::Right)],
    }
}

fn destination(output: &Path) -> Result<PathBuf> {
    check(output.is_absolute() && !output.components().any(|c| c == Component::ParentDir))?;
    let parent = output.parent().ok_or_else(invalid)?;
    check(parent.is_dir())?;
    vacant(output)?;
    parent.canonicalize()
}

/// `output` is a new folder inside a user-chosen existing parent.
pub fn preview(edit: Edit, selected: &[String], output: &Path, handles: u32) -> Result<Plan> {
    preview_with(edit, selected, output, handles, false, Channels::Keep)
}

pub fn preview_with(
    mut edit: Edit,
    selected: &[String],
    output: &Path,
    handles: u32,
    embedded: bool,
    channels: Channels,
) -> Result<Plan> {
    edit.prepare_export()?;
    check(
        matches!(handles, 0 | 1 | 2 | 5 | 10)
            && edit.tracks.iter().map(|t| t.clips.len()).sum::<usize>() <= 512,
    )?;
    let parent = destination(output)?;
    let inputs = pcm::approved(&edit, selected, embedded)?;
    for input in &inputs {
        input.open_unchanged().map_err(changed)?;
    }
    let mut preview = Preview {
        output: output.join("edit.aaf"),
        handles,
        embedded,
        channels,
        pcm_bytes: 0,
        copied_wav_bytes: 0,
        media: vec![],
    };
    let mut sources = vec![];
    for original in std::mem::take(&mut edit.tracks) {
        for (lane, &side) in lanes(&original, &edit.sources, channels).iter().enumerate() {
            check(edit.tracks.len() < 128)?;
            let suffix = match side {
                Some(Side::Left) => " L",
                Some(Side::Right) => " R",
                None => "",
            };
            let mut track = Track {
                name: format!("{}{suffix}", original.name),
                rate: original.rate,
                length: original.length,
                volume: original.volume,
                gain_points: original.gain_points.clone(),
                clips: vec![],
            };
            for clip in &original.clips {
                let src = &edit.sources[clip.source];
                if lane > 0 && src.channels == 1 {
                    continue;
                }
                check(sources.len() < 512)?;
                let channel = side.filter(|_| src.channels == 2);
                let pcm = &inputs[clip.source];
                let extension = handles as u64 * src.rate as u64;
                let first = clip.offset.saturating_sub(extension);
                let end = clip.offset + clip.length;
                let stop = (end + extension).min(src.frames);
                let name = format!("{:04}.wav", sources.len() + 1);
                let url = if embedded {
                    String::new()
                } else {
                    pcm::local_url(
                        output
                            .join("media")
                            .join(&name)
                            .to_str()
                            .ok_or_else(invalid)?,
                    )?
                };
                let wave = Wave {
                    sample_rate: src.rate,
                    channels: if channel.is_some() { 1 } else { src.channels },
                    bits: pcm.stride as u32 * 8 / src.channels,
                    frames: stop - first,
                };
                check(embedded || riff_payload(wave.payload()))?;
                preview.pcm_bytes += wave.payload();
                if embedded {
                    if preview.pcm_bytes > MAX_PCM {
                        return Err(ErrorKind::FileTooLarge.into());
                    }
                } else {
                    preview.copied_wav_bytes += wave.bytes();
                }
                track.clips.push(Clip {
                    source: sources.len(),
                    name: clip.name.clone(),
                    start: clip.start,
                    offset: clip.offset - first,
                    length: clip.length,
                    gain: clip.gain,
                    fade_in: clip.fade_in,
                    fade_out: clip.fade_out,
                });
                sources.push(Source {
                    name: name.clone(),
                    url,
                    reel: src.reel.clone(),
                    rate: src.rate,
                    channels: wave.channels,
                    frames: wave.frames,
                    clock: src
                        .clock
                        .as_ref()
                        .map(|tc| tc.advance(first, src.rate))
                        .transpose()?,
                });
                preview.media.push(Window {
                    name,
                    clip_name: clip.name.clone(),
                    channel,
                    wave,
                    head: clip.offset - first,
                    tail: stop - end,
                    duration: clip.length,
                    source: clip.source,
                    first,
                });
            }
            edit.tracks.push(track);
        }
    }
    edit.sources = sources;
    edit.validate_profile(embedded)?;
    Ok(Plan {
        preview,
        output: output.to_owned(),
        parent,
        inputs,
        identities: vec![],
        edit,
    })
}

fn staging(parent: &Path, required: u64) -> Result<tempfile::TempDir> {
    if platform::available(parent)? <= required {
        return Err(ErrorKind::StorageFull.into());
    }
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.prefix(".aaf-").tempdir_in(parent)
}

fn publish(stage: tempfile::TempDir, output: &Path, parent: &Path) -> Result<()> {
    check(output.parent().ok_or_else(invalid)?.canonicalize()? == parent)?;
    let destination = parent.join(output.file_name().ok_or_else(invalid)?);
    platform::publish(stage.path(), &destination)?;
    // After a successful rename the old temporary path is no longer ours.
    let _ = stage.keep();
    Ok(())
}

/// PCM identity from the project, in original source order, before trimming.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OriginalIdentity {
    bits: u32,
    sha256: String,
}

#[derive(Debug)]
pub struct IdentityMismatch;
impl std::fmt::Display for IdentityMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Selected PCM does not match the linked recording")
    }
}
impl std::error::Error for IdentityMismatch {}

fn identity_error() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, IdentityMismatch)
}

impl Plan {
    /// Bind picker results to an immutable preview. A clock alias may
    /// reference the same input again, but it cannot change its digest.
    pub fn with_identities(mut self, expected: Vec<Option<OriginalIdentity>>) -> Result<Self> {
        check(
            self.preview.embedded
                && self.identities.is_empty()
                && expected.len() == self.inputs.len(),
        )?;
        let mut seen = std::collections::HashMap::new();
        for (i, (input, identity)) in self.inputs.iter().zip(expected).enumerate() {
            let Some(id) = identity else { continue };
            if input.summary.starts_with(b"FORM")
                || id.bits != input.bits
                || id.sha256.len() != 64
                || !id
                    .sha256
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(identity_error());
            }
            if let Some(previous) = seen.insert(&input.path, id.sha256.clone()) {
                if previous != id.sha256 {
                    return Err(identity_error());
                }
            } else {
                self.identities.push((i, id.sha256));
            }
        }
        check(!self.identities.is_empty())?;
        Ok(self)
    }

    pub fn report(&self) -> &Preview {
        &self.preview
    }

    fn stage(&self, cancelled: impl Fn() -> bool) -> Result<tempfile::TempDir> {
        checkpoint(&cancelled)?;
        vacant(&self.output)?;
        let embedded = self.preview.embedded;
        for (index, digest) in &self.identities {
            extract::verify_original(&self.inputs[*index], digest, &cancelled)?;
        }
        let stage = staging(
            &self.parent,
            if embedded {
                self.preview.pcm_bytes
            } else {
                self.preview.copied_wav_bytes
            },
        )?;
        let aaf = stage.path().join("edit.aaf");
        if embedded {
            self.embed(&aaf, &cancelled)?;
        } else {
            let media = stage.path().join("media");
            fs::create_dir(&media)?;
            let mut summaries = vec![];
            for (win, src) in self.preview.media.iter().zip(&self.edit.sources) {
                checkpoint(&cancelled)?;
                let input = &self.inputs[win.source];
                summaries.push(win.wave.write(&media.join(&win.name), src, |file| {
                    win.blocks(input, &cancelled, |block| file.write_all(block))
                })?);
            }
            checkpoint(&cancelled)?;
            let bytes = write::encode(&self.edit, &summaries)?;
            checkpoint(&cancelled)?;
            let mut file = File::create_new(&aaf)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            drop(bytes);
            checkpoint(&cancelled)?;
            check(import(&aaf)? == self.edit)?;
        }
        for input in &self.inputs {
            checkpoint(&cancelled)?;
            input.open_unchanged().map_err(changed)?;
        }
        Ok(stage)
    }

    fn embed(&self, aaf: &Path, cancelled: &impl Fn() -> bool) -> Result<()> {
        let windows = &self.preview.media;
        let bits = windows.iter().map(|w| w.wave.bits).collect::<Vec<_>>();
        write::embedded(
            aaf,
            platform::available(&self.parent)?,
            &self.edit,
            &bits,
            |i, stream| {
                let win = &windows[i];
                win.blocks(&self.inputs[win.source], cancelled, |block| {
                    stream.write_all(block)
                })
            },
        )?;
        self.verify_embedded(aaf, cancelled)
    }

    // Verify against a fresh pass through the exact same approved windows.
    // Reopen the compound file and resolve streams by SourceMob, never by
    // the order of its directory entries or the paths used by the writer.
    fn verify_embedded(&self, aaf: &Path, cancelled: &impl Fn() -> bool) -> Result<()> {
        checkpoint(cancelled)?;
        let windows = &self.preview.media;
        let file = File::open(aaf)?;
        let mut db = storage::Storage::embedded(&file)?;
        let (edit, media) = read::embedded(&mut db)?;
        check(edit == self.edit && media.len() == windows.len())?;
        let mut scratch = vec![0; 65536 * 8];
        for (win, item) in windows.iter().zip(media) {
            check(item.bits == win.wave.bits && item.size == win.wave.payload())?;
            let mut stream = db.samples(&item)?;
            win.blocks(&self.inputs[win.source], cancelled, |block| {
                let actual = &mut scratch[..block.len()];
                stream.read_exact(actual)?;
                check(block == actual)
            })?;
        }
        Ok(())
    }

    fn publish(&self, stage: tempfile::TempDir) -> Result<()> {
        publish(stage, &self.output, &self.parent)
    }

    pub fn export(self) -> Result<()> {
        self.publish(self.stage(|| false)?)
    }
}

#[cfg(test)]
mod tests;
