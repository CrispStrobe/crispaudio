//! Whole-original delivery. Only paths chosen in the native picker, or fixed
//! names under a chosen package root, ever reach the filesystem. Locators are
//! data. Relinking writes a fresh set of edits and leaves the package intact.
use super::*;
use queue::Delivery;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

mod documents;
pub use documents::Documents;
pub(super) use documents::{fcpxml, otio};
#[cfg(test)]
mod tests;

const PROFILE: &str = "crispaudio-portable-1";
const MANIFEST: &str = "manifest.json";
const TEXT_LIMIT: u64 = 8 << 20;
const MANIFEST_LIMIT: u64 = 256 << 10;
const MAX_TOTAL: u64 = (1 << 53) - 1;
const EXTENSIONS: &[&str] = &[
    "wav", "wave", "aif", "aiff", "aifc", "mp3", "flac", "m4a", "m4b", "mp4", "m4v", "mov", "webm",
    "avi", "mkv", "mxf", "mpeg", "mpg", "mts", "m2ts", "ts", "wmv", "wma", "aac", "ogg", "oga",
    "ogv", "opus", "caf", "bwf", "rf64", "ac3", "3gp",
];

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
struct Member {
    path: String,
    bytes: u64,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    profile: String,
    media: Vec<Member>,
    documents: Vec<Member>,
}

#[derive(Serialize, Clone)]
pub struct Summary {
    output: PathBuf,
    media: Vec<Member>,
    bytes: u64,
    documents: Vec<String>,
}

pub type Queue = queue::Jobs<Collection>;
pub type Review = queue::Receipt<Summary>;

struct Input {
    path: PathBuf,
    stamp: pcm::Stamp,
    // Index in the deduplicated media table, or None for a package document.
    media: Option<usize>,
}

pub struct Collection {
    summary: Summary,
    inputs: Vec<Input>,
    parent: PathBuf,
    relink: bool,
    files: Vec<(Member, Vec<u8>)>,
}

fn local(path: &Path) -> Result<String> {
    let url = pcm::local_url(path.to_str().ok_or_else(invalid)?)?;
    check(url.len() <= 8192)?;
    Ok(url)
}

fn media_path(index: usize, source: &Path) -> Result<String> {
    let ext = source
        .extension()
        .and_then(|x| x.to_str())
        .ok_or_else(invalid)?
        .to_ascii_lowercase();
    check(EXTENSIONS.contains(&ext.as_str()))?;
    Ok(format!("media/{:04}.{ext}", index + 1))
}

fn plain(path: &Path, directory: bool) -> Result<fs::Metadata> {
    let meta = path.symlink_metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        check(meta.file_attributes() & 0x400 == 0)?; // Also reject junctions.
    }
    check(if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    })?;
    Ok(meta)
}

fn open(path: &Path) -> Result<File> {
    plain(path, false)?;
    File::open(path)
}

impl Input {
    fn unchanged(&self) -> Result<File> {
        let f = open(&self.path)?;
        check(self.stamp == pcm::Stamp::read(&f)?)?;
        Ok(f)
    }
}

// Bound by the observed length, even for a file being appended to.
fn transfer(
    mut input: File,
    mut output: impl Write,
    cancelled: &dyn Fn() -> bool,
) -> Result<(u64, String)> {
    let bytes = input.metadata()?.len();
    check((1..=MAX_TOTAL).contains(&bytes))?;
    let mut buffer = vec![0; 256 << 10];
    let mut hash = Sha256::new();
    let mut remaining = bytes;
    while remaining > 0 {
        checkpoint(&cancelled)?;
        let n = remaining.min(buffer.len() as u64) as usize;
        input.read_exact(&mut buffer[..n])?;
        output.write_all(&buffer[..n])?;
        hash.update(&buffer[..n]);
        remaining -= n as u64;
    }
    check(input.metadata()?.len() == bytes)?;
    Ok((bytes, format!("{:x}", hash.finalize())))
}

pub(super) fn digest(path: &Path, cancelled: &dyn Fn() -> bool) -> Result<(u64, String)> {
    transfer(open(path)?, io::sink(), cancelled)
}

