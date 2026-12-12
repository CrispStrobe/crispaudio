//! Replay a frontend manifest and sibling media/ through the desktop queue.
//! selective <manifest.json> <absolute-new-output-folder>
use crispaudio_aaf::{
    package::selective::{Portable, Queue, BLOCK},
    Edit,
};
use serde::Deserialize;
use std::{
    fs::File,
    io::{self, ErrorKind, Read},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(untagged)]
enum Replay {
    Aaf {
        edit: Edit,
        originals: Edit,
        history: String,
    },
    Portable(Portable),
}

fn main() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let manifest = args.next().ok_or(ErrorKind::InvalidInput)?;
    let output = args.next().ok_or(ErrorKind::InvalidInput)?;
    let request: Replay = serde_json::from_reader(File::open(&manifest)?)?;
    let media = manifest
        .parent()
        .ok_or(ErrorKind::InvalidInput)?
        .join("media");
    let queue = Queue::default();
    let job = queue.reserve("main")?;
    let token = match request {
        Replay::Aaf {
            edit,
            originals,
            history,
        } => job.open(output, edit, originals, history)?,
        Replay::Portable(request) => job.open_portable(output, request)?,
    };
    let mut block = vec![0; BLOCK];
    for n in 1..=1024 {
        let path = media.join(format!("{n:04}.wav"));
        if !path.try_exists()? {
            break;
        }
        let mut file = File::open(path)?;
        let size = file.metadata()?.len();
        let mut offset = 0;
        while offset < size {
            // Leave the 44 byte header out of the frame-alignment calculation.
            let limit = if offset == 0 { 44 + BLOCK / 2 } else { BLOCK };
            let bytes = &mut block[..(size - offset).min(limit as u64) as usize];
            file.read_exact(bytes)?;
            queue.write("main", &token, n, offset, bytes)?;
            offset += bytes.len() as u64;
        }
    }
    queue.publish("main", &token)
}
