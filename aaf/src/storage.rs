//! AAF little-endian properties, strong references and ordered vector indexes.
//! Stored object names come from the parent property, never from a directory scan.
use super::*;
use cfb::CompoundFile;
use std::{collections::BTreeMap, io::Cursor};
use uuid::Uuid;

pub type Id = [u8; 32];
type Compound = CompoundFile<Cursor<Vec<u8>>>;
pub const SOUND: [u8; 16] = [2, 2, 3, 1, 0, 2, 0, 0, 6, 14, 43, 52, 4, 1, 1, 1];
pub const AAF: [u8; 16] = [
    0x71, 0xb5, 0x13, 0x43, 0xba, 0xd8, 0xd2, 0x11, 0x80, 0x9b, 0, 0x60, 8, 0x14, 0x3e, 0x6f,
];
pub const TC: [u8; 16] = [1, 2, 3, 1, 0, 1, 0, 0, 6, 14, 43, 52, 4, 1, 1, 1];
pub const STRING: [u8; 17] = [0x4c, 0, 2, 16, 1, 0, 0, 0, 0, 6, 14, 43, 52, 1, 4, 1, 1];

fn class(kind: u8) -> Uuid {
    Uuid::from_fields(
        0x0d010101,
        0x0101,
        (kind as u16) << 8,
        &[6, 14, 43, 52, 2, 6, 1, 1],
    )
}
pub fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect()
}
pub fn string(data: &[u8]) -> Result<String> {
    check(data.ends_with(&[0, 0]) && data.len().is_multiple_of(2))?;
    let raw = data[..data.len() - 2]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect::<Vec<_>>();
    check(!raw.contains(&0))?;
    String::from_utf16(&raw).map_err(|_| invalid())
}
pub fn array<const N: usize>(v: &[u8]) -> Result<[u8; N]> {
    v.try_into().map_err(|_| invalid())
}
pub fn u16le(v: &[u8]) -> Result<u16> {
    Ok(u16::from_le_bytes(array(v)?))
}
pub fn u32le(v: &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(array(v)?))
}

pub struct Object {
    pub path: String,
    pub kind: u8,
    fields: BTreeMap<u16, (u16, Vec<u8>)>,
}
impl Object {
    pub fn new(path: &str, kind: u8) -> Self {
        Self {
            path: path.into(),
            kind,
            fields: BTreeMap::new(),
        }
    }
    pub fn expect(&self, kind: u8) -> Result<()> {
        check(self.kind == kind)
    }
    pub fn has(&self, id: u16) -> bool {
        self.fields.contains_key(&id)
    }
    pub fn get(&self, id: u16, format: u16) -> Result<&[u8]> {
        let (code, data) = self.fields.get(&id).ok_or_else(invalid)?;
        check(*code == format)?;
        Ok(data)
    }
    pub fn data(&self, id: u16) -> Result<&[u8]> {
        self.get(id, 0x82)
    }
    pub fn name(&self, id: u16) -> Result<String> {
        let name = if self.has(id) {
            string(self.data(id)?)?
        } else {
            String::new()
        };
        check(label(&name))?;
        Ok(name)
    }
    pub fn int(&self, id: u16) -> Result<u32> {
        u32le(self.data(id)?)
    }
    pub fn long(&self, id: u16) -> Result<u64> {
        u64::try_from(i64::from_le_bytes(array(self.data(id)?)?)).map_err(|_| invalid())
    }
    pub fn rate(&self, id: u16) -> Result<(u32, u32)> {
        let buf = self.data(id)?;
        check(buf.len() == 8)?;
        let (n, d) = (u32le(&buf[..4])?, u32le(&buf[4..])?);
        check(n > 0 && d > 0 && n <= i32::MAX as u32 && d <= i32::MAX as u32)?;
        Ok((n, d))
    }
    pub fn reference(&self, id: u16, format: u16) -> Result<String> {
        self.child_path(self.get(id, format)?)
    }
    pub fn child_path(&self, bytes: &[u8]) -> Result<String> {
        let key = string(bytes)?;
        check(
            !key.is_empty()
                && key.len() <= 31
                && key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b" -_".contains(&c)),
        )?;
        Ok(format!("{}/{}", self.path, key))
    }
    pub fn put(&mut self, id: u16, fmt: u16, bytes: impl Into<Vec<u8>>) {
        self.fields.insert(id, (fmt, bytes.into()));
    }
    pub fn set(&mut self, id: u16, bytes: impl Into<Vec<u8>>) {
        self.put(id, 0x82, bytes);
    }
    pub fn link(&mut self, id: u16, fmt: u16, key: &str) -> String {
        let field = format!("{key}-{id:x}");
        self.put(id, fmt, utf16(&field));
        format!("{}/{}", self.path, field)
    }
}

pub struct Storage {
    cfb: Compound,
    budget: usize,
}
impl Storage {
    pub fn open(bytes: Vec<u8>) -> Result<Self> {
        check(bytes.len() as u64 <= MAX_BYTES)?;
        // pyaaf2 leaves unused storage start sectors as FREESECT. The cfb
        // compatibility reader accepts this and still validates the FAT.
        let cfb = Compound::open(Cursor::new(bytes))?;
        check(cfb.root_entry().clsid().as_u128() == 0xb3b398a51c9011d48053080036210804)?;
        Ok(Self {
            cfb,
            budget: 32 << 20,
        })
    }
    pub fn bytes(&mut self, path: &str) -> Result<Vec<u8>> {
        let s = self.cfb.open_stream(path)?;
        let n = usize::try_from(s.len()).map_err(|_| invalid())?;
        check(n <= 128 * 1024 && n <= self.budget)?;
        self.budget -= n;
        let mut buf = vec![0; n];
        s.take(n as u64).read_exact(&mut buf)?;
        Ok(buf)
    }
    // Read a raw audio stream only after the descriptor and aggregate byte
    // limit have been checked. Media is separate from the metadata budget.
    pub fn samples(&mut self, path: &str, size: u64) -> Result<Vec<u8>> {
        let mut s = self.cfb.open_stream(path)?;
        check(size <= MAX_PCM && s.len() == size)?;
        let mut buf = vec![0; size as usize];
        s.read_exact(&mut buf)?;
        Ok(buf)
    }

