//! Bind only the locator fields emitted by the flat writers. Never interpret
//! paths in metadata, labels or render history as filesystem requests.
use super::*;
use quick_xml::{
    events::{BytesText, Event},
    Reader, Writer,
};

const LIMIT: usize = 8 << 20;
const PREFIX: &str = "file:///__CrispAudio_Package__/";

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Fcpxml,
    Xmeml,
    Otio,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WaveSpec {
    rate: u32,
    channels: u32,
    frames: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Portable {
    pub format: Format,
    pub timeline: String,
    pub originals: String,
    pub history: String,
    pub waves: Vec<WaveSpec>,
}

pub(super) struct Pair {
    extension: &'static str,
    timeline: Vec<u8>,
    originals: Vec<u8>,
    padding: HashMap<usize, u64>,
}

impl Portable {
    pub(super) fn stage(self, output: PathBuf) -> Result<Stage> {
        check(
            (1..=1024).contains(&self.waves.len())
                && self.timeline.len() <= LIMIT
                && self.originals.len() <= LIMIT
                && self.history.len() <= MAX_HISTORY,
        )?;
        let mut waves = Vec::with_capacity(self.waves.len());
        for spec in self.waves {
            check(
                spec.frames > 0
                    && (8000..=192000).contains(&spec.rate)
                    && matches!(spec.channels, 1 | 2),
            )?;
            // Bound before multiplying by the frame stride.
            if spec.frames > u32::MAX as u64 {
                return Err(ErrorKind::FileTooLarge.into());
            }
            waves.push(Wave {
                sample_rate: spec.rate,
                channels: spec.channels,
                frames: spec.frames,
                bits: 32,
            });
        }
        let bind = |doc: &str| {
            let mut used = HashSet::new();
            let mut resolve = |url: &str| {
                let relative = if self.format == Format::Otio {
                    url
                } else {
                    url.strip_prefix(PREFIX).ok_or_else(invalid)?
                };
                let n = number(relative)?;
                check(n <= waves.len())?;
                used.insert(n);
                if self.format == Format::Otio {
                    return Ok(relative.to_owned());
                }
                let url = pcm::local_url(path(&output, n).to_str().ok_or_else(invalid)?)?;
                check(url.len() <= 8192)?;
                Ok(url)
            };
            let data = match self.format {
                Format::Otio => {
                    // Validate both Clip schemas, retain the exact reviewed
                    // document and its relative media references.
                    portable::otio(doc, &mut resolve)?;
                    doc.as_bytes().to_vec()
                }
                Format::Fcpxml => portable::fcpxml(doc, &mut resolve)?,
                Format::Xmeml => xmeml(doc, &mut resolve)?,
            };
            check(data.len() <= LIMIT && !used.is_empty() && used.len() <= 512)?;
            Ok::<_, io::Error>((data, used))
        };
        let (timeline, wet) = bind(&self.timeline)?;
        let (originals, dry) = bind(&self.originals)?;
        check(wet.union(&dry).count() == waves.len())?;
        let history: History = serde_json::from_str(&self.history)?;
        // A keyed edit may need only one original WAV and no renders.
        // Keep the two locator sets identical in that case. Key counts in
        // the history are logical, before xmeml stereo duplication.
        if history.items.is_empty() {
            check(!history.gain_automation.is_empty() && wet == dry)?;
        }
        if self.format == Format::Otio {
            check(history.gain_automation.is_empty())?;
        } else {
            let mut tracks = HashSet::new();
            let mut total = 0;
            let mut physical = 0;
            let copies = if self.format == Format::Xmeml { 2 } else { 1 };
            for lane in &history.gain_automation {
                check(
                    lane.track > 0
                        && tracks.insert(lane.track)
                        && (2..=20000).contains(&lane.keyframes)
                        && (lane.keyframes..=copies * lane.keyframes).contains(&lane.physical_keys),
                )?;
                total += lane.keyframes;
                physical += lane.physical_keys;
                check(total <= 20000)?;
            }
            check(key_count(&timeline)? == physical && key_count(&originals)? == 0)?;
        }
        let padding = validate_renders(history, &waves, &wet, &dry, self.format)?;
        let extension = match self.format {
            Format::Fcpxml => "fcpxml",
            Format::Xmeml => "xml",
            Format::Otio => "otio",
        };
        let pair = Pair {
            extension,
            timeline,
            originals,
            padding,
        };
        Stage::create(output, Edits::Text(pair), self.history, waves)
    }
}

// Count real elements, never occurrences in labels. The frontend reopens
// the reviewed XML and checks each clock and gain before starting a transfer.
fn key_count(xml: &[u8]) -> Result<usize> {
    let mut reader = Reader::from_reader(xml);
    let mut count = 0;
    loop {
        match reader.read_event().map_err(|_| invalid())? {
            Event::Start(tag) | Event::Empty(tag) if tag.name().as_ref() == b"keyframe" => {
                count += 1
            }
            Event::Eof => return Ok(count),
            _ => (),
        }
    }
}

fn validate_renders(
    history: History,
    waves: &[Wave],
    wet: &HashSet<usize>,
    dry: &HashSet<usize>,
    format: Format,
) -> Result<HashMap<usize, u64>> {
    let mut prints: HashSet<_> = wet.difference(dry).copied().collect();
    let mut inputs: HashSet<_> = dry.difference(wet).copied().collect();
    let mut padding = HashMap::new();
    check(
        history.version == 1
            && (8000..=192000).contains(&history.sample_rate)
            && history.items.len() == prints.len(),
    )?;
    let hz = f64::from(history.sample_rate);
    for item in history.items {
        let n = number(&item.file)?;
        check(prints.remove(&n))?;
        let wave = &waves[n - 1];
        let extra = item.padding_frames.unwrap_or(0);
        if item.padding_frames.is_some() {
            check(
                format == Format::Xmeml
                    && item.tail_frames > 0
                    && (1..=u64::from(history.sample_rate)).contains(&extra),
            )?;
            padding.insert(n, extra);
        }
        check(
            wave.sample_rate == history.sample_rate
                && item.tail_frames < item.length
                && item.length.checked_add(extra) == Some(wave.frames)
                && item.start <= MAX_SECONDS * u64::from(history.sample_rate),
        )?;
        check(match item.mode.as_str() {
            "clip" => item.inputs.len() == 1 && item.inputs[0].clips.len() == 1,
            "track" => item.start == 0 && wave.channels == 2 && item.inputs.len() == 1,
            "group" => item.start == 0 && wave.channels == 2 && item.inputs.len() > 1,
            _ => false,
        })?;
        // Original trims can be fractional on a different clock. Reproduce
        // the mixer's absolute project-sample bounds, including strip preroll.
        let mut last = 0.0_f64;
        for rec in item.inputs.into_iter().flat_map(|i| i.clips) {
            let source = number(&rec.file)?;
            check(dry.contains(&source))?;
            inputs.remove(&source);
            let input = &waves[source - 1];
            let first = (rec.start_time * hz).round();
            let end = ((rec.start_time + rec.duration) * hz).round();
            check(
                rec.start_time >= 0.0
                    && rec.source_offset >= 0.0
                    && rec.duration > 0.0
                    && rec.source_offset + rec.duration
                        <= input.frames as f64 / f64::from(input.sample_rate) + 1e-9
                    && end > first
                    && (item.mode != "clip" || first == item.start as f64),
            )?;
            last = last.max(end);
        }
        check(last == (item.start + item.length - item.tail_frames) as f64)?;
    }
    check(inputs.is_empty())?;
    Ok(padding)
}

impl Pair {
    pub(super) fn bytes(&self) -> u64 {
        (self.timeline.len() + self.originals.len()) as u64
    }

    pub(super) fn check_padding(
        &self,
        n: usize,
        wave: &Wave,
        end: u64,
        bytes: &[u8],
    ) -> Result<()> {
        if let Some(frames) = self.padding.get(&n) {
            let first = wave.bytes() - frames * u64::from(wave.stride());
            let size = end.saturating_sub(first).min(bytes.len() as u64) as usize;
            check(bytes[bytes.len() - size..].iter().all(|b| *b == 0))?;
        }
        Ok(())
    }

    pub(super) fn write(&self, stage: &Path, cancelled: &dyn Fn() -> bool) -> Result<()> {
        for (name, bytes) in [("Timeline", &self.timeline), ("Originals", &self.originals)] {
            checkpoint(&cancelled)?;
            let target = stage.join(format!("{name}.{}", self.extension));
            save(&target, bytes)?;
            check(load(&target)? == *bytes)?;
        }
        Ok(())
    }
}

// The xmeml writer defines each file once and emits later references as
// empty elements. A path must be exactly one plain text node in a definition.
fn xmeml(text: &str, mut bind: impl FnMut(&str) -> Result<String>) -> Result<Vec<u8>> {
    let mut reader = Reader::from_str(text);
    let mut out = Writer::new(Vec::new());
    let mut ids = HashSet::new();
    let mut depth = 0usize;
    let mut root = false;
    let mut file = None;
    loop {
        let event = reader.read_event().map_err(|_| invalid())?;
        match &event {
            Event::Start(tag) | Event::Empty(tag) => {
                let empty = matches!(event, Event::Empty(_));
                let name = tag.name();
                if depth == 0 {
                    check(!root && name.as_ref() == b"xmeml" && !empty)?;
                    root = true;
                }
                let mut id = None;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| invalid())?;
                    match attr.key.as_ref() {
                        b"id" => id = Some(attr.value.into_owned()),
                        b"version"
                        | b"MZ.TrackName"
                        | b"totalExplodedTrackCount"
                        | b"currentExplodedTrackIndex" => (),
                        _ => return Err(invalid()),
                    }
                }
                match name.as_ref() {
                    b"file" => {
                        let id = id.ok_or_else(invalid)?;
                        check(file.is_none() && !id.is_empty())?;
                        if empty {
                            check(ids.contains(&id))?;
                        } else {
                            check(ids.len() < 512 && ids.insert(id))?;
                            file = Some((depth + 1, false));
                        }
                    }
                    b"pathurl" => {
                        check(
                            !empty
                                && file == Some((depth, false))
                                && tag.attributes().next().is_none(),
                        )?;
                        let Event::Text(url) = reader.read_event().map_err(|_| invalid())? else {
                            return Err(invalid());
                        };
                        let url = bind(std::str::from_utf8(url.as_ref()).map_err(|_| invalid())?)?;
                        let Event::End(close) = reader.read_event().map_err(|_| invalid())? else {
                            return Err(invalid());
                        };
                        check(close.name().as_ref() == b"pathurl")?;
                        out.write_event(event)?;
                        out.write_event(Event::Text(BytesText::new(&url)))?;
                        out.write_event(Event::End(close))?;
                        file = Some((depth, true));
                        continue;
                    }
                    _ => (),
                }
                if !empty {
                    depth += 1;
                    check(depth <= 32)?;
                }
            }
            Event::End(tag) => {
                if tag.name().as_ref() == b"file" {
                    check(file.take() == Some((depth, true)))?;
                }
                depth = depth.checked_sub(1).ok_or_else(invalid)?;
            }
            Event::DocType(t) => check(!root && t.as_ref() == b"xmeml")?,
            Event::Decl(_) => check(!root)?,
            Event::Text(t) => check(depth > 0 || t.as_ref().iter().all(u8::is_ascii_whitespace))?,
            Event::GeneralRef(t) => {
                check(depth > 0 && matches!(t.as_ref(), b"amp" | b"lt" | b"gt" | b"#13"))?
            }
            Event::Eof => break,
            _ => return Err(invalid()),
        }
        out.write_event(event)?;
    }
    check(depth == 0 && !ids.is_empty())?;
    Ok(out.into_inner())
}
