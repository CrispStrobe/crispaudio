//! Compact WAV/AIFF format summaries. Export reads chunk headers only.
use super::*;
use std::{
    collections::HashMap,
    io::{Seek, SeekFrom},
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

pub fn channels(buf: &[u8], wav: bool, hz: u32, frames: u64) -> Result<u32> {
    if wav {
        check(
            matches!(buf.len(), 36 | 38 | 60)
                && &buf[..4] == b"RIFF"
                && &buf[8..16] == b"WAVEfmt "
                && u32le(&buf[16..20])? as usize == buf.len() - 20
                && u32le(&buf[24..28])? == hz,
        )?;
        let ch = u16le(&buf[22..24])? as u32;
        let stride = u16le(&buf[32..34])? as u32;
        let bits = u16le(&buf[34..36])? as u32;
        valid(ch, bits, stride)?;
        check(u32le(&buf[28..32])? == stride * hz)?;
        match u16le(&buf[20..22])? {
            1 => check(buf.len() == 36 || buf[36..] == [0, 0])?,
            0xfffe => {
                check(
                    buf.len() == 60
                        && u16le(&buf[36..38])? == 22
                        && u16le(&buf[38..40])? as u32 == bits
                        && buf[44..] == [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113],
                )?;
                let mask = u32le(&buf[40..44])?;
                check(mask == 0 || mask == if ch == 1 { 4 } else { 3 })?;
            }
            _ => return Err(invalid()),
        }
        Ok(ch)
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

fn inspect(path: &Path, src: &Source) -> Result<Vec<u8>> {
    let mut f = File::open(path)?;
    let meta = f.metadata()?;
    check(meta.is_file())?;
    let size = meta.len();
    let mut head = [0u8; 12];
    f.read_exact(&mut head)?;
    let wav = &head[..4] == b"RIFF" && &head[8..] == b"WAVE";
    check(wav || &head[..4] == b"FORM" && &head[8..] == b"AIFF")?;
    let count = |b: &[u8]| -> Result<u64> { Ok(if wav { u32le(b)? } else { be32(b)? } as u64) };
    check(count(&head[4..8])? + 8 == size)?;
    let (mut pos, mut payload, mut summary) = (12, None, Vec::new());
    for _ in 0..4096 {
        if pos == size {
            break;
        }
        f.seek(SeekFrom::Start(pos))?;
        let mut chunk = [0u8; 8];
        f.read_exact(&mut chunk)?;
        let n = count(&chunk[4..8])?;
        pos += 8 + n;
        check(pos <= size)?;
        if &chunk[..4] == if wav { b"fmt " } else { b"COMM" } {
            check(summary.is_empty() && n <= 64)?;
            summary.extend(head);
            summary.extend(chunk);
            summary.resize(20 + n as usize, 0);
            f.read_exact(&mut summary[20..])?;
        } else if &chunk[..4] == if wav { b"data" } else { b"SSND" } {
            check(payload.is_none())?;
            if !wav {
                let mut offsets = [0; 8];
                f.read_exact(&mut offsets)?;
                check(n >= 8 && offsets == [0; 8])?;
            }
            payload = Some(if wav { n } else { n - 8 });
        }
        if pos != size {
            pos += n % 2;
        }
    }
    check(pos == size && channels(&summary, wav, src.rate, src.frames)? == src.channels)?;
    let bytes = if wav {
        u16le(&summary[32..34])?
    } else {
        (be16(&summary[26..28])? / 8) * src.channels as u16
    };
    check(payload == Some(src.frames * bytes as u64) && f.metadata()?.len() == size)?;
    Ok(summary)
}

// Match an absolute path from the native picker against an inert URL exactly
// once. Keep literal %2F distinct from a path separator.
fn local_url(path: &str) -> Result<String> {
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

pub fn approved(edit: &Edit, paths: &[String]) -> Result<Vec<Vec<u8>>> {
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
        result.push(inspect(Path::new(p), src)?);
    }
    check(used.len() == selected.len())?;
    Ok(result)
}