fn member(name: &str, bytes: &[u8]) -> Member {
    Member {
        path: name.to_owned(),
        bytes: bytes.len() as u64,
        sha256: format!("{:x}", Sha256::digest(bytes)),
    }
}

fn read_small(path: &Path, max: u64, inputs: &mut Vec<Input>) -> Result<Vec<u8>> {
    let f = open(path)?;
    let stamp = pcm::Stamp::read(&f)?;
    let len = f.metadata()?.len();
    check((1..=max).contains(&len))?;
    let mut bytes = vec![0; len as usize];
    (&f).read_exact(&mut bytes)?;
    check(pcm::Stamp::read(&f)? == stamp)?;
    inputs.push(Input {
        path: path.to_owned(),
        stamp,
        media: None,
    });
    Ok(bytes)
}

impl Queue {
    pub fn collect(
        &self,
        request: String,
        documents: Documents,
        selected: Vec<String>,
        output: PathBuf,
    ) -> Result<Review> {
        check(uuid::Uuid::parse_str(&request).is_ok())?;
        self.prepare(request, |cancelled| {
            Collection::collect(documents, selected, output, cancelled)
        })
    }

    pub fn relink(&self, request: String, root: PathBuf, output: PathBuf) -> Result<Review> {
        check(uuid::Uuid::parse_str(&request).is_ok())?;
        self.prepare(request, |cancelled| {
            Collection::relink(root, output, cancelled)
        })
    }
}

impl Collection {
    fn new(output: PathBuf, relink: bool) -> Result<Self> {
        let parent = destination(&output)?;
        local(&output)?;
        Ok(Self {
            parent,
            relink,
            inputs: vec![],
            files: vec![],
            summary: Summary {
                output,
                media: vec![],
                bytes: 0,
                documents: vec![],
            },
        })
    }

    fn input(&mut self, path: PathBuf, cancelled: &dyn Fn() -> bool) -> Result<usize> {
        let file = open(&path)?;
        let stamp = pcm::Stamp::read(&file)?;
        let (bytes, sha256) = transfer(file, io::sink(), cancelled)?;
        let media = &mut self.summary.media;
        let index = if let Some(i) = media
            .iter()
            .position(|m| m.bytes == bytes && m.sha256 == sha256)
        {
            i
        } else {
            let i = media.len();
            let name = media_path(i, &path)?;
            self.summary.bytes += bytes;
            check(self.summary.bytes <= MAX_TOTAL)?;
            media.push(Member {
                path: name,
                bytes,
                sha256,
            });
            i
        };
        let input = Input {
            path,
            stamp,
            media: Some(index),
        };
        input.unchanged().map_err(changed)?;
        self.inputs.push(input);
        Ok(index)
    }

