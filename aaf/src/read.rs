use super::*;
use std::collections::HashMap;
use storage::*;

struct Slot {
    id: u32,
    name: String,
    rate: u32,
    part: Object,
}
struct Mob {
    obj: Object,
    clock: Option<Clock>,
    audio: Vec<Slot>,
    tags: HashMap<String, String>,
}

fn comments(
    db: &mut Storage<impl Read + Seek>,
    ob: &Object,
    id: u16,
) -> Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    if ob.has(id) {
        for path in db.vector(ob, id, 64)? {
            let tag = db.object(&path)?;
            tag.expect(0x3f)?;
            let name = tag.name(0x5001)?;
            if matches!(name.as_str(), "Tape" | "Clip Name" | "CrispAudio.Subframe") {
                let data = tag.data(0x5003)?;
                let value = string(data.strip_prefix(STRING.as_slice()).ok_or_else(invalid)?)?;
                check(label(&value) && out.insert(name, value).is_none())?;
            }
        }
    }
    Ok(out)
}

fn definition(ob: &Object, id: [u8; 16]) -> Result<()> {
    let key = ob.get(0x201, 2)?;
    check(key.len() == 21 && key[2..5] == [1, 27, 16] && key[5..] == id)
}
fn mob(db: &mut Storage<impl Read + Seek>, obj: Object) -> Result<Mob> {
    let mut audio = vec![];
    let mut clock = None;
    let tags = comments(db, &obj, 0x4406)?;
    let mut ids = HashSet::new();
    for p in db.vector(&obj, 0x4403, if obj.kind == 0x35 { 129 } else { 2 })? {
        let slot = db.object(&p)?;
        slot.expect(0x3b)?;
        let id = slot.int(0x4801)?;
        check(id > 0 && ids.insert(id) && slot.long(0x4b02)? == 0)?;
        let (num, den) = slot.rate(0x4b01)?;
        let part = db.child(&slot, 0x4803)?;
        if part.kind == 0x14 {
            definition(&part, TC)?;
            let drop = part.data(0x1503)?;
            check(
                clock.is_none()
                    && matches!(drop, [0] | [1])
                    && u16le(part.data(0x1502)?)? as f64 == (num as f64 / den as f64).round(),
            )?;
            let sub = tags
                .get("CrispAudio.Subframe")
                .map(|v| {
                    let (n, d) = v.split_once('/').ok_or_else(invalid)?;
                    Ok::<_, io::Error>((
                        n.parse().map_err(|_| invalid())?,
                        d.parse().map_err(|_| invalid())?,
                    ))
                })
                .transpose()?;
            let tc = Clock {
                num,
                den,
                drop: drop[0] != 0,
                frame: part.long(0x1501)?,
                sub,
            };
            tc.validate()?;
            clock = Some(tc);
        } else {
            definition(&part, SOUND)?;
            check(num % den == 0 && (8000..=384000).contains(&(num / den)))?;
            audio.push(Slot {
                id,
                name: slot.name(0x4802)?,
                rate: num / den,
                part,
            });
        }
    }
    check(clock.is_some() || !tags.contains_key("CrispAudio.Subframe"))?;
    Ok(Mob {
        obj,
        clock,
        audio,
        tags,
    })
}

fn plain(ob: &Object) -> Result<(Id, u32, u64)> {
    ob.expect(0x11)?;
    definition(ob, SOUND)?;
    check(
        ![0x1103, 0x1104, 0x1202, 0x1203, 0x1204, 0x1205]
            .iter()
            .any(|&p| ob.has(p)),
    )?;
    Ok((array(ob.data(0x1101)?)?, ob.int(0x1102)?, ob.long(0x1201)?))
}

fn link(db: &mut Storage<impl Read + Seek>, m: &Mob, id: u32, hz: u32) -> Result<(Id, u32, u64)> {
    check(m.audio.len() == 1 && m.audio[0].id == id && m.audio[0].rate == hz)?;
    let ob = &m.audio[0].part;
    let len = ob.long(0x202)?;
    let part;
    let target = if ob.kind == 0xf {
        let paths = db.vector(ob, 0x1001, 1)?;
        part = db.object(paths.first().ok_or_else(invalid)?)?;
        check(part.long(0x202)? == len)?;
        &part
    } else {
        ob
    };
    let (uid, slot, start) = plain(target)?;
    check(start == 0)?;
    Ok((uid, slot, len))
}

