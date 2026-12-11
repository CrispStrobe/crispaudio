use super::*;

// Resolve by the document's reference paths and definition IDs. The index
// assigned to each path (and the order of the definitions) is writer-specific.
fn reference_paths(bytes: &[u8]) -> Result<Vec<Vec<u16>>> {
    check(bytes.len() >= 7 && bytes[0] == b'L')?;
    let count = u16le(&bytes[1..3])? as usize;
    let (fields, rest) = bytes[7..].as_chunks::<2>();
    check(count <= 1024 && rest.is_empty() && fields.len() == u32le(&bytes[3..7])? as usize)?;
    let mut paths = vec![];
    let mut path = vec![];
    for field in fields {
        let pid = u16le(field)?;
        if pid != 0 {
            check(path.len() < 64)?;
            path.push(pid);
        } else {
            check(!path.is_empty() && paths.len() < count)?;
            paths.push(std::mem::take(&mut path));
        }
    }
    check(paths.len() == count && path.is_empty())?;
    Ok(paths)
}

// Dictionary entries and SDK Parameters are strong sets with 16-byte
// keys. Never resolve a different record through a colliding local index.
fn member(
    db: &mut Storage<impl Read + Seek>,
    parent: &Object,
    pid: u16,
    id: Auid,
) -> Result<Object> {
    let base = parent.reference(pid, 0x3a)?;
    let index = db.bytes(&format!("{base} index"))?;
    check(index.len() >= 15 && index[14] == 16)?;
    let count = u32le(&index[..4])? as usize;
    let field = u16le(&index[12..14])?;
    let param = pid == 0x0b03;
    check(if param {
        count == 1 && matches!(field, 0x1b01 | 0x4c01)
    } else {
        count <= 4096 && field == 0x1b01
    })?;
    check(index.len() == 15 + count * 24)?;
    let mut keys = HashSet::new();
    let mut found = None;
    for item in index[15..].as_chunks::<24>().0 {
        let key = u32le(&item[..4])?;
        check(keys.insert(key) && u32le(&item[4..8])? == 1)?;
        if item[8..] == id {
            check(found.replace(key).is_none())?;
        }
    }
    let key = found.ok_or_else(invalid)?;
    let obj = db.object(&format!("{base}{{{key:x}}}"))?;
    check(obj.data(if param { 0x4c01 } else { 0x1b01 })? == id)?;
    Ok(obj)
}

struct Definitions {
    paths: Vec<Vec<u16>>,
    dictionary: Object,
    seen: HashSet<Auid>,
}

impl Definitions {
    fn open(db: &mut Storage<impl Read + Seek>, header: &Object) -> Result<Self> {
        let dictionary = db.child(header, 0x3b04)?;
        dictionary.expect(0x22)?;
        let defs = Self {
            paths: reference_paths(&db.bytes("/referenced properties")?)?,
            dictionary,
            seen: HashSet::new(),
        };
        let amplitude = member(db, &defs.dictionary, 0x2604, AMPLITUDE)?;
        amplitude.expect(0x1d)?;
        let ty = amplitude.get(0x1f01, 2)?;
        check(
            ty.len() == 21
                && ty[2..5] == [5, 0, 16]
                && ty[5..] == RATIONAL
                && defs.path(ty)? == [1, 4],
        )?;
        Ok(defs)
    }

    fn path(&self, data: &[u8]) -> Result<&[u16]> {
        self.paths
            .get(u16le(&data[..2])? as usize)
            .map(Vec::as_slice)
            .ok_or_else(invalid)
    }

    fn weak(&self, data: &[u8], set: u16) -> Result<Auid> {
        check(
            data.len() == 21 && data[2..5] == [1, 27, 16] && self.path(data)? == [2, 0x3b04, set],
        )?;
        array(&data[5..])
    }

    fn sound(&self, item: &Object) -> Result<()> {
        check(self.weak(item.get(0x201, 2)?, 0x2605)? == SOUND)
    }

    fn channels(&mut self, db: &mut Storage<impl Read + Seek>, group: &Object) -> Result<u32> {
        let op = self.weak(group.get(0x0b01, 2)?, 0x2603)?;
        let channels = match op {
            MONO => 1,
            STEREO => 2,
            _ => return Err(invalid()),
        };
        if self.seen.insert(op) {
            let def = member(db, &self.dictionary, 0x2603, op)?;
            def.expect(0x1c)?;
            check(
                self.weak(def.get(0x1e01, 2)?, 0x2605)? == SOUND
                    && def.int(0x1e07)? == 1
                    && (!def.has(0x1e02) || def.data(0x1e02)? == [0])
                    && (!def.has(0x1e08) || def.int(0x1e08)? == 1),
            )?;
            if def.has(0x1e09) {
                let params = def.reference(0x1e09, 0x1a)?;
                let index = db.bytes(&format!("{params} index"))?;
                check(
                    index.len() == 25
                        && u32le(&index[..4])? == 1
                        && self.weak(&index[4..], 0x2604)? == AMPLITUDE,
                )?;
            }
        }
        Ok(channels)
    }

    fn linear(&mut self, db: &mut Storage<impl Read + Seek>, param: &Object) -> Result<()> {
        check(self.weak(param.get(0x4e01, 2)?, 0x2609)? == LINEAR)?;
        if self.seen.insert(LINEAR) {
            member(db, &self.dictionary, 0x2609, LINEAR)?.expect(0x21)?;
        }
        Ok(())
    }
}