    fn collect(
        documents: Documents,
        selected: Vec<String>,
        output: PathBuf,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Self> {
        let mut plan = Self::new(output, false)?;
        check((1..=512).contains(&selected.len()))?;
        let mut bindings = HashMap::new();
        for source in selected {
            let path = PathBuf::from(source);
            let key = local(&path)?;
            media_path(0, &path)?;
            check(!bindings.contains_key(&key))?;
            let i = plan.input(path, cancelled)?;
            bindings.insert(key, i);
        }
        plan.render(documents, bindings, cancelled)?;
        let manifest = Manifest {
            profile: PROFILE.into(),
            media: plan.summary.media.clone(),
            documents: plan.files.iter().map(|(m, _)| m.clone()).collect(),
        };
        let bytes = serde_json::to_vec_pretty(&manifest)?;
        check(bytes.len() as u64 <= MANIFEST_LIMIT)?;
        plan.files.push((member(MANIFEST, &bytes), bytes));
        Ok(plan)
    }

    fn relink(root: PathBuf, output: PathBuf, cancelled: &dyn Fn() -> bool) -> Result<Self> {
        check(output.parent() == Some(root.as_path()))?;
        plain(&root, true)?;
        plain(&root.join("media"), true)?;
        let mut plan = Self::new(output, true)?;
        let manifest: Manifest = serde_json::from_slice(&read_small(
            &root.join(MANIFEST),
            MANIFEST_LIMIT,
            &mut plan.inputs,
        )?)?;
        check(
            manifest.profile == PROFILE
                && (1..=512).contains(&manifest.media.len())
                && (1..=3).contains(&manifest.documents.len()),
        )?;
        let mut bindings = HashMap::new();
        for (i, entry) in manifest.media.iter().enumerate() {
            // Reconstruct the entire name before joining, including separators.
            let name = media_path(i, Path::new(&entry.path))?;
            check(name == entry.path)?;
            let index = plan.input(root.join(&name), cancelled)?;
            check(index == i && plan.summary.media[i] == *entry)?;
            bindings.insert(name, i);
        }
        let mut docs = Documents::default();
        for doc in manifest.documents {
            checkpoint(&cancelled)?;
            let max = match doc.path.as_str() {
                "edit.aaf" if docs.aaf.is_none() => 64 << 20,
                "edit.otio" if docs.otio.is_none() => TEXT_LIMIT,
                "edit.fcpxml" if docs.fcpxml.is_none() => TEXT_LIMIT,
                _ => return Err(invalid()),
            };
            let data = read_small(&root.join(&doc.path), max, &mut plan.inputs)?;
            check(member(&doc.path, &data) == doc)?;
            match doc.path.as_str() {
                "edit.aaf" => docs.aaf = Some(read::decode(data)?),
                "edit.otio" => docs.otio = Some(String::from_utf8(data).map_err(|_| invalid())?),
                _ => docs.fcpxml = Some(String::from_utf8(data).map_err(|_| invalid())?),
            }
        }
        plan.render(docs, bindings, cancelled)?;
        Ok(plan)
    }

    fn verify(&self) -> Result<()> {
        if self.relink {
            let root = self.summary.output.parent().ok_or_else(invalid)?;
            plain(root, true)?;
            plain(&root.join("media"), true)?;
            check(root.canonicalize()? == self.parent)?;
        }
        for input in &self.inputs {
            input.unchanged()?;
        }
        Ok(())
    }
}

impl Delivery for Collection {
    type Summary = Summary;
    fn summary(&self) -> &Summary {
        &self.summary
    }

    fn stage(&self, cancelled: impl Fn() -> bool) -> Result<tempfile::TempDir> {
        checkpoint(&cancelled)?;
        vacant(&self.summary.output)?;
        self.verify().map_err(changed)?;
        let edits: u64 = self.files.iter().map(|(m, _)| m.bytes).sum();
        let stage = staging(
            &self.parent,
            edits + if self.relink { 0 } else { self.summary.bytes },
        )?;
        if !self.relink {
            fs::create_dir(stage.path().join("media"))?;
        }
        let mut copied = HashSet::new();
        for input in &self.inputs {
            checkpoint(&cancelled)?;
            let Some(i) = input.media else {
                continue;
            };
            let media = &self.summary.media[i];
            let expected = (media.bytes, media.sha256.clone());
            let file = input.unchanged().map_err(changed)?;
            // Also verify aliases. A replaced duplicate must invalidate review.
            if self.relink || !copied.insert(i) {
                check(transfer(file, io::sink(), &cancelled)? == expected).map_err(changed)?;
            } else {
                let path = stage.path().join(&media.path);
                let mut output = File::create_new(&path)?;
                check(transfer(file, &mut output, &cancelled)? == expected).map_err(changed)?;
                output.sync_all()?;
                drop(output);
                check(digest(&path, &cancelled)? == expected)?;
            }
        }
        for (doc, bytes) in &self.files {
            checkpoint(&cancelled)?;
            let path = stage.path().join(&doc.path);
            let mut file = File::create_new(&path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            check(digest(&path, &cancelled)? == (doc.bytes, doc.sha256.clone()))?;
        }
        self.verify().map_err(changed)?;
        Ok(stage)
    }

    fn publish(&self, stage: tempfile::TempDir) -> Result<()> {
        publish(stage, &self.summary.output, &self.parent)
    }
}
