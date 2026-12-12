//! Only rewrite the locator fields emitted by the flat interchange writers.
//! Labels, editorial metadata and clocks are never search-and-replace targets.
use super::*;
use quick_xml::{
    events::{BytesStart, Event},
    Reader, Writer,
};
use serde_json::Value;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Documents {
    pub(super) otio: Option<String>,
    pub(super) fcpxml: Option<String>,
    pub(super) aaf: Option<Edit>,
}

struct Links {
    table: HashMap<String, usize>,
    used: HashSet<String>,
    urls: Vec<String>,
    relink: bool,
    previous: Option<String>,
}

impl Links {
    fn bind(&mut self, url: &str) -> Result<String> {
        let i = self.resolve(url)?;
        Ok(self.urls[i].clone())
    }

    fn resolve(&mut self, url: &str) -> Result<usize> {
        check(
            url.starts_with("file:///")
                && !url.starts_with("file:////")
                && url.len() <= 8192
                && !url.contains(['\0', '?', '#', '\\']),
        )?;
        let key = if self.relink {
            // Mac and Windows can be on opposite ends of the transfer.
            // Treat the old prefix as opaque and require one root across all edits.
            let (root, name) = url.rsplit_once("/media/").ok_or_else(invalid)?;
            check(
                root.len() > "file://".len()
                    && self.previous.get_or_insert_with(|| root.to_owned()) == root,
            )?;
            format!("media/{name}")
        } else {
            // encodeURIComponent leaves these characters unescaped.
            let mut key = url.to_string();
            for ch in b"!*'()" {
                key = key.replace(*ch as char, &format!("%{ch:02X}"));
            }
            key
        };
        let i = *self.table.get(&key).ok_or_else(invalid)?;
        self.used.insert(key);
        Ok(i)
    }
}

impl Collection {
    fn add(&mut self, name: &str, data: Vec<u8>) -> Result<()> {
        check(
            !data.is_empty()
                && data.len() as u64
                    <= if name == "edit.aaf" {
                        64 << 20
                    } else {
                        TEXT_LIMIT
                    },
        )?;
        self.summary.documents.push(name.to_owned());
        self.files.push((member(name, &data), data));
        Ok(())
    }

