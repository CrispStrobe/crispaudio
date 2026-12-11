//! Desktop OTIOZ and stereo mix publication. Only the initial request names a
//! path. Writes are sequential except for the current STORE member's CRC field.
//! Dropping a stage, including on an I/O error, removes its private directory.
use super::{destination, platform};
use std::{
    fs::File,
    io::{self, ErrorKind, Result, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};

pub const BLOCK: usize = 1 << 20;
// Desktop output only. Browser downloads and archive import have separate limits.
const MAX: u64 = 64 << 30;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Otioz,
    Wav,
}

fn bad() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "Invalid audio transfer")
}
fn require(ok: bool) -> Result<()> {
    if !ok {
        return Err(bad());
    }
    Ok(())
}
fn word(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(b[at..at + 2].try_into().unwrap())
}
fn number(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

// Verify the bytes received across IPC independently of the webview.
const CRC: [u32; 256] = {
    let mut table = [0; 256];
    let mut n = 0;
    while n < 256 {
        let mut x = n as u32;
        let mut bit = 0;
        while bit < 8 {
            x = (x >> 1) ^ if x & 1 != 0 { 0xedb88320 } else { 0 };
            bit += 1;
        }
        table[n] = x;
        n += 1;
    }
    table
};

struct Member {
    start: u64,
    end: u64,
    header: Vec<u8>,
    crc: u32,
}

// The first member is version.txt, so its ZIP64 header identifies the
// explicitly forced small-file profile.
// Automatic output extends only fields at or beyond the reserved sentinel.
const SENTINEL: u64 = u32::MAX as u64;

fn local_size(bytes: &[u8], n: usize) -> Result<u64> {
    let name = match n {
        0 => "version.txt".to_owned(),
        1 => "content.otio".to_owned(),
        _ => format!("media/{:04}.wav", n - 1),
    };
    let at = 30 + name.len();
    require(
        bytes.len() >= at
            && bytes[30..at] == *name.as_bytes()
            && number(bytes, 0) == 0x04034b50
            && number(bytes, 6) == 0
            && number(bytes, 14) == 0
            && number(bytes, 18) == number(bytes, 22)
            && word(bytes, 26) as usize == name.len(),
    )?;
    let length = number(bytes, 18);
    if length != u32::MAX {
        require(bytes.len() == at && word(bytes, 4) == 10 && word(bytes, 28) == 0)?;
        return Ok(length.into());
    }
    require(
        bytes.len() == at + 20
            && word(bytes, 4) == 45
            && word(bytes, 28) == 20
            && word(bytes, at) == 1
            && word(bytes, at + 2) == 16
            && bytes[at + 4..at + 12] == bytes[at + 12..],
    )?;
    Ok(u64::from_le_bytes(
        bytes[at + 4..at + 12].try_into().unwrap(),
    ))
}

// Rebuild the only valid index from acknowledged offsets, checked headers
// and independently calculated CRCs. Never follow offsets from the webview.
fn verify_index(entries: &[Member], offset: u64, bytes: &[u8]) -> Result<()> {
    let force = word(&entries[0].header, 28) != 0;
    let mut expected = Vec::new();
    for entry in entries {
        let local = &entry.header;
        let wide_size = word(local, 28) != 0;
        let wide_offset = force || entry.start >= SENTINEL;
        let size = entry.end - entry.start - local.len() as u64;
        require(wide_size == (force || size >= SENTINEL))?;
        let fields = 16 * u16::from(wide_size) + 8 * u16::from(wide_offset);
        let version = if fields > 0 { 45u16 } else { 10 };
        let extra = if fields > 0 { fields + 4 } else { 0 };
        let start = if wide_offset {
            u32::MAX
        } else {
            entry.start as u32
        };
        expected.extend(0x02014b50u32.to_le_bytes());
        expected.extend(version.to_le_bytes());
        expected.extend(version.to_le_bytes());
        expected.extend(&local[6..28]);
        expected.extend(extra.to_le_bytes());
        expected.extend([0; 6]); // No comment, other disks or internal attributes.
        expected.extend(32u32.to_le_bytes());
        expected.extend(start.to_le_bytes());
        expected.extend(&local[30..30 + word(local, 26) as usize]);
        if fields > 0 {
            expected.extend(1u16.to_le_bytes());
            expected.extend(fields.to_le_bytes());
            if wide_size {
                expected.extend(size.to_le_bytes());
                expected.extend(size.to_le_bytes());
            }
            if wide_offset {
                expected.extend(entry.start.to_le_bytes());
            }
        }
    }
    let size = expected.len() as u64;
    let count = entries.len() as u64;
    let wide = force || offset >= SENTINEL;
    if wide {
        expected.extend(0x06064b50u32.to_le_bytes());
        expected.extend(44u64.to_le_bytes());
        expected.extend([45, 0, 45, 0]); // ZIP 4.5, created and required.
        expected.extend([0; 8]);
        for value in [count, count, size, offset] {
            expected.extend(value.to_le_bytes());
        }
        expected.extend(0x07064b50u32.to_le_bytes());
        expected.extend([0; 4]);
        expected.extend((offset + size).to_le_bytes());
        expected.extend(1u32.to_le_bytes());
    }
    expected.extend(0x06054b50u32.to_le_bytes());
    expected.extend([0; 4]);
    expected.extend((count as u16).to_le_bytes());
    expected.extend((count as u16).to_le_bytes());
    expected.extend((size as u32).to_le_bytes());
    let start = if wide { u32::MAX } else { offset as u32 };
    expected.extend(start.to_le_bytes());
    expected.extend([0; 2]);
    require(bytes == expected)
}

// The first block contains the complete sourceWavBlocks header. Verify every
// length against the reservation, including ds64's 64-bit frame count. The
// remainder of the block, and every later block, contains whole stereo frames.
fn validate_wav(bytes: &[u8], offset: u64, expected: u64) -> Result<()> {
    let pcm = if offset == 0 {
        let wide = bytes.starts_with(b"RF64");
        let header = if wide { 92 } else { 56 };
        require(bytes.len() >= header && expected > header as u64)?;
        let size = expected - header as u64;
        let frames = size / 8;
        require(size.is_multiple_of(8) && &bytes[8..12] == b"WAVE")?;
        if wide {
            let field = |n| u64::from_le_bytes(bytes[n..n + 8].try_into().unwrap());
            require(
                number(bytes, 4) == u32::MAX
                    && &bytes[12..16] == b"ds64"
                    && number(bytes, 16) == 28
                    && field(20) == expected - 8
                    && field(28) == size
                    && field(36) == frames
                    && number(bytes, 44) == 0,
            )?;
        } else {
            require(&bytes[..4] == b"RIFF" && u64::from(number(bytes, 4)) == expected - 8)?;
        }
        let fmt = &bytes[header - 44..header];
        let rate = number(fmt, 12);
        let count = |n| if wide { u32::MAX } else { n as u32 };
        require(
            &fmt[..4] == b"fmt "
                && number(fmt, 4) == 16
                && word(fmt, 8) == 3
                && word(fmt, 10) == 2
                && (8000..=192000).contains(&rate)
                && number(fmt, 16) == rate * 8
                && word(fmt, 20) == 8
                && word(fmt, 22) == 32
                && &fmt[24..28] == b"fact"
                && number(fmt, 28) == 4
                && number(fmt, 32) == count(frames)
                && &fmt[36..40] == b"data"
                && number(fmt, 40) == count(size),
        )?;
        &bytes[header..]
    } else {
        bytes
    };
    require(
        pcm.len().is_multiple_of(8)
            && pcm
                .chunks_exact(4)
                .all(|b| f32::from_le_bytes(b.try_into().unwrap()).is_finite()),
    )
}

struct Stage {
    // Close the file before removing the directory, including on Windows.
    file: File,
    dir: tempfile::TempDir,
    output: PathBuf,
    parent: PathBuf,
    format: Format,
    expected: u64,
    offset: u64,
    pending: Option<Member>,
    complete: Vec<Member>,
    sealed: bool,
}

impl Stage {
    fn open(output: PathBuf, expected: u64, private: bool, format: Format) -> Result<Self> {
        let extension = match format {
            Format::Otioz => "otioz",
            Format::Wav => "wav",
        };
        require(
            (1..=MAX).contains(&expected)
                && output
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case(extension)),
        )?;
        let parent = destination(&output)?;
        // On sandboxed Macs a save-panel grant may cover only the selected
        // file. The desktop bridge chooses app-private staging on that volume.
        let root = if private {
            std::env::temp_dir()
        } else {
            parent.clone()
        };
        if platform::available(&root)? <= expected {
            return Err(ErrorKind::StorageFull.into());
        }
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let dir = builder.prefix(&format!(".{extension}-")).tempdir_in(root)?;
        let file = File::create_new(dir.path().join("archive"))?;
        Ok(Self {
            file,
            dir,
            output,
            parent,
            format,
            expected,
            offset: 0,
            pending: None,
            complete: Vec::new(),
            sealed: false,
        })
    }

    fn write(&mut self, kind: &str, offset: u64, bytes: &[u8]) -> Result<()> {
        require(!self.sealed && (1..=BLOCK).contains(&bytes.len()))?;
        if self.format == Format::Otioz && kind == "crc" {
            let mut member = self.pending.take().ok_or_else(bad)?;
            require(
                offset == member.start + 14
                    && self.offset == member.end
                    && bytes == (!member.crc).to_le_bytes(),
            )?;
            self.file.seek(SeekFrom::Start(offset))?;
            self.file.write_all(bytes)?;
            self.file.seek(SeekFrom::Start(self.offset))?;
            member.header[14..18].copy_from_slice(bytes);
            self.complete.push(member);
            return Ok(());
        }
        let next = self.offset + bytes.len() as u64;
        require(offset == self.offset && next <= self.expected)?;
        match (self.format, kind) {
            (Format::Wav, "wav") => validate_wav(bytes, offset, self.expected)?,
            (Format::Otioz, "header") => {
                let n = self.complete.len();
                require(self.pending.is_none() && n < 514)?;
                let length = local_size(bytes, n)?;
                let end = next.checked_add(length).ok_or_else(bad)?;
                require(length > 0 && end < self.expected)?;
                // Only the recording payloads need the large transfer budget.
                if n == 0 {
                    require(length == 5)?;
                } else if n == 1 {
                    require(length <= 8 << 20)?;
                }
                self.pending = Some(Member {
                    start: offset,
                    end,
                    header: bytes.to_vec(),
                    crc: !0,
                });
            }
            (Format::Otioz, "data") => {
                let member = self.pending.as_mut().ok_or_else(bad)?;
                require(next <= member.end)?;
                for &byte in bytes {
                    member.crc = (member.crc >> 8) ^ CRC[(member.crc as u8 ^ byte) as usize];
                }
            }
            (Format::Otioz, "index") => {
                require(
                    next == self.expected && self.pending.is_none() && self.complete.len() >= 3,
                )?;
                verify_index(&self.complete, self.offset, bytes)?;
            }
            _ => return Err(bad()),
        }
        self.file.write_all(bytes)?;
        self.offset = next;
        if kind == "index" || (self.format == Format::Wav && next == self.expected) {
            self.file.sync_all()?;
            require(self.file.metadata()?.len() == self.expected)?;
            self.sealed = true;
        }
        Ok(())
    }

    fn publish(self) -> Result<()> {
        require(self.sealed && self.offset == self.expected)?;
        drop(self.file);
        let folder = self.output.parent().ok_or_else(bad)?;
        require(folder.canonicalize()? == self.parent)?;
        let target = self.parent.join(self.output.file_name().ok_or_else(bad)?);
        platform::publish(&self.dir.path().join("archive"), &target)
    }
}

