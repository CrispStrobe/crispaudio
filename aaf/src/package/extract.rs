//! Materialize only a completely validated, self-contained PCM composition.
//! Never use a stored label, path or locator as an extraction filename.
use super::*;

pub fn extract(path: &Path, output: &Path) -> Result<Edit> {
    extract_with_cancel(path, output, || false)
}

/// Cancellation is checked between blocks in both transfer and readback,
/// and immediately before publishing the verified directory.
pub fn extract_with_cancel(
    path: &Path,
    output: &Path,
    cancelled: impl Fn() -> bool,
) -> Result<Edit> {
    stage(path, output, cancelled)?.publish(output)
}

/// Allow one desktop extraction at a time. Hold the queue lock across the
/// final cancellation check and atomic rename.
#[derive(Default)]
pub struct ExtractionQueue(queue::Jobs<()>);

impl ExtractionQueue {
    pub fn extract(&self, request_id: &str, path: &Path, output: &Path) -> Result<Edit> {
        check(uuid::Uuid::parse_str(request_id).is_ok())?;
        self.0.reserve(request_id.into())?;
        let staged = stage(path, output, || self.0.cancelled());
        self.0.commit(staged, |result| result.publish(output))
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        self.0.cancel(request_id)
    }
}

struct Staged {
    folder: tempfile::TempDir,
    parent: PathBuf,
    edit: Edit,
}

impl Staged {
    fn publish(self, output: &Path) -> Result<Edit> {
        publish(self.folder, output, &self.parent)?;
        Ok(self.edit)
    }
}

fn stage(path: &Path, output: &Path, cancelled: impl Fn() -> bool) -> Result<Staged> {
    checkpoint(&cancelled)?;
    let parent = destination(output)?;
    let file = File::open(path)?;
    let stamp = pcm::Stamp::read(&file)?;
    let mut db = storage::Storage::embedded(&file)?;
    let (mut edit, media) = read::embedded(&mut db)?;
    let bytes = media.iter().map(|m| 44 + m.size + m.size % 2).sum();
    let stage = staging(&parent, bytes)?;
    let mut buffer = vec![0u8; 256 << 10];
    let mut actual = vec![0u8; buffer.len()];
    for (i, (src, item)) in edit.sources.iter_mut().zip(media).enumerate() {
        checkpoint(&cancelled)?;
        let name = format!("{:04}.wav", i + 1);
        src.url = pcm::local_url(output.join(&name).to_str().ok_or_else(invalid)?)?;
        let wave = Wave {
            sample_rate: src.rate,
            channels: src.channels,
            bits: item.bits,
            frames: src.frames,
        };
        let wav = stage.path().join(name);
        let mut transfer = |consume: &mut dyn FnMut(&[u8]) -> Result<()>| -> Result<()> {
            let mut stream = db.samples(&item)?;
            let mut remaining = item.size;
            while remaining > 0 {
                checkpoint(&cancelled)?;
                let n = remaining.min(buffer.len() as u64) as usize;
                stream.read_exact(&mut buffer[..n])?;
                consume(&buffer[..n])?;
                remaining -= n as u64;
            }
            Ok(())
        };
        wave.write(&wav, src, |file| transfer(&mut |data| file.write_all(data)))?;
        let mut check_file = File::open(&wav)?;
        check_file.seek(SeekFrom::Start(44))?;
        transfer(&mut |data| {
            check_file.read_exact(&mut actual[..data.len()])?;
            check(data == &actual[..data.len()])
        })?;
    }
    edit.validate()?;
    check(pcm::Stamp::read(&file)? == stamp)?;
    checkpoint(&cancelled)?;
    Ok(Staged {
        folder: stage,
        parent,
        edit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_is_exclusive_and_cancel_wins_over_publication() {
        let root = tempfile::tempdir().unwrap();
        let input = root.path().join("missing.aaf");
        let output = root.path().join("published");
        let queue = ExtractionQueue::default();
        let id = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        queue.0.reserve(id.clone()).unwrap();
        assert_eq!(
            queue.extract(&other, &input, &output).unwrap_err().kind(),
            ErrorKind::WouldBlock
        );
        let staged = Staged {
            folder: tempfile::tempdir_in(root.path()).unwrap(),
            parent: root.path().canonicalize().unwrap(),
            edit: Edit {
                name: String::new(),
                clock: None,
                tracks: vec![],
                sources: vec![],
            },
        };
        assert!(!queue.cancel(&other));
        assert!(queue.cancel(&id));
        assert!(queue.0.cancelled());
        assert_eq!(
            queue
                .0
                .commit(Ok(staged), |s| s.publish(&output))
                .unwrap_err()
                .kind(),
            ErrorKind::Interrupted
        );
        assert_eq!(root.path().read_dir().unwrap().count(), 0);
        assert!(!queue.cancel(&id));
        // A failed open must also release the worker.
        for _ in 0..2 {
            assert_eq!(
                queue.extract(&other, &input, &output).unwrap_err().kind(),
                ErrorKind::NotFound
            );
        }
    }
}
