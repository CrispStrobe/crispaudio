//! Materialize only a completely validated, self-contained PCM composition.
//! Never use a stored label, path or locator as an extraction filename.
use super::*;
use sha2::{Digest, Sha256};

#[derive(Debug, Serialize)]
struct PcmLink {
    frames: u64,
    bits: u32,
    codec: u8,
    sha256: String,
}

/// The editor verifies these against the selected WAVs before linking them.
/// Entries correspond to the validated source order, including file aliases.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedExtraction {
    #[serde(flatten)]
    edit: Edit,
    pcm_links: Vec<PcmLink>,
}

// Match src/lib/pcmPeaks.ts pcmIdentity, independent of host endianness and
// the extractor's transfer size. Only verified raw interleaved PCM bytes
// enter the two hash states. Never include a RIFF header or alignment pad.
#[derive(Default)]
struct PcmIdentity {
    block_bytes: usize,
    used: usize,
    block: Sha256,
    count: usize,
    group: Sha256,
}

impl PcmIdentity {
    fn new(stride: u32) -> Self {
        Self {
            block_bytes: 131_072 * stride as usize,
            ..Self::default()
        }
    }

    fn update(&mut self, mut bytes: &[u8]) {
        while !bytes.is_empty() {
            let n = bytes.len().min(self.block_bytes - self.used);
            self.block.update(&bytes[..n]);
            self.used += n;
            bytes = &bytes[n..];
            if self.used == self.block_bytes {
                self.end_block();
            }
        }
    }

    fn end_block(&mut self) {
        // Prefix the next run only when another block actually exists.
        // An exact multiple of 1024 has no extra final digest.
        if self.count == 1024 {
            let previous = self.group.finalize_reset();
            self.group.update(previous);
            self.count = 0;
        }
        self.group.update(self.block.finalize_reset());
        self.used = 0;
        self.count += 1;
    }

    fn finish(mut self) -> String {
        if self.used > 0 {
            self.end_block();
        }
        format!("{:x}", self.group.finalize())
    }
}

// Verify the *full* recording, including unused handles and both channels,
// before a single trimmed or split window is staged. Read complete frames.
pub(super) fn verify_original(
    input: &pcm::Pcm,
    expected: &str,
    cancelled: &impl Fn() -> bool,
) -> Result<()> {
    let mut file = input.open_unchanged().map_err(changed)?;
    file.seek(SeekFrom::Start(input.offset))?;
    let mut hash = PcmIdentity::new(input.stride.into());
    let mut block = vec![0; hash.block_bytes];
    let mut left = input.frames;
    while left > 0 {
        checkpoint(cancelled)?;
        let frames = left.min(131_072);
        let bytes = &mut block[..frames as usize * usize::from(input.stride)];
        file.read_exact(bytes).map_err(changed)?;
        hash.update(bytes);
        left -= frames;
    }
    input.verify(&file).map_err(changed)?;
    if hash.finish() != expected {
        return Err(identity_error());
    }
    Ok(())
}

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
    Ok(stage(path, output, false, cancelled)?.publish(output)?.edit)
}

/// Allow one desktop extraction at a time. Hold the queue lock across the
/// final cancellation check and atomic rename.
#[derive(Default)]
pub struct ExtractionQueue(queue::Jobs<()>);

impl ExtractionQueue {
    pub fn extract(&self, request_id: &str, path: &Path, output: &Path) -> Result<Edit> {
        Ok(self.run(request_id, path, output, false)?.edit)
    }

    pub fn extract_linked(
        &self,
        request_id: &str,
        path: &Path,
        output: &Path,
    ) -> Result<LinkedExtraction> {
        self.run(request_id, path, output, true)
    }

    fn run(
        &self,
        request_id: &str,
        path: &Path,
        output: &Path,
        linked: bool,
    ) -> Result<LinkedExtraction> {
        check(uuid::Uuid::parse_str(request_id).is_ok())?;
        self.0.reserve(request_id.into())?;
        let staged = stage(path, output, linked, || self.0.cancelled());
        self.0.commit(staged, |result| result.publish(output))
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        self.0.cancel(request_id)
    }
}

struct Staged {
    folder: tempfile::TempDir,
    parent: PathBuf,
    result: LinkedExtraction,
}

impl Staged {
    fn publish(self, output: &Path) -> Result<LinkedExtraction> {
        publish(self.folder, output, &self.parent)?;
        Ok(self.result)
    }
}