// Resolve by SourceMob ID, independent of set order. Consume each stream
// once and reject orphaned essence, ambiguous links and alternate encodings.
struct Embedded {
    streams: HashMap<Id, String>,
    remaining: u64,
    media: Vec<Essence>,
}

impl Embedded {
    fn open(db: &mut Storage<impl Read + Seek>, content: &Object) -> Result<Self> {
        let mut streams = HashMap::new();
        for (id, item) in db.members(content, 0x1902, 512)? {
            item.expect(0x23)?;
            check(!item.has(0x2b01))?;
            // pyaaf2 marks raw streams unspecified (U), Craft uses
            // explicit little endian (L). Never reinterpret big endian.
            let (order, field) = item.get(0x2702, 0x42)?.split_first().ok_or_else(invalid)?;
            check(matches!(order, b'U' | b'L'))?;
            let path = item.child_path(field)?;
            check(!path.to_ascii_lowercase().ends_with("/properties"))?;
            streams.insert(id, path);
        }
        Ok(Self {
            streams,
            remaining: MAX_PCM,
            media: vec![],
        })
    }

    fn consume(
        &mut self,
        db: &mut Storage<impl Read + Seek>,
        desc: &Object,
        file: Id,
        slot: u32,
    ) -> Result<()> {
        desc.expect(0x48)?;
        check(
            ![0x2f01, 0x3005, 0x3d06, 0x3d0b, 0x3d32]
                .iter()
                .any(|&id| desc.has(id)),
        )?;
        if desc.has(0x3006) {
            check(desc.int(0x3006)? == slot)?;
        }
        if desc.has(0x3004) {
            let key = desc.get(0x3004, 2)?;
            check(key.len() == 21 && key[2..5] == [1, 27, 16] && key[5..] == AAF)?;
        }
        let bits = desc.int(0x3d01)?;
        let stride = u16le(desc.data(0x3d0a)?)? as u32;
        check(desc.int(0x3d09)? == desc.rate(0x3001)?.0 * stride)?;
        let n = desc
            .long(0x3002)?
            .checked_mul(stride as u64)
            .ok_or_else(invalid)?;
        self.remaining = self.remaining.checked_sub(n).ok_or_else(invalid)?;
        let path = self.streams.remove(&file).ok_or_else(invalid)?;
        db.check_size(&path, n)?;
        self.media.push(Essence {
            bits,
            path,
            size: n,
        });
        Ok(())
    }
}

fn source(
    embedded: Option<&mut Embedded>,
    db: &mut Storage<impl Read + Seek>,
    mobs: &HashMap<Id, Mob>,
    id: Id,
    slot: u32,
    rate: u32,
) -> Result<Source> {
    let master = mobs.get(&id).ok_or_else(invalid)?;
    master.obj.expect(0x36)?;
    check(master.clock.is_none())?;
    let (file, sid, frames) = link(db, master, slot, rate)?;
    let src = mobs.get(&file).ok_or_else(invalid)?;
    src.obj.expect(0x37)?;
    check(link(db, src, sid, rate)? == ([0; 32], 0, frames))?;
    let desc = db.child(&src.obj, 0x4701)?;
    check(desc.rate(0x3001)? == (rate, 1) && desc.long(0x3002)? == frames)?;
    let channels = match desc.kind {
        0x2c => pcm::channels(desc.data(0x3801)?, true, rate, frames)?,
        0x26 => pcm::channels(desc.data(0x3101)?, false, rate, frames)?,
        0x48 => {
            check(desc.rate(0x3d03)? == (rate, 1))?;
            pcm::valid(
                desc.int(0x3d07)?,
                desc.int(0x3d01)?,
                u16le(desc.data(0x3d0a)?)? as u32,
            )?
        }
        _ => return Err(invalid()),
    };
    let url = if let Some(items) = embedded {
        items.consume(db, &desc, file, sid)?;
        String::new()
    } else {
        let paths = db.vector(&desc, 0x2f01, 1)?;
        let loc = db.object(paths.first().ok_or_else(invalid)?)?;
        loc.expect(0x32)?;
        string(loc.data(0x4001)?)?
    };
    let mut name = src.obj.name(0x4402)?;
    if name.is_empty() {
        name = master.obj.name(0x4402)?;
    }
    Ok(Source {
        name,
        url,
        rate,
        channels,
        frames,
        clock: src.clock.clone(),
        reel: src.tags.get("Tape").cloned().unwrap_or_default(),
    })
}