fn rational(bytes: &[u8]) -> Result<(u32, u32)> {
    check(bytes.len() == 8)?;
    let (n, d) = (u32le(&bytes[..4])?, u32le(&bytes[4..])?);
    check(n <= i32::MAX as u32 && d > 0 && d <= i32::MAX as u32)?;
    Ok((n, d))
}
fn indirect(bytes: &[u8]) -> Result<f64> {
    check(bytes.len() == 25 && bytes[0] == b'L' && bytes[1..17] == RATIONAL)?;
    let (n, d) = rational(&bytes[17..])?;
    check(n as u64 <= 4 * d as u64)?;
    Ok(n as f64 / d as f64)
}

fn points(
    db: &mut Storage<impl Read + Seek>,
    param: &Object,
    length: u64,
    max: usize,
) -> Result<Vec<GainPoint>> {
    let paths = db.vector(param, 0x4e02, max)?;
    check(!paths.is_empty())?;
    let mut lane = Vec::with_capacity(paths.len());
    let mut previous = None;
    for path in paths {
        let cp = db.object(&path)?;
        cp.expect(0x19)?;
        let (n, d) = rational(cp.data(0x1a03)?)?;
        let scaled = n as u128 * length as u128;
        check(n <= d && scaled.is_multiple_of(d as u128))?;
        let sample = (scaled / d as u128) as u64;
        check(previous.replace(sample).is_none_or(|s| sample > s))?;
        lane.push(GainPoint {
            sample,
            value: indirect(cp.data(0x1a02)?)?,
        });
    }
    Ok(lane)
}

fn only(db: &mut Storage<impl Read + Seek>, group: &Object, field: u16) -> Result<Object> {
    let items = db.vector(group, field, 1)?;
    db.object(items.first().ok_or_else(invalid)?)
}

pub(crate) struct Processing {
    pub channels: Option<u32>,
    pub level: f64,
    pub points: Vec<GainPoint>,
}

impl Processing {
    pub fn check_channels(&self, actual: u32) -> Result<()> {
        check(self.channels.is_none_or(|expected| expected == actual))
    }

    // Arbitrary clip automation cannot be expressed as independent fades.
    // Recover knees only from a linear, flat-topped or triangular envelope.
    pub fn clip(&self, length: u64) -> Result<(f64, u64, u64)> {
        if self.points.is_empty() {
            return Ok((self.level, 0, 0));
        }
        let pts = &self.points;
        check(pts.len() >= 2 && pts[0].sample == 0 && pts[pts.len() - 1].sample == length)?;
        let start = usize::from(pts[0].value == 0.0);
        let end = pts.len() - 1 - usize::from(pts[pts.len() - 1].value == 0.0);
        if start > end {
            return Ok((0.0, 0, 0));
        }
        let peak = pts[start].value;
        check(
            peak > 0.0
                && end - start <= 1
                && pts[end].value == peak
                && (self.level == 1.0 || peak == 1.0),
        )?;
        Ok((
            self.level * peak,
            pts[start].sample,
            length - pts[end].sample,
        ))
    }
}

pub(crate) struct Reader<'a> {
    header: &'a Object,
    defs: Option<Definitions>,
    remaining: usize,
}

impl<'a> Reader<'a> {
    pub fn new(header: &'a Object) -> Self {
        Self {
            header,
            defs: None,
            remaining: MAX_POINTS,
        }
    }

    // Accept at most one static gain and one linear envelope. In particular,
    // never descend through an unfamiliar effect and return dry audio.
    pub fn peel(
        &mut self,
        db: &mut Storage<impl Read + Seek>,
        mut item: Object,
        track: bool,
    ) -> Result<(Object, Processing)> {
        let mut gain = Processing {
            channels: None,
            level: 1.0,
            points: vec![],
        };
        let mut constant = false;
        while item.kind == 0x0a {
            check(!item.has(0x0b04) && !item.has(0x0b05))?;
            if self.defs.is_none() {
                self.defs = Some(Definitions::open(db, self.header)?);
            }
            let defs = self.defs.as_mut().ok_or_else(invalid)?;
            defs.sound(&item)?;
            let length = item.long(0x202)?;
            let channels = defs.channels(db, &item)?;
            gain.check_channels(channels)?;
            gain.channels = Some(channels);
            // Both the SDK strong set and the specification's strong vector
            // must contain only the Amplitude parameter.
            let param = if item.get(0x0b03, 0x3a).is_ok() {
                member(db, &item, 0x0b03, AMPLITUDE)?
            } else {
                only(db, &item, 0x0b03)?
            };
            check(param.data(0x4c01)? == AMPLITUDE)?;
            match param.kind {
                0x3d if !constant => {
                    gain.level = indirect(param.data(0x4d01)?)?;
                    constant = true;
                }
                0x3e if gain.points.is_empty() => {
                    defs.linear(db, &param)?;
                    let max = if track {
                        MAX_LANE.min(self.remaining)
                    } else {
                        4
                    };
                    gain.points = points(db, &param, length, max)?;
                    if track {
                        self.remaining -= gain.points.len();
                    }
                }
                _ => return Err(invalid()),
            }
            item = only(db, &item, 0x0b02)?;
            defs.sound(&item)?;
            check(length > 0 && item.long(0x202)? == length)?;
        }
        Ok((item, gain))
    }
}