fn stage(path: &Path, output: &Path, linked: bool, cancelled: impl Fn() -> bool) -> Result<Staged> {
    checkpoint(&cancelled)?;
    let parent = destination(output)?;
    let file = File::open(path)?;
    let stamp = pcm::Stamp::read(&file)?;
    let mut db = storage::Storage::embedded(&file)?;
    let (mut edit, media) = read::embedded(&mut db)?;
    let bytes = media.iter().map(|m| Wave::file_size(m.size)).sum();
    let stage = staging(&parent, bytes)?;
    let mut pcm_links = vec![];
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
        check_file.seek(SeekFrom::Start(Wave::header_size(item.size)))?;
        let mut identity = linked.then(|| PcmIdentity::new(wave.stride()));
        transfer(&mut |data| {
            check_file.read_exact(&mut actual[..data.len()])?;
            check(data == &actual[..data.len()])?;
            if let Some(hash) = &mut identity {
                hash.update(data);
            }
            Ok(())
        })?;
        if let Some(hash) = identity {
            pcm_links.push(PcmLink {
                frames: wave.frames,
                bits: wave.bits,
                codec: 1,
                sha256: hash.finish(),
            });
        }
    }
    edit.validate()?;
    check(pcm::Stamp::read(&file)? == stamp)?;
    checkpoint(&cancelled)?;
    Ok(Staged {
        folder: stage,
        parent,
        result: LinkedExtraction { edit, pcm_links },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_chains_exact_groups_and_short_tails_across_partial_writes() {
        // Python hashlib vectors. Use four-byte blocks for run-boundary
        // coverage without hashing 2 GiB of test audio in every debug run.
        for (blocks, expected) in [
            (
                1023u32,
                "e6001cac50fa8cd0a97516f7426d5a29ba06f56d40b2485361f94f419573b1bc",
            ),
            (
                1024,
                "45853414d3942360f090b39205ab848779d13acbcd65fb1b008b2095a2880342",
            ),
            (
                1025,
                "476dff91e4eb529fba05c87379760c8809edfb8fe2c43b9504f56e9ae2317b18",
            ),
            (
                2048,
                "615d65bb6e2beaa57b507e93cb395f0a1e80faf1d9b5cf59a09737e27ac8726f",
            ),
            (
                2049,
                "503c40faff374555bed7a0042bd7cc090a44528a4bbb6bba932ab778afadb6c3",
            ),
        ] {
            let bytes: Vec<_> = (0..blocks).flat_map(u32::to_le_bytes).collect();
            let mut id = PcmIdentity {
                block_bytes: 4,
                ..PcmIdentity::default()
            };
            for part in bytes.chunks(11) {
                id.update(part);
            }
            assert_eq!(id.finish(), expected);
        }
    }

    #[test]
    fn linked_extraction_matches_raw_pcm_identities_in_source_order() {
        use serde_json::json;

        // Independent hashlib results on full 131072-frame pages. Include
        // an odd payload with RIFF padding, an exact block and two tails.
        let cases = [
            (
                1u64,
                1u32,
                24u32,
                "6b857062882b302cbaa78285420882c28e92715edb8af6ca01460d7fe74a5590",
            ),
            (
                131072,
                1,
                16,
                "aab7e7708429dc49a22d7425aa4bec52c7946458f84a8246ec1a20c3a095a629",
            ),
            (
                131073,
                2,
                24,
                "1777c062c37ae238b3751b7ae6baece285e6587255dde6f92a9a7a857de0d66c",
            ),
            (
                262149,
                2,
                32,
                "cce8b27ee8580aee6c05f27a08c7cbf8b5730f29280dcb02c418fed995aae8db",
            ),
        ];
        let sources: Vec<_> = cases
            .iter()
            .map(|&(frames, channels, _, _)| {
                json!({
                    "name":"Original", "url":"", "rate":48000, "channels":channels,
                    "frames":frames, "reel":"", "clock":null
                })
            })
            .collect();
        let clips: Vec<_> = (0..cases.len())
            .map(|i| {
                json!({
                    "source":i,"name":"Cut","start":i,"length":1,"offset":0
                })
            })
            .collect();
        let edit: Edit = serde_json::from_value(json!({
            "name":"Interview", "clock":null, "sources":sources,
            "tracks":[{"name":"Voice","rate":48000,"length":4,"clips":clips}]
        }))
        .unwrap();
        let root = tempfile::tempdir().unwrap();
        let input = root.path().join("embedded.aaf");
        let output = root.path().join("linked");
        write::embedded(&input, u64::MAX, &edit, &cases.map(|v| v.2), |i, stream| {
            let (frames, channels, bits, _) = cases[i];
            let size = frames * u64::from(channels * bits / 8);
            stream.write_all(&(0..size).map(|n| (17 * n + 1) as u8).collect::<Vec<_>>())
        })
        .unwrap();
        let queue = ExtractionQueue::default();
        let id = uuid::Uuid::new_v4().to_string();
        let result = queue.extract_linked(&id, &input, &output).unwrap();
        let mut json = serde_json::to_value(&result).unwrap();
        let links = json.as_object_mut().unwrap().remove("pcmLinks").unwrap();
        assert_eq!(links.as_array().unwrap().len(), cases.len());
        for (i, (frames, _, bits, sha256)) in cases.into_iter().enumerate() {
            assert_eq!(
                links[i],
                json!({"frames":frames, "codec":1, "bits":bits, "sha256":sha256})
            );
            assert!(json["sources"][i]["url"]
                .as_str()
                .unwrap()
                .ends_with(&format!("/{:04}.wav", i + 1)));
        }
        assert_eq!(json, serde_json::to_value(result.edit).unwrap());
        fs::remove_dir_all(&output).unwrap();
        let ordinary = queue.extract(&id, &input, &output).unwrap();
        assert_eq!(json, serde_json::to_value(ordinary).unwrap());
    }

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
            result: LinkedExtraction {
                edit: Edit {
                    name: String::new(),
                    clock: None,
                    tracks: vec![],
                    sources: vec![],
                },
                pcm_links: vec![],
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