    pub(super) fn render(
        &mut self,
        docs: Documents,
        table: HashMap<String, usize>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<()> {
        let dest = &self.summary.output;
        let base = if self.relink {
            dest.parent().ok_or_else(invalid)?
        } else {
            dest
        };
        let urls = self
            .summary
            .media
            .iter()
            .map(|m| local(&base.join(&m.path)))
            .collect::<Result<_>>()?;
        let mut links = Links {
            table,
            used: HashSet::new(),
            urls,
            relink: self.relink,
            previous: None,
        };
        checkpoint(&cancelled)?;
        if let Some(text) = docs.otio {
            self.add("edit.otio", otio(&text, |url| links.bind(url))?)?;
        }
        checkpoint(&cancelled)?;
        if let Some(text) = docs.fcpxml {
            self.add("edit.fcpxml", fcpxml(&text, |url| links.bind(url))?)?;
        }
        if let Some(mut edit) = docs.aaf {
            edit.prepare_export()?;
            let mut summaries = Vec::new();
            for source in &mut edit.sources {
                checkpoint(&cancelled)?;
                let i = links.resolve(&source.url)?;
                let input = self
                    .inputs
                    .iter()
                    .find(|x| x.media == Some(i))
                    .ok_or_else(invalid)?;
                summaries.push(pcm::inspect(&input.path, source)?.summary);
                source.url.clone_from(&links.urls[i]);
            }
            edit.validate()?;
            let bytes = write::encode(&edit, &summaries)?;
            check(read::decode(bytes.clone())? == edit)?;
            self.add("edit.aaf", bytes)?;
        }
        check(links.table.len() == links.used.len() && !self.files.is_empty())?;
        self.verify().map_err(changed)
    }
}

pub(in crate::package) fn otio(
    text: &str,
    mut bind: impl FnMut(&str) -> Result<String>,
) -> Result<Vec<u8>> {
    check(text.len() as u64 <= TEXT_LIMIT)?;
    let mut doc: Value = serde_json::from_str(text)?;
    check(doc["OTIO_SCHEMA"] == "Timeline.1" && doc["tracks"]["OTIO_SCHEMA"] == "Stack.1")?;
    let tracks = doc["tracks"]["children"]
        .as_array_mut()
        .ok_or_else(invalid)?;
    check(tracks.len() <= 128)?;
    let mut count = 0;
    for track in tracks {
        check(track["OTIO_SCHEMA"] == "Track.1")?;
        for item in track["children"].as_array_mut().ok_or_else(invalid)? {
            match item["OTIO_SCHEMA"].as_str() {
                Some("Gap.1") => continue,
                Some("Clip.1") => check(item.get("media_references").is_none())?,
                Some("Clip.2") => check(
                    item.get("media_reference").is_none()
                        && item["active_media_reference_key"] == "DEFAULT_MEDIA"
                        && item["media_references"]
                            .as_object()
                            .is_some_and(|m| m.len() == 1),
                )?,
                _ => return Err(invalid()),
            }
            let reference = if item["OTIO_SCHEMA"] == "Clip.1" {
                &mut item["media_reference"]
            } else {
                &mut item["media_references"]["DEFAULT_MEDIA"]
            };
            check(reference["OTIO_SCHEMA"] == "ExternalReference.1")?;
            let url = bind(reference["target_url"].as_str().ok_or_else(invalid)?)?;
            reference["target_url"] = Value::String(url);
            count += 1;
            check(count <= 10000)?;
        }
    }
    check(count > 0)?;
    Ok(serde_json::to_vec(&doc)?)
}

pub(in crate::package) fn fcpxml(
    text: &str,
    mut bind: impl FnMut(&str) -> Result<String>,
) -> Result<Vec<u8>> {
    check(text.len() as u64 <= TEXT_LIMIT)?;
    let mut reader = Reader::from_str(text);
    let mut out = Writer::new(Vec::new());
    let (mut depth, mut count, mut root) = (0usize, 0, false);
    loop {
        let event = reader.read_event().map_err(|_| invalid())?;
        match &event {
            Event::Start(tag) | Event::Empty(tag) => {
                let name = tag.name();
                let empty = matches!(event, Event::Empty(_));
                if depth == 0 {
                    check(!root && name.as_ref() == b"fcpxml" && !empty)?;
                    root = true;
                } else {
                    check(matches!(
                        name.as_ref(),
                        b"resources"
                            | b"format"
                            | b"asset"
                            | b"media-rep"
                            | b"metadata"
                            | b"md"
                            | b"project"
                            | b"sequence"
                            | b"spine"
                            | b"gap"
                            | b"asset-clip"
                            | b"marker"
                            | b"adjust-volume"
                            | b"param"
                            | b"keyframeAnimation"
                            | b"keyframe"
                            | b"fadeIn"
                            | b"fadeOut"
                            | b"audio-channel-source"
                            | b"mute"
                    ))?;
                }
                if !empty {
                    depth += 1;
                    check(depth <= 32)?;
                }
                let media = name.as_ref() == b"media-rep";
                let mut url = None;
                let mut original = false;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| invalid())?;
                    match attr.key.as_ref() {
                        b"src" => {
                            check(media)?;
                            let value = attr
                                .decode_and_unescape_value(reader.decoder())
                                .map_err(|_| invalid())?;
                            url = Some(bind(&value)?);
                        }
                        b"kind" if media => original = attr.value.as_ref() == b"original-media",
                        _ => check(!media)?,
                    }
                }
                if media {
                    check(original && empty && count < 512)?;
                    count += 1;
                    let mut rep = BytesStart::new("media-rep");
                    rep.push_attribute(("kind", "original-media"));
                    rep.push_attribute(("src", url.as_deref().ok_or_else(invalid)?));
                    out.write_event(Event::Empty(rep))?;
                    continue;
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or_else(invalid)?,
            Event::DocType(t) => check(!root && t.as_ref() == b"fcpxml")?,
            Event::Decl(_) => check(!root)?,
            Event::Text(t) => check(t.as_ref().iter().all(u8::is_ascii_whitespace))?,
            Event::Eof => break,
            _ => return Err(invalid()),
        }
        out.write_event(event)?;
    }
    check(count > 0 && depth == 0)?;
    Ok(out.into_inner())
}
