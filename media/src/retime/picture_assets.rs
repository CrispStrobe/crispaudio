//! Durable, application-owned OTIO picture copies. A project can point at
//! an existing copy but cannot supply the expected digests or cache root.
use super::{derive, Settings};
use crate::{jobs, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub path: String,
    pub settings: Settings,
    pub camera_duration: f64,
    pub source_start: Option<f64>,
    pub source_drop_frame: Option<bool>,
    pub reel: Option<String>,
}

const CHANGED: &str = "OTIO picture or original changed";

fn check_cancel() -> Result<()> {
    if jobs::cancelled() {
        return Err("Operation cancelled".into());
    }
    Ok(())
}

type Stamp = (u64, SystemTime);

fn stamp(path: &Path) -> Result<Stamp> {
    let info = fs::metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || info.len() == 0 {
        return Err(CHANGED.into());
    }
    Ok((info.len(), info.modified().map_err(|e| e.to_string())?))
}

// Metadata only detects concurrent edits. Never use it instead of reading
// the bytes, even when the file size and timestamp still match.
fn digest(path: &Path) -> Result<[u8; 32]> {
    let before = stamp(path)?;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    let mut remaining = before.0;
    while remaining != 0 {
        check_cancel()?;
        let n = remaining.min(buffer.len() as u64) as usize;
        file.read_exact(&mut buffer[..n])
            .map_err(|e| e.to_string())?;
        hash.update(&buffer[..n]);
        remaining -= n as u64;
    }
    if stamp(path)? != before {
        return Err(CHANGED.into());
    }
    Ok(hash.finalize().into())
}

fn prefix(job: &Request) -> Result<String> {
    let json = serde_json::to_vec(job).map_err(|e| e.to_string())?;
    Ok(format!("otio-v3-{:x}-", Sha256::digest(json)))
}

fn name(prefix: &str, camera: &[u8; 32], copy: &Path) -> Result<String> {
    let hash = Sha256::new()
        .chain_update(camera)
        .chain_update(digest(copy)?);
    Ok(format!("{prefix}{:x}.mp4", hash.finalize()))
}

fn check_location(folder: &Path, path: &Path, prefix: &str) -> Result<()> {
    let valid = path
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|s| s.strip_prefix(prefix))
        .and_then(|s| s.strip_suffix(".mp4"))
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()));
    if !valid
        || path.parent() != Some(folder)
        || !fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
    {
        return Err(CHANGED.into());
    }
    Ok(())
}

fn publish(folder: &Path, prefix: &str, camera: &[u8; 32], stage: &Path) -> Result<PathBuf> {
    let output = folder.join(name(prefix, camera, stage)?);
    check_cancel()?;
    match fs::hard_link(stage, &output) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            check_location(folder, &output, prefix)?;
            if folder.join(name(prefix, camera, &output)?) != output {
                return Err(CHANGED.into());
            }
        }
        Err(e) => return Err(e.to_string()),
    }
    Ok(output)
}

