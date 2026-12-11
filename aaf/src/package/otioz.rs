//! Desktop OTIOZ publication. Only the initial request names a path. Subsequent
//! writes are sequential except for the current STORE member's CRC field.
//! Dropping a stage, including on an I/O error, removes its private directory.
use super::{destination, platform};
use std::{
    fs::File,
    io::{self, ErrorKind, Result, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};

pub const BLOCK: usize = 1 << 20;
const MAX: u64 = 64 << 20;

fn bad() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "Invalid OTIOZ transfer")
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

struct Stage {
    // Close the file before removing the directory, including on Windows.
    file: File,
    dir: tempfile::TempDir,
    output: PathBuf,
    parent: PathBuf,
    expected: u64,
    offset: u64,
    pending: Option<Member>,
    complete: Vec<Member>,
    sealed: bool,
}

impl Stage {
    fn open(output: PathBuf, expected: u64, private: bool) -> Result<Self> {
        require(
            (1..=MAX).contains(&expected)
                && output
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("otioz")),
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
        let dir = builder.prefix(".otioz-").tempdir_in(root)?;
        let file = File::create_new(dir.path().join("archive"))?;
        Ok(Self {
            file,
            dir,
            output,
            parent,
            expected,
            offset: 0,
            pending: None,
            complete: Vec::new(),
            sealed: false,
        })
    }

    fn write(&mut self, kind: &str, offset: u64, bytes: &[u8]) -> Result<()> {
        require(!self.sealed && (1..=BLOCK).contains(&bytes.len()))?;
        if kind == "crc" {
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
        match kind {
            "header" => {
                let n = self.complete.len();
                require(self.pending.is_none() && n < 514)?;
                let name = match n {
                    0 => "version.txt".to_owned(),
                    1 => "content.otio".to_owned(),
                    _ => format!("media/{:04}.wav", n - 1),
                };
                require(
                    bytes.len() == 30 + name.len()
                        && bytes[30..] == *name.as_bytes()
                        && number(bytes, 0) == 0x04034b50
                        && word(bytes, 4) == 10
                        && number(bytes, 6) == 0
                        && number(bytes, 14) == 0
                        && number(bytes, 26) as usize == name.len(),
                )?;
                let length = number(bytes, 18);
                let end = next + u64::from(length);
                require(length > 0 && length == number(bytes, 22) && end < self.expected)?;
                self.pending = Some(Member {
                    start: offset,
                    end,
                    header: bytes.to_vec(),
                    crc: !0,
                });
            }
            "data" => {
                let member = self.pending.as_mut().ok_or_else(bad)?;
                require(next <= member.end)?;
                for &byte in bytes {
                    member.crc = (member.crc >> 8) ^ CRC[(member.crc as u8 ^ byte) as usize];
                }
            }
            "index" => {
                require(
                    next == self.expected && self.pending.is_none() && self.complete.len() >= 3,
                )?;
                self.verify_index(bytes)?;
            }
            _ => return Err(bad()),
        }
        self.file.write_all(bytes)?;
        self.offset = next;
        if kind == "index" {
            self.file.sync_all()?;
            require(self.file.metadata()?.len() == self.expected)?;
            self.sealed = true;
        }
        Ok(())
    }

    fn verify_index(&self, mut bytes: &[u8]) -> Result<()> {
        let mut size = 0;
        for entry in &self.complete {
            let length = entry.header.len() + 16;
            require(
                bytes.len() >= length
                    && number(bytes, 0) == 0x02014b50
                    && bytes[6..32] == entry.header[4..30]
                    && number(bytes, 32) == 0
                    && u64::from(number(bytes, 42)) == entry.start
                    && bytes[46..length] == entry.header[30..],
            )?;
            size += length;
            bytes = &bytes[length..];
        }
        require(
            bytes.len() == 22
                && number(bytes, 0) == 0x06054b50
                && number(bytes, 4) == 0
                && word(bytes, 8) as usize == self.complete.len()
                && word(bytes, 10) == word(bytes, 8)
                && number(bytes, 12) as usize == size
                && u64::from(number(bytes, 16)) == self.offset
                && word(bytes, 20) == 0,
        )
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
    pub fn open(mut self, output: PathBuf, size: u64, private: bool) -> Result<String> {
        let stage = Stage::open(output, size, private);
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