pub fn decode(bytes: Vec<u8>) -> Result<Edit> {
    Ok(graph(&mut Storage::open(bytes)?, false)?.0)
}

pub fn embedded(db: &mut Storage<impl Read + Seek>) -> Result<(Edit, Vec<Essence>)> {
    graph(db, true)
}

fn graph(db: &mut Storage<impl Read + Seek>, embedded: bool) -> Result<(Edit, Vec<Essence>)> {
    let root = db.object("")?;
    let header = db.child(&root, 2)?;
    header.expect(0x2f)?;
    check(header.data(0x3b01)? == b"II")?;
    let content = db.child(&header, 0x3b03)?;
    content.expect(0x18)?;
    check(content.has(0x1902) == embedded)?;
    let mut essence = embedded.then(|| Embedded::open(db, &content)).transpose()?;
    let mut mobs = HashMap::new();
    let mut comp = None;
    for (uid, obj) in db.members(&content, 0x1901, 1025)? {
        check(matches!(obj.kind, 0x35..=0x37))?;
        if obj.kind == 0x35 {
            check(comp.replace(uid).is_none())?;
        }
        check(mobs.insert(uid, mob(db, obj)?).is_none())?;
    }
    let composition = mobs
        .remove(&comp.ok_or_else(invalid)?)
        .ok_or_else(invalid)?;
    let mut edit = Edit {
        name: composition.obj.name(0x4402)?,
        clock: composition.clock,
        sources: vec![],
        tracks: vec![],
    };
    let mut cache = HashMap::new();
    let mut budget = 10000;
    let mut levels = gain::Reader::new(&header);
    for slot in composition.audio {
        let (seq, mix) = levels.peel(db, slot.part, true)?;
        seq.expect(0xf)?;
        let mut start = 0u64;
        let mut clips = vec![];
        let rate = slot.rate;
        for path in db.vector(&seq, 0x1001, budget)? {
            budget -= 1;
            let part = db.object(&path)?;
            definition(&part, SOUND)?;
            let length = part.long(0x202)?;
            check(length > 0 && length <= MAX_SECONDS * rate as u64)?;
            if part.kind != 9 {
                let (part, envelope) = levels.peel(db, part, false)?;
                let (id, sid, offset) = plain(&part)?;
                let index = match cache.get(&(id, sid, rate)) {
                    Some(i) => *i,
                    None => {
                        let i = edit.sources.len();
                        check(i < 512)?;
                        edit.sources
                            .push(source(essence.as_mut(), db, &mobs, id, sid, rate)?);
                        cache.insert((id, sid, rate), i);
                        i
                    }
                };
                let channels = edit.sources[index].channels;
                mix.check_channels(channels)?;
                envelope.check_channels(channels)?;
                let (gain, fade_in, fade_out) = envelope.clip(length)?;
                let name = comments(db, &part, 0x204)?
                    .remove("Clip Name")
                    .unwrap_or_else(|| edit.sources[index].name.clone());
                clips.push(Clip {
                    source: index,
                    name,
                    start,
                    offset,
                    length,
                    gain,
                    fade_in,
                    fade_out,
                });
            }
            start += length;
        }
        // A gain on a filler-only lane has no source channel layout to verify.
        check(start == seq.long(0x202)? && (mix.channels.is_none() || !clips.is_empty()))?;
        edit.tracks.push(Track {
            name: slot.name,
            rate,
            length: start,
            clips,
            volume: mix.level,
            gain_points: mix.points,
        });
    }
    edit.validate_profile(embedded)?;
    let media = if let Some(items) = essence {
        check(
            items.streams.is_empty()
                && items.media.len() == edit.sources.len()
                && mobs.len() == 2 * edit.sources.len(),
        )?;
        items.media
    } else {
        vec![]
    };
    Ok((edit, media))
}
