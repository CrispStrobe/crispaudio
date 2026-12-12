//! Shared RIFF/RF64/AIFF header inspection. The linked writer and package preview never read audio samples.
use super::*;
use std::{
    collections::HashMap,
    io::{Seek, SeekFrom},
    path::PathBuf,
};
use storage::{array, u16le, u32le};

fn be16(v: &[u8]) -> Result<u16> {
    Ok(u16::from_be_bytes(array(v)?))
}
fn be32(v: &[u8]) -> Result<u32> {
    Ok(u32::from_be_bytes(array(v)?))
}

pub fn valid(ch: u32, bits: u32, stride: u32) -> Result<u32> {
    check(matches!(ch, 1 | 2) && matches!(bits, 16 | 24 | 32) && stride == ch * bits / 8)?;
    Ok(ch)
}

// Validate the fmt chunk identically in a RIFF descriptor and in an RF64 source.
fn wave_channels(buf: &[u8], hz: u32) -> Result<u32> {
    check(
        matches!(buf.len(), 24 | 26 | 48)
            && &buf[0..4] == b"fmt "
            && u32le(&buf[4..8])? as usize == buf.len() - 8
            && u32le(&buf[12..16])? == hz,
    )?;
    let ch = u16le(&buf[10..12])? as u32;
    let stride = u16le(&buf[20..22])? as u32;
    let bits = u16le(&buf[22..24])? as u32;
    valid(ch, bits, stride)?;
    check(u32le(&buf[16..20])? == stride * hz)?;
    match u16le(&buf[8..10])? {
        1 => check(buf.len() == 24 || buf[24..] == [0, 0])?,
        0xfffe => {
            check(
                buf.len() == 48
                    && u16le(&buf[24..26])? == 22
                    && u16le(&buf[26..28])? as u32 == bits
                    && buf[32..] == [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113],
            )?;
            let mask = u32le(&buf[28..32])?;
            check(mask == 0 || mask == if ch == 1 { 4 } else { 3 })?;
        }
        _ => return Err(invalid()),
    }
    Ok(ch)
}

pub fn channels(buf: &[u8], wav: bool, hz: u32, frames: u64) -> Result<u32> {
    if wav {
        check(buf.len() >= 12 && &buf[..4] == b"RIFF" && &buf[8..12] == b"WAVE")?;
        wave_channels(&buf[12..], hz)
    } else {
        check(
            buf.len() == 38
                && &buf[..4] == b"FORM"
                && &buf[8..16] == b"AIFFCOMM"
                && be32(&buf[16..20])? == 18
                && be32(&buf[22..26])? as u64 == frames,
        )?;
        let exponent = be16(&buf[28..30])?;
        let mantissa = u64::from_be_bytes(array(&buf[30..])?);
        check(
            (16383..=16402).contains(&exponent)
                && mantissa >= 1 << 63
                && (hz as u128) << (16446 - exponent) == mantissa as u128,
        )?;
        let ch = be16(&buf[20..22])? as u32;
        let bits = be16(&buf[26..28])? as u32;
        valid(ch, bits, ch * bits / 8)
    }
}

/// A replacement file can have the same size and modification date.
/// Record the identity from the open handle as well.
#[derive(PartialEq)]
pub(super) struct Stamp {
    size: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    inode: (u64, u64, i64, i64),
    #[cfg(windows)]
    file_id: (u32, u32, u32),
}

impl Stamp {
    pub(super) fn read(file: &File) -> Result<Self> {
        let meta = file.metadata()?;
        check(meta.is_file())?;
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        #[cfg(windows)]
        let file_id = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            // SAFETY: the open file and stack-allocated output outlive this call.
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                return Err(io::Error::last_os_error());
            }
            (
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            )
        };
        Ok(Self {
            size: meta.len(),
            modified: meta.modified()?,
            #[cfg(unix)]
            inode: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
            #[cfg(windows)]
            file_id,
        })
    }
}

pub struct Pcm {
    pub(super) path: PathBuf,
    pub(super) frames: u64,
    pub(super) bits: u32,
    stamp: Stamp,
    pub summary: Vec<u8>,
    pub offset: u64,
    pub stride: u16,
}

impl Pcm {
    pub fn open_unchanged(&self) -> Result<File> {
        check(self.path.symlink_metadata()?.is_file())?;
        let file = File::open(&self.path)?;
        self.verify(&file)?;
        Ok(file)
    }

    pub fn verify(&self, file: &File) -> Result<()> {
        check(Stamp::read(file)? == self.stamp)
    }
}

pub fn inspect(path: &Path, src: &Source) -> Result<Pcm> {
    inspect_for(path, src, false)
}

