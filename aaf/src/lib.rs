//! Bounded linked and embedded PCM profile. No media decoder, external process, or locator
//! dereferencing on read. Sound edit units are always interleaved sample frames.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{self, Read, Seek, Write},
    path::Path,
};

mod compound;
mod gain;
pub mod package;
mod pcm;
mod read;
mod storage;
mod write;

type Result<T> = io::Result<T>;
const MAX_BYTES: u64 = 64 << 20;
// Aggregate budget, then headroom for the 64 MiB graph, FAT, DIFAT,
// alignment of up to 512 streams and the reserved CFB lock sector.
const MAX_PCM: u64 = 8 << 30;
const MAX_EMBEDDED: u64 = MAX_PCM + (80 << 20);

// Linked delivery uses RIFF. Embedded PCM can be extracted as RF64.
// Its chunk size includes 36 bytes of metadata and possibly an odd pad.
fn riff_payload(size: u64) -> bool {
    (1..=u32::MAX as u64 - 37).contains(&size)
}

struct Essence {
    bits: u32,
    path: String,
    size: u64,
}

const MAX_SECONDS: u64 = 7 * 86400;

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Unsupported or inconsistent PCM AAF",
    )
}
fn check(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(invalid())
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Clone)]
pub struct Clock {
    num: u32,
    den: u32,
    drop: bool,
    frame: u64,
    // Residual frame fraction on trimmed file sources.
    sub: Option<(u64, u64)>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Source {
    name: String,
    url: String,
    reel: String,
    rate: u32,
    channels: u32,
    frames: u64,
    clock: Option<Clock>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Clip {
    source: usize,
    name: String,
    start: u64,
    offset: u64,
    length: u64,
    #[serde(default = "gain::unity", skip_serializing_if = "gain::is_unity")]
    gain: f64,
    #[serde(default, skip_serializing_if = "gain::zero")]
    fade_in: u64,
    #[serde(default, skip_serializing_if = "gain::zero")]
    fade_out: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct GainPoint {
    sample: u64,
    value: f64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Track {
    name: String,
    rate: u32,
    length: u64,
    clips: Vec<Clip>,
    #[serde(default = "gain::unity", skip_serializing_if = "gain::is_unity")]
    volume: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    gain_points: Vec<GainPoint>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Edit {
    name: String,
    clock: Option<Clock>,
    sources: Vec<Source>,
    tracks: Vec<Track>,
}

fn label(value: &str) -> bool {
    !value.contains('\0') && value.encode_utf16().count() <= 512
}

impl Clock {
    fn validate(&self) -> Result<()> {
        check(
            matches!(
                (self.num, self.den),
                (24 | 25 | 30 | 50 | 60, 1) | (24000 | 30000 | 60000, 1001)
            ) && (!self.drop || self.den == 1001 && self.num != 24000)
                && self.frame <= MAX_SECONDS * self.num as u64 / self.den as u64,
        )?;
        if let Some((n, d)) = self.sub {
            check(n < d && d < (1u64 << 53))?;
        }
        Ok(())
    }
}

impl Edit {
    fn validate(&self) -> Result<()> {
        self.validate_profile(false)
    }

    fn validate_profile(&self, embedded: bool) -> Result<()> {
        check(
            label(&self.name)
                && (1..=128).contains(&self.tracks.len())
                && (1..=512).contains(&self.sources.len()),
        )?;
        if let Some(tc) = &self.clock {
            tc.validate()?;
            check(tc.sub.is_none())?;
        }
        for src in &self.sources {
            check(
                label(&src.name)
                    && label(&src.reel)
                    && (if embedded {
                        src.url.is_empty()
                    } else {
                        src.url.starts_with("file:///")
                            && !src.url.starts_with("file:////")
                            && !src.url.contains(['\0', '\\', '?', '#'])
                            && src.url.encode_utf16().count() <= 8192
                            && src.url.len() > 8
                    })
                    && (8000..=384000).contains(&src.rate)
                    && (1..=2).contains(&src.channels)
                    && (1..=MAX_SECONDS * src.rate as u64).contains(&src.frames),
            )?;
            if let Some(tc) = &src.clock {
                tc.validate()?;
            }
        }
        let mut seen = HashSet::new();
        let mut count = 0;
        let mut points = 0;
        for track in &self.tracks {
            check(
                label(&track.name)
                    && (8000..=384000).contains(&track.rate)
                    && (1..=MAX_SECONDS * track.rate as u64).contains(&track.length),
            )?;
            points += track.gain_points.len();
            check(points <= gain::MAX_POINTS)?;
            track.validate_mix(&self.sources)?;
            let mut at = 0;
            for clip in &track.clips {
                let src = self.sources.get(clip.source).ok_or_else(invalid)?;
                // Canonical first-use order makes the readback comparison unambiguous.
                check(
                    clip.source <= seen.len()
                        && src.rate == track.rate
                        && label(&clip.name)
                        && clip.start >= at
                        && clip.length > 0
                        && clip.length <= src.frames
                        && clip.offset <= src.frames - clip.length
                        && clip.length <= track.length
                        && clip.start <= track.length - clip.length,
                )?;
                clip.validate_gain()?;
                seen.insert(clip.source);
                count += 1 + usize::from(clip.start > at);
                at = clip.start + clip.length;
            }
            count += usize::from(at < track.length);
        }
        check(count <= 10000 && seen.len() == self.sources.len())?;
        check(serde_json::to_vec(self)?.len() <= 8 << 20)
    }
}

pub fn import(path: &Path) -> Result<Edit> {
    read::decode(load(path)?)
}

fn load(path: &Path) -> Result<Vec<u8>> {
    let f = File::open(path)?;
    let meta = f.metadata()?;
    check(meta.is_file() && meta.len() <= MAX_BYTES)?;
    let mut bytes = Vec::new();
    f.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    check(bytes.len() as u64 == meta.len())?;
    Ok(bytes)
}

/// Read only the files from the explicit selection. Publish only a fully closed,
/// independently reopened composition, with no replacement of existing entries.
pub fn export(mut edit: Edit, selected: &[String], target: &Path) -> Result<()> {
    edit.prepare_export()?;
    check(
        target
            .extension()
            .and_then(|x| x.to_str())
            .is_some_and(|x| x.eq_ignore_ascii_case("aaf")),
    )?;
    let summaries: Vec<_> = pcm::approved(&edit, selected, false)?
        .into_iter()
        .map(|p| p.summary)
        .collect();
    let bytes = write::encode(&edit, &summaries)?;
    check(read::decode(bytes.clone())? == edit)?;
    let mut tmp = tempfile::NamedTempFile::new_in(target.parent().ok_or_else(invalid)?)?;
    tmp.write_all(&bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(target).map_err(|err| err.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dictionary_has_no_composition() {
        assert!(read::decode(include_bytes!("../dictionary.aaf").to_vec()).is_err());
    }

    #[test]
    fn clock_and_string_limits() {
        let mut tc = Clock {
            num: 30000,
            den: 1001,
            drop: true,
            frame: 107892,
            sub: Some((1, 480)),
        };
        tc.validate().unwrap();
        tc.num = 24000;
        assert!(tc.validate().is_err());
        tc.drop = false;
        tc.sub = Some((1, 1));
        assert!(tc.validate().is_err());
        tc.sub = Some((0, 0));
        assert!(tc.validate().is_err());
        assert!(label(&"😀".repeat(256)));
        assert!(!label(&"😀".repeat(257)));
        assert!(storage::string(&[0xff, 0xdb, 0, 0]).is_err());
        assert!(storage::string(&[0, 0, 0, 0]).is_err());
        assert_eq!(
            storage::string(&storage::utf16("März 音")).unwrap(),
            "März 音"
        );
    }

    #[test]
    fn rejects_oversize_before_reading_payload() {
        let temp = tempfile::NamedTempFile::new().unwrap();
        temp.as_file().set_len(MAX_BYTES + 1).unwrap();
        assert!(import(temp.path()).is_err());
    }
}