// A cancelled write can finish in the background, but cannot re-enter a new
// session. Never hold the registry lock over a write, sync or rename.
#[derive(Clone, Default)]
pub struct Queue(Arc<Mutex<Option<Job>>>);

// Claim the slot before dispatching any filesystem work. A reload or close
// can then revoke it even while the blocking task is waiting to start.
pub struct Reservation {
    queue: Queue,
    owner: String,
    token: String,
}

impl Reservation {
    pub fn open(self, output: PathBuf, size: u64, private: bool) -> Result<String> {
        self.open_as(output, size, private, Format::Otioz)
    }
    pub fn open_as(
        mut self,
        output: PathBuf,
        size: u64,
        private: bool,
        format: Format,
    ) -> Result<String> {
        let stage = Stage::open(output, size, private, format);
        self.queue.restore(&self.owner, &self.token, stage)?;
        Ok(std::mem::take(&mut self.token))
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if !self.token.is_empty() {
            self.queue.cancel(&self.owner, &self.token);
        }
    }
}

struct Job {
    owner: String,
    token: String,
    stage: Option<Stage>,
}
impl Job {
    fn matches(&self, owner: &str, token: &str) -> bool {
        self.owner == owner && self.token == token
    }
}
impl Queue {
    pub fn begin(&self, owner: &str, output: PathBuf, size: u64, private: bool) -> Result<String> {
        self.reserve(owner)?.open(output, size, private)
    }
    pub fn reserve(&self, owner: &str) -> Result<Reservation> {
        let token = uuid::Uuid::new_v4().to_string();
        {
            let mut slot = self.0.lock().map_err(|_| bad())?;
            require(slot.is_none())?;
            *slot = Some(Job {
                owner: owner.into(),
                token: token.clone(),
                stage: None,
            });
        }
        Ok(Reservation {
            queue: self.clone(),
            owner: owner.into(),
            token,
        })
    }
    fn restore(&self, owner: &str, token: &str, result: Result<Stage>) -> Result<()> {
        let mut slot = self.0.lock().map_err(|_| bad())?;
        let job = slot
            .as_mut()
            .filter(|j| j.matches(owner, token))
            .ok_or_else(bad)?;
        match result {
            Ok(stage) => job.stage = Some(stage),
            Err(error) => {
                *slot = None;
                return Err(error);
            }
        }
        Ok(())
    }
    pub fn write(
        &self,
        owner: &str,
        token: &str,
        kind: &str,
        offset: u64,
        bytes: &[u8],
    ) -> Result<()> {
        let mut stage = self
            .0
            .lock()
            .map_err(|_| bad())?
            .as_mut()
            .filter(|j| j.matches(owner, token))
            .and_then(|j| j.stage.take())
            .ok_or_else(bad)?;
        let result = stage.write(kind, offset, bytes);
        self.restore(owner, token, result.map(|()| stage))
    }
    pub fn publish(&self, owner: &str, token: &str) -> Result<()> {
        let stage = {
            let mut slot = self.0.lock().map_err(|_| bad())?;
            require(slot.as_ref().is_some_and(|job| job.matches(owner, token)))?;
            slot.take().and_then(|job| job.stage).ok_or_else(bad)?
        };
        stage.publish()
    }
    pub fn cancel(&self, owner: &str, token: &str) {
        let _ = self
            .0
            .lock()
            .unwrap()
            .take_if(|job| job.matches(owner, token));
    }
    pub fn close_owner(&self, owner: &str) {
        let _ = self.0.lock().unwrap().take_if(|job| job.owner == owner);
    }
    pub fn shutdown(&self) {
        let _ = self.0.lock().unwrap().take();
    }
}

#[cfg(test)]
mod tests;