    pub fn members(&mut self, content: &Object, set: u16, max: usize) -> Result<Vec<(Id, Object)>> {
        let key_id = match set {
            0x1901 => 0x4401,
            0x1902 => 0x2701,
            _ => return Err(invalid()),
        };
        let base = content.reference(set, 0x3a)?;
        let index = self.bytes(&format!("{base} index"))?;
        check(index.len() >= 15 && u16le(&index[12..14])? == key_id && index[14] == 32)?;
        let count = u32le(&index[..4])? as usize;
        check(count <= max && index.len() == 15 + count * 40)?;
        let mut ids = HashSet::new();
        index[15..]
            .as_chunks::<40>()
            .0
            .iter()
            .map(|record| {
                let key = u32le(&record[..4])?;
                let obj = self.object(&format!("{base}{{{key:x}}}"))?;
                let uid: Id = array(obj.data(key_id)?)?;
                check(record[8..] == uid && uid != [0; 32] && ids.insert(uid))?;
                Ok((uid, obj))
            })
            .collect()
    }

    pub fn object(&mut self, path: &str) -> Result<Object> {
        let e = self.cfb.entry(if path.is_empty() { "/" } else { path })?;
        let kind = e.clsid().as_bytes()[6];
        check(path.is_empty() || *e.clsid() == class(kind))?;
        let mut ob = Object::new(path, kind);
        let buf = self.bytes(&format!("{path}/properties"))?;
        check(buf.starts_with(b"L ") && buf.len() >= 4)?;
        let count = u16le(&buf[2..4])? as usize;
        let mut offset = 4 + count * 6;
        check(count <= 128 && offset <= buf.len())?;
        for field in buf[4..offset].as_chunks::<6>().0 {
            let id = u16le(&field[..2])?;
            let size = u16le(&field[4..])? as usize;
            let value = buf.get(offset..offset + size).ok_or_else(invalid)?;
            check(!ob.has(id))?;
            ob.put(id, u16le(&field[2..4])?, value);
            offset += size;
        }
        check(offset == buf.len())?;
        Ok(ob)
    }
    pub fn child(&mut self, parent: &Object, id: u16) -> Result<Object> {
        self.object(&parent.reference(id, 0x22)?)
    }
    pub fn vector(&mut self, parent: &Object, id: u16, max: usize) -> Result<Vec<String>> {
        let base = parent.reference(id, 0x32)?;
        let index = self.bytes(&format!("{base} index"))?;
        check(index.len() >= 12)?;
        let count = u32le(&index[..4])? as usize;
        check(count <= max && index.len() == 12 + 4 * count)?;
        let mut seen = HashSet::new();
        index[12..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|item| {
                let k = u32le(item)?;
                check(seen.insert(k))?;
                Ok(format!("{base}{{{k:x}}}"))
            })
            .collect()
    }
    pub fn stream(&mut self, path: &str, data: &[u8]) -> Result<()> {
        self.cfb.create_stream(path)?.write_all(data)
    }
    pub fn store(&mut self, obj: Object) -> Result<()> {
        let path = &obj.path;
        if !self.cfb.exists(path) {
            self.cfb.create_storage(path)?;
            self.cfb.set_storage_clsid(path, class(obj.kind))?;
        }
        let mut bytes = b"L ".to_vec();
        bytes.extend((obj.fields.len() as u16).to_le_bytes());
        for (id, (fmt, v)) in &obj.fields {
            bytes.extend(id.to_le_bytes());
            bytes.extend(fmt.to_le_bytes());
            bytes.extend(u16::try_from(v.len()).map_err(|_| invalid())?.to_le_bytes());
        }
        for (_, v) in obj.fields.into_values() {
            bytes.extend(v);
        }
        self.stream(&format!("{path}/properties"), &bytes)
    }
    pub fn create(&mut self, path: &str, kind: u8) -> Result<Object> {
        self.cfb.create_storage(path)?;
        self.cfb.set_storage_clsid(path, class(kind))?;
        Ok(Object::new(path, kind))
    }
    pub fn index(&mut self, base: &str, n: usize, ids: Option<(u16, &[Id])>) -> Result<()> {
        let n = n as u32;
        let mut bytes = Vec::from(n.to_le_bytes());
        bytes.extend(n.to_le_bytes());
        bytes.extend(u32::MAX.to_le_bytes());
        if let Some((key, values)) = ids {
            check(values.len() == n as usize)?;
            bytes.extend(key.to_le_bytes());
            bytes.push(32);
        }
        for i in 0..n {
            bytes.extend(i.to_le_bytes());
            if let Some((_, ids)) = ids {
                bytes.extend(1u32.to_le_bytes());
                bytes.extend(ids[i as usize]);
            }
        }
        self.stream(&format!("{base} index"), &bytes)
    }
    pub fn finish(mut self) -> Result<Vec<u8>> {
        self.cfb.flush()?;
        let bytes = self.cfb.into_inner().into_inner();
        check(bytes.len() as u64 <= MAX_BYTES)?;
        Ok(bytes)
    }
}
