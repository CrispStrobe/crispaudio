//! Build new mobs in a blank dictionary. The template has no edit or essence.
//! All IDs and timestamps belonging to this generation are assigned here.
use super::*;
use storage::*;
use uuid::Uuid;

fn stamp() -> [u8; 8] {
    let now = time::OffsetDateTime::now_utc();
    let [a, b] = (now.year() as u16).to_le_bytes();
    [
        a,
        b,
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
        0,
    ]
}
fn uid() -> Id {
    let mut id = [0; 32];
    id[..16].copy_from_slice(&[6, 10, 43, 52, 1, 1, 1, 5, 1, 1, 15, 32, 19, 0, 0, 0]);
    id[16..].copy_from_slice(&Uuid::new_v4().to_bytes_le());
    id
}
fn rate(n: u32, d: u32) -> Vec<u8> {
    [n.to_le_bytes(), d.to_le_bytes()].concat()
}
pub(super) fn weak(index: u8, id: [u8; 16]) -> Vec<u8> {
    let mut v = vec![index, 0, 1, 27, 16];
    v.extend(id);
    v
}
fn tags(db: &mut Storage, ob: &mut Object, id: u16, pairs: &[(&str, &str)]) -> Result<()> {
    if pairs.is_empty() {
        return Ok(());
    }
    let base = ob.link(id, 0x32, "UserComments");
    db.index(&base, pairs.len(), None)?;
    for (i, (key, value)) in pairs.iter().enumerate() {
        let mut tag = Object::new(&format!("{base}{{{i:x}}}"), 0x3f);
        tag.set(0x5001, utf16(key));
        let mut v = STRING.to_vec();
        v.extend(utf16(value));
        tag.set(0x5003, v);
        db.store(tag)?;
    }
    Ok(())
}
fn slot(
    db: &mut Storage,
    base: &str,
    index: usize,
    name: &str,
    r: Vec<u8>,
    number: u32,
) -> Result<String> {
    let mut s = db.create(&format!("{base}{{{index:x}}}"), 0x3b)?;
    s.set(0x4801, (index as u32 + 1).to_le_bytes());
    s.set(0x4802, utf16(name));
    s.set(0x4804, number.to_le_bytes());
    s.set(0x4b01, r);
    s.set(0x4b02, [0; 8]);
    let part = s.link(0x4803, 0x22, "Segment");
    db.store(s)?;
    Ok(part)
}
fn timecode(
    db: &mut Storage,
    base: &str,
    i: usize,
    tc: &Clock,
    frames: u64,
    hz: u32,
) -> Result<()> {
    let path = slot(db, base, i, "TC", rate(tc.num, tc.den), 1)?;
    let mut part = Object::new(&path, 0x14);
    part.put(0x201, 2, weak(2, TC));
    let len = (frames as u128 * tc.num as u128).div_ceil(hz as u128 * tc.den as u128) as u64;
    part.set(0x202, len.to_le_bytes());
    part.set(0x1501, tc.frame.to_le_bytes());
    part.set(
        0x1502,
        ((tc.num as f64 / tc.den as f64).round() as u16).to_le_bytes(),
    );
    part.set(0x1503, [tc.drop as u8]);
    db.store(part)
}
pub(super) fn sound(ob: &mut Object, len: u64) {
    ob.put(0x201, 2, weak(2, SOUND));
    ob.set(0x202, len.to_le_bytes());
}
fn clip(
    db: &mut Storage,
    path: &str,
    target: Id,
    offset: u64,
    len: u64,
    name: Option<&str>,
) -> Result<()> {
    let mut ob = db.create(path, 0x11)?;
    sound(&mut ob, len);
    ob.set(0x1101, target);
    ob.set(0x1102, u32::from(target != [0; 32]).to_le_bytes());
    ob.set(0x1201, offset.to_le_bytes());
    if let Some(label) = name {
        tags(db, &mut ob, 0x204, &[("Clip Name", label)])?;
    }
    db.store(ob)
}
fn descriptor(db: &mut Storage, ob: &mut Object, src: &Source, summary: &[u8]) -> Result<()> {
    let path = ob.link(0x4701, 0x22, "EssenceDescription");
    let wave = summary.starts_with(b"RIFF");
    let mut desc = db.create(&path, if wave { 0x2c } else { 0x26 })?;
    let cid = [
        1,
        19,
        1,
        13,
        if wave { 1 } else { 4 },
        1,
        0,
        1,
        6,
        14,
        43,
        52,
        4,
        1,
        1,
        6,
    ];
    desc.put(0x3004, 2, weak(3, cid));
    desc.set(0x3001, rate(src.rate, 1));
    desc.set(0x3002, src.frames.to_le_bytes());
    desc.set(if wave { 0x3801 } else { 0x3101 }, summary);
    let base = desc.link(0x2f01, 0x32, "Locator");
    db.index(&base, 1, None)?;
    let mut loc = Object::new(&format!("{base}{{0}}"), 0x32);
    loc.set(0x4001, utf16(&src.url));
    db.store(loc)?;
    db.store(desc)
}

