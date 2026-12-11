use super::*;
use crate::write::{sound, weak};

// Indirect values carry byte order and a TypeID alongside the actual data.
fn indirect(value: f64) -> Result<Vec<u8>> {
    let mut value_bytes = vec![b'L'];
    value_bytes.extend(RATIONAL);
    value_bytes.extend(ratio(scaled(value)?, SCALE)?);
    Ok(value_bytes)
}

// Each operation owns exactly one parameter. The AAF SDK and pyaaf2
// encode OperationGroup.Parameters as a set keyed by DefinitionObject ID.
fn group(
    db: &mut Storage,
    path: &str,
    length: u64,
    op: Auid,
    kind: u8,
) -> Result<(String, Object)> {
    let mut group = db.create(path, 0x0a)?;
    sound(&mut group, length);
    group.put(0x0b01, 2, weak(4, op));
    let inputs = group.link(0x0b02, 0x32, "InputSegments");
    db.index(&inputs, 1, None)?;
    let params = group.link(0x0b03, 0x3a, "Parameters");
    db.strong_index(&params, 1, Some((0x1b01, &[AMPLITUDE])))?;
    db.store(group)?;
    let mut param = db.create(&format!("{params}{{0}}"), kind)?;
    param.set(0x4c01, AMPLITUDE);
    Ok((format!("{inputs}{{0}}"), param))
}

// A pre-fader envelope and a static fader are separately editable. Return
// the path where the caller must store the Sequence or SourceClip.
pub(crate) fn wrap(
    db: &mut Storage,
    mut path: String,
    length: u64,
    channels: u32,
    level: f64,
    points: &[GainPoint],
) -> Result<String> {
    let op = match channels {
        1 => MONO,
        2 => STEREO,
        _ => return Err(invalid()),
    };
    if level != 1.0 {
        let (input, mut constant) = group(db, &path, length, op, 0x3d)?;
        constant.set(0x4d01, indirect(level)?);
        db.store(constant)?;
        path = input;
    }
    if !points.is_empty() {
        let (input, mut varying) = group(db, &path, length, op, 0x3e)?;
        varying.put(0x4e01, 2, weak(5, LINEAR));
        let base = varying.link(0x4e02, 0x32, "PointList");
        db.index(&base, points.len(), None)?;
        db.store(varying)?;
        write_points(db, &base, length, points, 0)?;
        path = input;
    }
    Ok(path)
}

// The CFB directory is a binary search tree. Sequential insertion in
// cfb 0.14 builds a chain for these numbered siblings. Write the median
// first at each level so even a 10,000-point lane needs at most 14
// recursion levels. The AAF vector index and sample order stay unchanged.
fn write_points(
    db: &mut Storage,
    base: &str,
    length: u64,
    points: &[GainPoint],
    first: usize,
) -> Result<()> {
    if points.is_empty() {
        return Ok(());
    }
    let middle = points.len() / 2;
    let i = first + middle;
    let mut point = Object::new(&format!("{base}{{{i:x}}}"), 0x19);
    point.set(0x1a02, indirect(points[middle].value)?);
    point.set(0x1a03, ratio(points[middle].sample, length)?);
    db.store(point)?;
    write_points(db, base, length, &points[..middle], first)?;
    write_points(db, base, length, &points[middle + 1..], i + 1)
}