// RF64 is an input to packed PCM and an extraction format only. Never
// publish its header as a linked AAF WAVEDescriptor summary.
pub(super) fn inspect_for(path: &Path, src: &Source, allow_rf64: bool) -> Result<Pcm> {
    check(path.metadata()?.is_file())?;
    let mut f = File::open(path)?;
    let stamp = Stamp::read(&f)?;
    let size = stamp.size;
    let mut head = [0u8; 12];
    f.read_exact(&mut head)?;
    let wide = allow_rf64 && &head[..4] == b"RF64";
    let wav = (wide || &head[..4] == b"RIFF") && &head[8..] == b"WAVE";
    check(wav || &head[..4] == b"FORM" && &head[8..] == b"AIFF")?;
    let count = |b: &[u8]| -> Result<u64> { Ok(if wav { u32le(b)? } else { be32(b)? } as u64) };
    let mut prefix = head.to_vec();
    let mut data_size = 0;
    if wide {
        check(size >= 80 && u32le(&head[4..8])? == u32::MAX)?;
        let mut ds = [0u8; 36];
        f.read_exact(&mut ds)?;
        data_size = u64::from_le_bytes(array(&ds[16..24])?);
        check(
            &ds[..4] == b"ds64"
                && u32le(&ds[4..8])? == 28
                && u64::from_le_bytes(array(&ds[8..16])?) == size - 8
                && (1..=size - 80).contains(&data_size)
                && u64::from_le_bytes(array(&ds[24..32])?) == src.frames
                && u32le(&ds[32..])? == 0,
        )?;
        prefix.extend(ds);
    } else {
        check(count(&head[4..8])? + 8 == size)?;
    }
    let mut pos = prefix.len() as u64;
    let mut payload = None;
    let mut summary = Vec::new();
    let mut fact = false;
    for _ in 0..4096 {
        if pos == size {
            break;
        }
        f.seek(SeekFrom::Start(pos))?;
        let mut chunk = [0u8; 8];
        f.read_exact(&mut chunk)?;
        let field = count(&chunk[4..8])?;
        let n = if wide && &chunk[..4] == b"data" {
            check(field == u64::from(u32::MAX) && !summary.is_empty())?;
            data_size
        } else {
            check(!wide || (&chunk[..4] != b"ds64" && field != u64::from(u32::MAX)))?;
            field
        };
        pos += 8;
        check(pos <= size && n <= size - pos)?;
        pos += n;
        if &chunk[..4] == if wav { b"fmt " } else { b"COMM" } {
            check(summary.is_empty() && n <= 64)?;
            summary.extend(&prefix);
            summary.extend(chunk);
            let start = summary.len();
            summary.resize(start + n as usize, 0);
            f.read_exact(&mut summary[start..])?;
        } else if wide && &chunk[..4] == b"fact" {
            check(!fact && n >= 4)?;
            fact = true;
            let mut value = [0; 4];
            f.read_exact(&mut value)?;
            let samples = u32le(&value)?;
            check(samples == u32::MAX || u64::from(samples) == src.frames)?;
        } else if &chunk[..4] == if wav { b"data" } else { b"SSND" } {
            check(payload.is_none())?;
            if !wav {
                let mut offsets = [0; 8];
                f.read_exact(&mut offsets)?;
                check(n >= 8 && offsets == [0; 8])?;
            }
            payload = Some((f.stream_position()?, if wav { n } else { n - 8 }));
        }
        if wide || pos != size {
            pos += n % 2;
            check(pos <= size)?;
        }
    }
    check(pos == size && !summary.is_empty())?;
    let bytes = if wav {
        let fmt = &summary[prefix.len()..];
        check(wave_channels(fmt, src.rate)? == src.channels)?;
        u16le(&fmt[20..22])?
    } else {
        check(channels(&summary, false, src.rate, src.frames)? == src.channels)?;
        (be16(&summary[26..28])? / 8) * src.channels as u16
    };
    let (offset, len) = payload.ok_or_else(invalid)?;
    check(len == src.frames * bytes as u64 && Stamp::read(&f)? == stamp)?;
    Ok(Pcm {
        path: path.to_owned(),
        frames: src.frames,
        bits: u32::from(bytes) * 8 / src.channels,
        stamp,
        summary,
        offset,
        stride: bytes,
    })
}

// Match an absolute path from the native picker against an inert URL exactly
// once. Keep literal %2F distinct from a path separator.
pub fn local_url(path: &str) -> Result<String> {
    check(
        Path::new(path).is_absolute()
            && !path.starts_with("//")
            && !path.starts_with(r"\\")
            && path.len() <= 8192
            && !path.contains('\0'),
    )?;
    let mut out = String::from("file://");
    #[cfg(windows)]
    let path = {
        let bytes = path.as_bytes();
        check(bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')?;
        out.push('/');
        out.push(bytes[0] as char);
        out.push(':');
        path[2..].replace('\\', "/")
    };
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"-_./~".contains(&b) {
            out.push(b as char)
        } else {
            out.push_str(&format!("%{b:02X}"))
        }
    }
    Ok(out)
}

pub fn approved(edit: &Edit, paths: &[String], embedded: bool) -> Result<Vec<Pcm>> {
    check(!paths.is_empty() && paths.len() <= edit.sources.len())?;
    let mut selected = HashMap::new();
    for p in paths {
        check(selected.insert(local_url(p)?, p).is_none())?;
    }
    let mut used = HashSet::new();
    let mut result = Vec::new();
    for src in &edit.sources {
        let mut key = src.url.clone();
        for ch in b"!*'()" {
            key = key.replace(*ch as char, &format!("%{ch:02X}"));
        }
        let p = selected.get(&key).ok_or_else(invalid)?;
        used.insert(key);
        result.push(inspect_for(Path::new(p), src, embedded)?);
    }
    check(used.len() == selected.len())?;
    Ok(result)
}
