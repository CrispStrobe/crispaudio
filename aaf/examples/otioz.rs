//! Replay the browser's verified STORE write trace through the desktop queue.
use crispaudio_aaf::package::otioz::{Queue, BLOCK};
use serde::Deserialize;
use std::{
    fs::File,
    io::{self, ErrorKind, Read, Seek, SeekFrom},
    path::PathBuf,
    process::ExitCode,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replay {
    input: PathBuf,
    output: PathBuf,
    records: Vec<(String, u64, usize)>,
}

fn main() -> io::Result<ExitCode> {
    let request: Replay = serde_json::from_reader(io::stdin().lock())?;
    let mut input = File::open(request.input)?;
    let queue = Queue::default();
    let token = match queue.begin("main", request.output, input.metadata()?.len(), false) {
        Ok(token) => token,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(ExitCode::from(2)),
        Err(e) => return Err(e),
    };
    let mut block = vec![0; BLOCK];
    for (kind, offset, length) in request.records {
        let bytes = block.get_mut(..length).ok_or(ErrorKind::InvalidInput)?;
        input.seek(SeekFrom::Start(offset))?;
        input.read_exact(bytes)?;
        // The download contains the final CRC. Its original placeholder is
        // zero, then a later four-byte patch supplies the downloaded value.
        if kind == "header" {
            bytes
                .get_mut(14..18)
                .ok_or(ErrorKind::InvalidInput)?
                .fill(0);
        }
        queue.write("main", &token, &kind, offset, bytes)?;
    }
    queue.publish("main", &token)?;
    Ok(ExitCode::SUCCESS)
}