fn embedded_descriptor(db: &mut Storage, ob: &mut Object, src: &Source, bits: u32) -> Result<()> {
    let path = ob.link(0x4701, 0x22, "EssenceDescription");
    let mut desc = db.create(&path, 0x48)?;
    let stride = src.channels * (bits / 8);
    pcm::valid(src.channels, bits, stride)?;
    desc.put(0x3004, 2, weak(3, AAF));
    desc.set(0x3001, rate(src.rate, 1));
    desc.set(0x3002, src.frames.to_le_bytes());
    desc.set(0x3d03, rate(src.rate, 1));
    desc.set(0x3d07, src.channels.to_le_bytes());
    desc.set(0x3d01, bits.to_le_bytes());
    desc.set(0x3d0a, (stride as u16).to_le_bytes());
    desc.set(0x3d09, (src.rate * stride).to_le_bytes());
    db.store(desc)
}

// EssenceData is a strong-reference set keyed by the file SourceMob ID.
// Its data stream contains packed little-endian integers without RIFF padding.
fn streams(db: &mut Storage, ids: &[Id]) -> Result<Vec<String>> {
    let mut paths = vec![];
    let mut content = db.object("/Header-2/Content-3b03")?;
    let base = content.link(0x1902, 0x3a, "EssenceData");
    db.index(&base, ids.len(), Some((0x2701, ids)))?;
    db.store(content)?;
    for (i, id) in ids.iter().enumerate() {
        let mut obj = db.create(&format!("{base}{{{i:x}}}"), 0x23)?;
        obj.set(0x2701, *id);
        let mut data = vec![0x55];
        data.extend(utf16("Data-2702"));
        obj.put(0x2702, 0x42, data);
        paths.push(format!("{}/Data-2702", obj.path));
        db.store(obj)?;
    }
    Ok(paths)
}

fn sequence(
    db: &mut Storage,
    path: String,
    t: &Track,
    masters: &[Id],
    sources: &[Source],
) -> Result<()> {
    let path = if let Some(first) = t.clips.first() {
        gain::wrap(
            db,
            path,
            t.length,
            sources[first.source].channels,
            t.volume,
            &t.gain_points,
        )?
    } else {
        path
    };
    let mut seq = db.create(&path, 0xf)?;
    sound(&mut seq, t.length);
    let base = seq.link(0x1001, 0x32, "Components");
    let mut count = 0;
    let mut at = 0;
    for next in t.clips.iter().map(Some).chain([None]) {
        let start = next.map_or(t.length, |c| c.start);
        if start > at {
            let mut gap = Object::new(&format!("{base}{{{count:x}}}"), 9);
            sound(&mut gap, start - at);
            db.store(gap)?;
            count += 1;
        }
        if let Some(c) = next {
            let (level, points) = c.envelope();
            let input = gain::wrap(
                db,
                format!("{base}{{{count:x}}}"),
                c.length,
                sources[c.source].channels,
                level,
                &points,
            )?;
            clip(
                db,
                &input,
                masters[c.source],
                c.offset,
                c.length,
                Some(&c.name),
            )?;
            count += 1;
            at = start + c.length;
        }
    }
    db.index(&base, count, None)?;
    db.store(seq)
}

pub fn encode(edit: &Edit, summaries: &[Vec<u8>]) -> Result<Vec<u8>> {
    check(summaries.len() == edit.sources.len())?;
    Ok(build(edit, summaries, None)?.0)
}

// Assemble only the bounded metadata in memory. Add each raw essence stream
// directly to the staged file, flushing explicitly so write failures propagate.
pub fn embedded(
    path: &Path,
    edit: &Edit,
    bits: &[u32],
    mut fill: impl FnMut(usize, &mut dyn Write) -> Result<()>,
) -> Result<()> {
    check(bits.len() == edit.sources.len())?;
    let (graph, paths) = build(edit, &[], Some(bits))?;
    let mut file = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(&graph)?;
    drop(graph);
    let mut db = cfb::OpenOptions::new()
        .max_buffer_size(4 << 20)
        .open_with(file)?;
    for (i, path) in paths.iter().enumerate() {
        let mut stream = db.create_new_stream(path)?;
        fill(i, &mut stream)?;
        stream.flush()?;
    }
    db.flush()?;
    let file = db.into_inner();
    check(file.metadata()?.len() <= MAX_EMBEDDED)?;
    file.sync_all()
}