/// With existing paths this is strictly read-only. Preflight the complete
/// batch before opening a camera. Hash each camera once per operation.
pub fn process(
    folder: &Path,
    requests: &[Request],
    existing: Option<&[String]>,
) -> Result<Vec<String>> {
    if requests.is_empty()
        || requests.len() > 64
        || existing.is_some_and(|p| p.len() != requests.len())
    {
        return Err("Invalid OTIO picture batch".into());
    }
    let mut spans = 0;
    let mut prefixes_checked = 0;
    let mut prefixes = Vec::new();
    for (index, job) in requests.iter().enumerate() {
        check_cancel()?;
        let s = &job.settings;
        s.validate()?;
        let (offset, input, output) = s.picture_window()?;
        // Charge repeated cuts even if an identical request can reuse a copy.
        spans += input.max(output);
        prefixes_checked += offset + input;
        if !s.otio_picture
            || spans > 14_400
            || prefixes_checked > 432_000
            || !Path::new(&job.path).is_absolute()
            || !job.camera_duration.is_finite()
            || job.camera_duration + 0.5e-6 < (offset + input) as f64 / s.frame_rate
            || job.source_start.is_some_and(|start| !start.is_finite())
        {
            return Err("Invalid OTIO picture request".into());
        }
        let key = prefix(job)?;
        if let Some(paths) = existing {
            check_location(folder, Path::new(&paths[index]), &key)?;
        }
        prefixes.push(key);
    }
    if existing.is_none() {
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    let mut cameras: HashMap<&Path, (Stamp, [u8; 32])> = HashMap::new();
    let mut copies = Vec::new();
    let mut results = Vec::new();
    let mut finished = HashMap::<String, PathBuf>::new();
    for (index, job) in requests.iter().enumerate() {
        check_cancel()?;
        let key = &prefixes[index];
        let path = Path::new(&job.path);
        if let std::collections::hash_map::Entry::Vacant(entry) = cameras.entry(path) {
            entry.insert((stamp(path)?, digest(path)?));
        }
        let (_, hash) = &cameras[path];
        let output = if let Some(paths) = existing {
            let copy = Path::new(&paths[index]);
            copies.push((copy, stamp(copy)?));
            if folder.join(name(key, hash, copy)?) != copy {
                return Err(CHANGED.into());
            }
            copy.to_owned()
        } else if let Some(saved) = finished.get(key) {
            saved.clone()
        } else {
            let temp = tempfile::tempdir_in(folder).map_err(|e| e.to_string())?;
            let stage = temp.path().join("picture.mp4");
            let input = fs::canonicalize(path).map_err(|e| e.to_string())?;
            derive(
                input.to_str().ok_or(CHANGED)?,
                stage.to_str().ok_or(CHANGED)?,
                &job.settings,
            )?;
            if cameras[path].0 != stamp(path)? {
                return Err(CHANGED.into());
            }
            let published = publish(folder, key, hash, &stage)?;
            finished.insert(key.clone(), published.clone());
            published
        };
        results.push(output.to_str().ok_or(CHANGED)?.to_owned());
    }
    // A long batch can outlive the first file's read. Recheck both
    // sides together, including copies verified before the last camera.
    for (path, before) in cameras.into_iter().map(|(p, (s, _))| (p, s)).chain(copies) {
        check_cancel()?;
        if stamp(path)? != before {
            return Err(CHANGED.into());
        }
    }
    check_cancel()?;
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(camera: &Path) -> Request {
        Request {
            path: camera.to_str().unwrap().to_owned(),
            settings: Settings {
                offset: 0.0,
                duration: 4.0 / 25.0,
                rate: 0.5,
                frame_rate: 25.0,
                reverse: false,
                preserve_pitch: false,
                semitones: 0.0,
                otio_picture: true,
                video: true,
                freeze_frames: None,
            },
            camera_duration: 1.0,
            source_start: Some(7200.0),
            source_drop_frame: None,
            reel: Some("A1".to_owned()),
        }
    }

    #[test]
    fn freeze_identity_binds_the_frame_count_and_effect() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let camera = root.join("camera.mov");
        let stage = root.join("stage.mp4");
        fs::write(&camera, b"camera").unwrap();
        fs::write(&stage, b"hold").unwrap();
        let mut job = request(&camera);
        job.settings.offset = 24.0 / 25.0;
        job.settings.duration = 1.0 / 25.0;
        job.settings.rate = 0.0;
        job.settings.freeze_frames = Some(4);
        let key = prefix(&job).unwrap();
        let copy = publish(root, &key, &digest(&camera).unwrap(), &stage).unwrap();
        let paths = vec![copy.to_str().unwrap().to_owned()];
        let check = |job: &Request| process(root, std::slice::from_ref(job), Some(&paths));
        assert_eq!(check(&job).unwrap(), paths);
        job.settings.freeze_frames = Some(5);
        assert!(check(&job).is_err());
        // A one-frame 0.25× cut has the same pixels but a different effect.
        job.settings.freeze_frames = None;
        job.settings.rate = 0.25;
        assert!(check(&job).is_err());
    }

    #[test]
    fn reverse_identity_binds_direction_even_for_the_same_single_frame() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let camera = root.join("camera.mov");
        let stage = root.join("stage.mp4");
        fs::write(&camera, b"camera").unwrap();
        fs::write(&stage, b"same frame").unwrap();
        let mut job = request(&camera);
        job.settings.offset = 24.0 / 25.0;
        job.settings.duration = 1.0 / 25.0;
        job.settings.rate = 0.25;
        job.settings.reverse = true;
        let key = prefix(&job).unwrap();
        let copy = publish(root, &key, &digest(&camera).unwrap(), &stage).unwrap();
        let paths = vec![copy.to_str().unwrap().to_owned()];
        let check = |job: &Request| process(root, std::slice::from_ref(job), Some(&paths));
        assert_eq!(check(&job).unwrap(), paths);
        job.settings.rate = 0.5;
        assert!(check(&job).is_err());
        job.settings.rate = 0.25;
        job.settings.reverse = false;
        assert!(check(&job).is_err());
        job.settings.reverse = true;
        job.settings.offset = 23.0 / 25.0;
        assert!(check(&job).is_err());
    }

    #[test]
    fn verify_against_both_files_even_at_the_same_size_and_mtime() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let camera = root.join("camera.mov");
        let stage = root.join("stage.mp4");
        let mut bytes = vec![1u8; 1024 * 1024 + 1];
        fs::write(&camera, &bytes).unwrap();
        fs::write(&stage, b"render").unwrap();
        let job = request(&camera);
        let key = prefix(&job).unwrap();
        let hash = digest(&camera).unwrap();
        let copy = publish(root, &key, &hash, &stage).unwrap();
        assert_eq!(publish(root, &key, &hash, &stage).unwrap(), copy);
        fs::remove_file(&stage).unwrap();
        let paths = vec![copy.to_str().unwrap().to_owned()];
        let check = |job: &Request| process(root, std::slice::from_ref(job), Some(&paths));
        assert_eq!(check(&job).unwrap(), paths);
        let (_, modified) = stamp(&camera).unwrap();
        *bytes.last_mut().unwrap() = 2;
        fs::write(&camera, &bytes).unwrap();
        File::options()
            .write(true)
            .open(&camera)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(check(&job).is_err());
        *bytes.last_mut().unwrap() = 1;
        fs::write(&camera, &bytes).unwrap();
        assert_eq!(check(&job).unwrap(), paths);
        let mut changed = job.clone();
        changed.source_start = Some(0.0);
        assert!(check(&changed).is_err());
        changed = job.clone();
        changed.settings.offset = 1.0 / 25.0;
        assert!(check(&changed).is_err());
        changed = job.clone();
        changed.reel = None;
        assert!(check(&changed).is_err());
        let moved = root.join("moved.avi");
        fs::copy(&camera, &moved).unwrap();
        assert!(check(&request(&moved)).is_err());
        let other = tempfile::tempdir().unwrap();
        assert!(process(other.path(), std::slice::from_ref(&job), Some(&paths)).is_err());
        fs::write(&copy, b"Render").unwrap();
        assert!(check(&job).is_err());
        fs::write(&stage, b"render").unwrap();
        assert!(publish(root, &key, &hash, &stage).is_err());
        assert_eq!(fs::read(&copy).unwrap(), b"Render");
        fs::remove_file(&copy).unwrap();
        assert!(check(&job).is_err());
        assert!(!copy.exists());
    }

    // The Linux media integration job installs FFmpeg before running cargo test.
    #[cfg(target_os = "linux")]
    #[test]
    fn reopen_silent_motion_freeze_and_reverse_copies_when_ffmpeg_is_installed() {
        use std::process::Command;
        if Command::new("ffmpeg").arg("-version").output().is_err() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let camera = temp.path().join("camera.avi");
        let root = temp.path().join("derived-media");
        assert!(Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=size=64x64:rate=25",
                "-frames:v",
                "7200",
                "-c:v",
                "ffv1"
            ])
            .arg(&camera)
            .status()
            .unwrap()
            .success());
        let mut job = request(&camera);
        job.camera_duration = 7200.0 / 25.0;
        job.settings.offset = 7196.0 / 25.0;
        let mut hold = job.clone();
        hold.settings.offset = 7199.0 / 25.0;
        hold.settings.duration = 1.0 / 25.0;
        hold.settings.rate = 0.0;
        hold.settings.freeze_frames = Some(8);
        let mut reverse = job.clone();
        reverse.settings.rate = 1.0;
        reverse.settings.reverse = true;
        let mut slow_reverse = reverse.clone();
        slow_reverse.settings.rate = 0.5;
        let mut fast_reverse = reverse.clone();
        fast_reverse.settings.rate = 2.0;
        let requests = [
            job.clone(),
            job,
            hold.clone(),
            hold,
            reverse.clone(),
            reverse,
            slow_reverse.clone(),
            slow_reverse,
            fast_reverse.clone(),
            fast_reverse,
        ];
        let paths = process(&root, &requests, None).unwrap();
        assert_eq!(paths[0], paths[1]);
        assert_eq!(paths[2], paths[3]);
        assert_eq!(paths[4], paths[5]);
        assert_eq!(paths[6], paths[7]);
        assert_eq!(paths[8], paths[9]);
        assert_ne!(paths[0], paths[2]);
        assert_ne!(paths[0], paths[4]);
        assert_ne!(paths[0], paths[6]);
        assert_ne!(paths[4], paths[6]);
        assert_ne!(paths[4], paths[8]);
        assert_ne!(paths[6], paths[8]);
        let reopened: Vec<Request> =
            serde_json::from_str(&serde_json::to_string(&requests).unwrap()).unwrap();
        assert_eq!(process(&root, &reopened, Some(&paths)).unwrap(), paths);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 5);
    }

    #[test]
    fn separate_camera_scan_and_cut_limits_before_io() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("derived-media");
        let mut job = request(&temp.path().join("input.mov"));
        job.camera_duration = 216_000.0 / 25.0;
        job.settings.offset = 215_996.0 / 25.0;
        let check = |jobs: &[Request]| {
            let error = process(&root, jobs, None).unwrap_err();
            assert_eq!(error, "Invalid OTIO picture request");
            assert!(!root.exists());
        };
        check(&[
            job.clone(),
            job.clone(),
            request(&temp.path().join("extra.mov")),
        ]);
        job.settings.offset = 0.0;
        job.settings.duration = 3600.0 / 25.0;
        job.settings.rate = 4.0;
        check(&vec![job; 5]);
    }

    #[test]
    fn reject_bad_batches_and_cancellation_before_creating_output() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("derived-media");
        let mut job = request(&temp.path().join("input.mov"));
        assert!(process(&root, &[], None).is_err());
        assert!(process(&root, std::slice::from_ref(&job), Some(&[])).is_err());
        assert!(process(&root, &vec![job.clone(); 65], None).is_err());
        let id = format!("cancel-otio-{}", std::process::id());
        let result = jobs::run(Some(id.clone()), || {
            assert!(jobs::cancel(&id));
            process(&root, std::slice::from_ref(&job), None)
        });
        assert_eq!(result.unwrap_err(), "Operation cancelled");
        job.settings.otio_picture = false;
        assert!(process(&root, std::slice::from_ref(&job), None).is_err());
        job.settings.otio_picture = true;
        let mut hold = job.clone();
        hold.settings.duration = 1.0 / 25.0;
        hold.settings.rate = 0.0;
        hold.settings.freeze_frames = Some(3600);
        let error = process(&root, &vec![hold; 5], None).unwrap_err();
        assert_eq!(error, "Invalid OTIO picture request");
        job.settings.duration = 900.0 / 25.0;
        job.settings.rate = 0.25;
        job.camera_duration = job.settings.duration;
        assert!(process(&root, &vec![job; 5], None).is_err());
        assert!(!root.exists());
    }
}
