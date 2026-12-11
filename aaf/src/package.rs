//! Consolidate approved PCM into one WAV per cut. Preview and export use
//! the same immutable plan. Staging is private until all readbacks succeed.
use super::*;
use std::{
    fs,
    io::{ErrorKind, Seek, SeekFrom},
    path::{Component, PathBuf},
};

mod platform;
mod queue;
pub use queue::{Queue, Review};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    output: PathBuf,
    handles: u32,
    copied_wav_bytes: u64,
    media: Vec<Window>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    name: String,
    sample_rate: u32,
    channels: u32,
    bits: u32,
    frames: u64,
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

impl Window {
    fn stride(&self) -> u32 {
        self.channels * (self.bits / 8)
    }
    fn payload(&self) -> u64 {
        self.frames * self.stride() as u64
    }
    fn bytes(&self) -> u64 {
        44 + self.payload() + self.payload() % 2
    }

    fn header(&self) -> Vec<u8> {
        let mut header = Vec::with_capacity(44);
        header.extend(b"RIFF");
        header.extend(((self.bytes() - 8) as u32).to_le_bytes());
        header.extend(b"WAVEfmt ");
        header.extend(16u32.to_le_bytes());
        header.extend(1u16.to_le_bytes());
        header.extend((self.channels as u16).to_le_bytes());
        header.extend(self.sample_rate.to_le_bytes());
        header.extend((self.sample_rate * self.stride()).to_le_bytes());
        header.extend((self.stride() as u16).to_le_bytes());
        header.extend((self.bits as u16).to_le_bytes());
        header.extend(b"data");
        header.extend((self.payload() as u32).to_le_bytes());
        header
    }

    fn copy(
        &self,
        pcm: &pcm::Pcm,
        path: &Path,
        src: &Source,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<u8>> {
        let mut input = pcm.open_unchanged().map_err(changed)?;
        input.seek(SeekFrom::Start(pcm.offset + self.first * pcm.stride as u64))?;
        let mut output = File::create_new(path)?;
        let header = self.header();
        output.write_all(&header)?;
        let mut buffer = vec![0u8; 65536 * pcm.stride as usize];
        let mut remaining = self.payload();
        while remaining > 0 {
            checkpoint(cancelled)?;
            let count = remaining.min(buffer.len() as u64) as usize;
            let samples = &mut buffer[..count];
            input.read_exact(samples).map_err(changed)?;
            if pcm.summary.starts_with(b"FORM") {
                // AIFF is big-endian. Reverse each integer, never a stereo frame.
                for sample in samples.chunks_exact_mut((self.bits / 8) as usize) {
                    sample.reverse();
                }
            }
            output.write_all(samples)?;
            remaining -= count as u64;
        }
        if !self.payload().is_multiple_of(2) {
            output.write_all(&[0])?;
        }
        pcm.verify(&input).map_err(changed)?;
        output.sync_all()?;
        check(output.metadata()?.len() == self.bytes())?;
        drop(output);
        let wav = pcm::inspect(path, src)?;
        check(wav.summary == header[..36] && wav.offset == 44)?;
        Ok(wav.summary)
    }
}

/// `output` is a new folder inside a user-chosen existing parent. Locators
/// always refer to the final position, never to the private staging folder.
pub fn preview(mut edit: Edit, selected: &[String], output: &Path, handles: u32) -> Result<Plan> {
    edit.validate()?;
    check(
        matches!(handles, 0 | 1 | 2 | 5 | 10)
            && edit.tracks.iter().map(|t| t.clips.len()).sum::<usize>() <= 512
            && output.is_absolute()
            && !output.components().any(|c| c == Component::ParentDir),
    )?;
    let parent = output.parent().ok_or_else(invalid)?;
    check(parent.is_dir())?;
    vacant(output)?;
    let inputs = pcm::approved(&edit, selected)?;
    for input in &inputs {
        input.open_unchanged().map_err(changed)?;
    }
    let mut preview = Preview {
        output: output.join("edit.aaf"),
        handles,
        copied_wav_bytes: 0,
        media: vec![],
    };
    let mut sources = vec![];
    for clip in edit.tracks.iter_mut().flat_map(|t| &mut t.clips) {
        let src = &edit.sources[clip.source];
        let pcm = &inputs[clip.source];
        let extension = handles as u64 * src.rate as u64;
        let first = clip.offset.saturating_sub(extension);
        let end = clip.offset + clip.length;
        let stop = (end + extension).min(src.frames);
        let name = format!("{:04}.wav", sources.len() + 1);
        let path = output.join("media").join(&name);
        let window = Window {
            name: name.clone(),
            sample_rate: src.rate,
            channels: src.channels,
            bits: pcm.stride as u32 * 8 / src.channels,
            frames: stop - first,
            head: clip.offset - first,
            tail: stop - end,
            duration: clip.length,
            source: clip.source,
            first,
        };
        check(window.bytes() - 8 <= u32::MAX as u64)?;
        preview.copied_wav_bytes += window.bytes();
        preview.media.push(window);
        clip.source = sources.len();
        clip.offset -= first;
        sources.push(Source {
            name,
            url: pcm::local_url(path.to_str().ok_or_else(invalid)?)?,
            reel: src.reel.clone(),
            rate: src.rate,
            channels: src.channels,
            frames: stop - first,
            clock: src
                .clock
                .as_ref()
                .map(|tc| tc.advance(first, src.rate))
                .transpose()?,
        });
    }
    edit.sources = sources;
    edit.validate()?;
    Ok(Plan {
        preview,
        output: output.to_owned(),
        parent: parent.canonicalize()?,
        inputs,
        edit,
    })
}

impl Plan {
    pub fn report(&self) -> &Preview {
        &self.preview
    }

    fn stage(&self, cancelled: impl Fn() -> bool) -> Result<tempfile::TempDir> {
        checkpoint(&cancelled)?;
        vacant(&self.output)?;
        if platform::available(&self.parent)? <= self.preview.copied_wav_bytes {
            return Err(ErrorKind::StorageFull.into());
        }
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let stage = builder.prefix(".aaf-").tempdir_in(&self.parent)?;
        let media = stage.path().join("media");
        fs::create_dir(&media)?;
        let mut summaries = vec![];
        for (win, src) in self.preview.media.iter().zip(&self.edit.sources) {
            checkpoint(&cancelled)?;
            summaries.push(win.copy(
                &self.inputs[win.source],
                &media.join(&win.name),
                src,
                &cancelled,
            )?);
        }
        checkpoint(&cancelled)?;
        let aaf = stage.path().join("edit.aaf");
        let bytes = write::encode(&self.edit, &summaries)?;
        checkpoint(&cancelled)?;
        let mut file = File::create_new(&aaf)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        check(import(&aaf)? == self.edit)?;
        for input in &self.inputs {
            checkpoint(&cancelled)?;
            input.open_unchanged().map_err(changed)?;
        }
        Ok(stage)
    }

    fn publish(&self, stage: tempfile::TempDir) -> Result<()> {
        check(self.output.parent().ok_or_else(invalid)?.canonicalize()? == self.parent)?;
        let destination = self
            .parent
            .join(self.output.file_name().ok_or_else(invalid)?);
        platform::publish(stage.path(), &destination)?;
        // After a successful rename the old temporary path is no longer ours.
        let _ = stage.keep();
        Ok(())
    }

    pub fn export(self) -> Result<()> {
        self.publish(self.stage(|| false)?)
    }
}

#[cfg(test)]
mod tests;