fn build(
    edit: &Edit,
    summaries: &[Vec<u8>],
    bits: Option<&[u32]>,
) -> Result<(Vec<u8>, Vec<String>)> {
    let mut db = Storage::open(include_bytes!("../dictionary.aaf").to_vec())?;
    let date = stamp();
    let mut header = db.object("/Header-2")?;
    header.set(0x3b02, date);
    let ids = db.vector(&header, 0x3b06, 1)?;
    let mut ident = db.object(ids.first().ok_or_else(invalid)?)?;
    ident.set(0x3c06, date);
    ident.set(0x3c09, Uuid::new_v4().to_bytes_le());
    db.store(ident)?;
    db.store(header)?;
    let base = "/Header-2/Content-3b03/Mobs-1901";
    let mut ids = vec![];
    let mut masters = vec![];
    let mut new_mob =
        |db: &mut Storage, kind: u8, name: &str, n: usize| -> Result<(Object, String, Id)> {
            let mut obj = db.create(&format!("{base}{{{:x}}}", ids.len()), kind)?;
            let id = uid();
            ids.push(id);
            obj.set(0x4401, id);
            obj.set(0x4402, utf16(name));
            obj.set(0x4404, date);
            obj.set(0x4405, date);
            let slots = obj.link(0x4403, 0x32, "Slots");
            db.index(&slots, n, None)?;
            Ok((obj, slots, id))
        };
    let shift = usize::from(edit.clock.is_some());
    let (mut comp, tracks, _) = new_mob(&mut db, 0x35, &edit.name, edit.tracks.len() + shift)?;
    comp.set(0x4408, [2, 1, 1, 13, 1, 1, 0, 7, 6, 14, 43, 52, 4, 1, 1, 1]);
    db.store(comp)?;
    let mut files = vec![];
    for (i, src) in edit.sources.iter().enumerate() {
        let (mut source, slots, source_id) = new_mob(
            &mut db,
            0x37,
            &src.name,
            1 + usize::from(src.clock.is_some()),
        )?;
        if let Some(items) = bits {
            files.push(source_id);
            embedded_descriptor(&mut db, &mut source, src, items[i])?;
        } else {
            descriptor(&mut db, &mut source, src, &summaries[i])?;
        }
        let path = slot(&mut db, &slots, 0, "", rate(src.rate, 1), 1)?;
        clip(&mut db, &path, [0; 32], 0, src.frames, None)?;
        let mut comments = vec![];
        if !src.reel.is_empty() {
            comments.push(("Tape", src.reel.as_str()));
        }
        let residual;
        if let Some(tc) = &src.clock {
            timecode(&mut db, &slots, 1, tc, src.frames, src.rate)?;
            if let Some((n, d)) = tc.sub {
                residual = format!("{n}/{d}");
                comments.push(("CrispAudio.Subframe", &residual));
            }
        }
        tags(&mut db, &mut source, 0x4406, &comments)?;
        db.store(source)?;
        let (master, slots, id) = new_mob(&mut db, 0x36, &src.name, 1)?;
        masters.push(id);
        let path = slot(&mut db, &slots, 0, "", rate(src.rate, 1), 1)?;
        clip(&mut db, &path, source_id, 0, src.frames, None)?;
        db.store(master)?;
    }
    if let Some(tc) = &edit.clock {
        let t = edit
            .tracks
            .iter()
            .max_by(|a, b| {
                (a.length as u128 * b.rate as u128).cmp(&(b.length as u128 * a.rate as u128))
            })
            .ok_or_else(invalid)?;
        timecode(&mut db, &tracks, 0, tc, t.length, t.rate)?;
    }
    for (i, t) in edit.tracks.iter().enumerate() {
        let path = slot(
            &mut db,
            &tracks,
            i + shift,
            &t.name,
            rate(t.rate, 1),
            i as u32 + 1,
        )?;
        sequence(&mut db, path, t, &masters, &edit.sources)?;
    }
    db.index(base, ids.len(), Some((0x4401, &ids)))?;
    let paths = if bits.is_some() {
        streams(&mut db, &files)?
    } else {
        vec![]
    };
    Ok((db.finish()?, paths))
}
