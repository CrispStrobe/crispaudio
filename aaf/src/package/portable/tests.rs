use super::*;
use serde_json::{json, Value};

fn document(url: &str) -> Documents {
    let doc = json!({
        "OTIO_SCHEMA":"Timeline.1",
        "name":url, // literal label must not be rewritten
        "tracks":{"OTIO_SCHEMA":"Stack.1","children":[
            {"OTIO_SCHEMA":"Track.1","children":[
                {"OTIO_SCHEMA":"Clip.1","media_reference":{
                    "OTIO_SCHEMA":"ExternalReference.1","target_url":url
                }}
            ]}
        ]}
    });
    Documents {
        otio: Some(doc.to_string()),
        ..Default::default()
    }
}

struct Example {
    dir: tempfile::TempDir,
    path: PathBuf,
    output: PathBuf,
}

impl Example {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("interview (original) #2.MOV");
        fs::write(&path, vec![42; 512 * 1024 + 1]).unwrap();
        let output = dir.path().join("Übergabe #1");
        Self { dir, path, output }
    }

    fn collect(&self) -> Result<Collection> {
        Collection::collect(
            document(&local(&self.path)?),
            vec![self.path.to_str().unwrap().into()],
            self.output.clone(),
            &|| false,
        )
    }

    fn relink(&self) -> Result<Collection> {
        Collection::relink(self.output.clone(), self.output.join("New edits"), &|| {
            false
        })
    }

    fn export(&self) {
        let plan = self.collect().unwrap();
        plan.publish(plan.stage(|| false).unwrap()).unwrap();
    }
}

#[test]
fn checks_bytes_before_commit_and_preserves_labels() {
    let f = Example::new();
    f.export();
    let manifest = f.output.join(MANIFEST);
    let contents = fs::read_to_string(&manifest).unwrap();
    assert!(!contents.contains("interview"));
    assert!(!contents.contains("file:"));
    let doc: Value =
        serde_json::from_slice(&fs::read(f.output.join("edit.otio")).unwrap()).unwrap();
    assert_eq!(doc["name"], local(&f.path).unwrap());
    assert_eq!(
        doc["tracks"]["children"][0]["children"][0]["media_reference"]["target_url"],
        local(&f.output.join("media/0001.mov")).unwrap()
    );
    let plan = f.relink().unwrap();
    fs::write(f.output.join("media/0001.mov"), vec![24; 512 * 1024 + 1]).unwrap();
    assert!(plan.stage(|| false).is_err());
    assert!(!plan.summary.output.exists());
    assert!(f.relink().is_err());
}

#[test]
fn changed_original_aborts_and_review_cannot_be_replayed() {
    let f = Example::new();
    let queue = Queue::default();
    let request = uuid::Uuid::new_v4().to_string();
    let review = queue
        .collect(
            request.clone(),
            document(&local(&f.path).unwrap()),
            vec![f.path.to_str().unwrap().into()],
            f.output.clone(),
        )
        .unwrap();
    let json = serde_json::to_value(review).unwrap();
    let token = json["token"].as_str().unwrap();
    assert_ne!(token, request);
    assert!(queue.export(&request).is_err());
    fs::write(&f.path, b"changed").unwrap();
    let err = queue.export(token).unwrap_err();
    assert!(err.get_ref().unwrap().is::<SourceChanged>());
    assert!(queue.export(token).is_err());
    assert!(!f.output.exists());
}

#[test]
fn cancel_during_hash_and_copy_leaves_only_the_original() {
    let f = Example::new();
    let queue = Queue::default();
    let result = queue.prepare("request".into(), |cancelled| {
        assert!(!queue.cancel("different job"));
        assert!(queue.cancel("request"));
        Collection::collect(
            document(&local(&f.path)?),
            vec![f.path.to_str().unwrap().into()],
            f.output.clone(),
            cancelled,
        )
    });
    assert!(matches!(result,Err(e) if e.kind() == ErrorKind::Interrupted));
    let plan = f.collect().unwrap();
    let result = plan.stage(|| {
        f.dir.path().read_dir().unwrap().flatten().any(|e| {
            e.path()
                .join("media/0001.mov")
                .metadata()
                .is_ok_and(|m| m.len() > 0)
        })
    });
    assert_eq!(result.unwrap_err().kind(), ErrorKind::Interrupted);
    assert_eq!(f.dir.path().read_dir().unwrap().count(), 1);
    let stage = plan.stage(|| false).unwrap();
    fs::create_dir(&f.output).unwrap();
    assert!(plan.publish(stage).is_err());
    assert_eq!(f.output.read_dir().unwrap().count(), 0);
}

#[test]
fn only_generated_names_and_direct_children_are_accepted() {
    let f = Example::new();
    f.export();
    let path = f.output.join(MANIFEST);
    let original: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    for (kind, name) in [
        ("media", "../0001.mov"),
        ("media", "media/../0001.mov"),
        ("media", "media/0001.EXE"),
        ("media", "media/0001.mov:track"),
        ("media", "media\\0001.mov"),
        ("media", "/media/0001.mov"),
        ("documents", "../edit.otio"),
        ("documents", "edit.xml"),
    ] {
        let mut bad = original.clone();
        bad[kind][0]["path"] = name.into();
        fs::write(&path, bad.to_string()).unwrap();
        assert!(f.relink().is_err(), "{name}");
    }
    fs::write(&path, original.to_string()).unwrap();
    assert!(
        Collection::relink(f.output.clone(), f.dir.path().join("elsewhere"), &|| false).is_err()
    );
    assert!(f.relink().is_ok());
}

#[cfg(unix)]
#[test]
fn no_symbolic_links_for_media_directory_payload_document_or_manifest() {
    use std::os::unix::fs::symlink;
    let f = Example::new();
    f.export();
    for name in ["media", "media/0001.mov", "edit.otio", MANIFEST] {
        let from = f.output.join(name);
        let to = f.dir.path().join("outside");
        fs::rename(&from, &to).unwrap();
        symlink(&to, &from).unwrap();
        assert!(f.relink().is_err());
        fs::remove_file(&from).unwrap();
        fs::rename(&to, &from).unwrap();
    }
    assert!(f.relink().is_ok());
}

#[test]
fn windows_and_posix_locators_bind_only_to_the_declared_relative_media() {
    let f = Example::new();
    f.export();
    let file = f.output.join("edit.otio");
    let manifest = f.output.join(MANIFEST);
    let mut listing: Manifest = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    for (url, valid) in [
        ("file:///D:/Schnitt%20%231/media/0001.mov", true),
        ("file:///Volumes/Studio/media/0001.mov", true),
        ("file://remote/media/0001.mov", false),
        ("file:///tmp/media/0002.mov", false),
        ("file:///tmp/media/..%2F0001.mov", false),
    ] {
        let text = document(url).otio.unwrap();
        fs::write(&file, &text).unwrap();
        listing.documents[0] = member("edit.otio", text.as_bytes());
        fs::write(&manifest, serde_json::to_vec(&listing).unwrap()).unwrap();
        assert_eq!(f.relink().is_ok(), valid, "{url}");
    }
}

#[test]
fn extra_picked_sources_and_unresolved_or_indirect_references_are_rejected() {
    let f = Example::new();
    let extra = f.dir.path().join("other.mp4");
    fs::copy(&f.path, &extra).unwrap();
    let url = local(&f.path).unwrap();
    let selected = vec![f.path.to_str().unwrap().to_owned()];
    let mut both = selected.clone();
    both.push(extra.to_str().unwrap().into());
    assert!(Collection::collect(document(&url), both, f.output.clone(), &|| false).is_err());
    for xml in [
        format!("<fcpxml><media-rep kind=\"original-media\" src=\"{url}\"/><adjust-volume><param src=\"{url}\"/></adjust-volume></fcpxml>"),
        format!("<fcpxml><asset src=\"{url}\"/></fcpxml>"),
        format!("<!DOCTYPE fcpxml SYSTEM \"file:///tmp/x\"><fcpxml><media-rep kind=\"original-media\" src=\"{url}\"/></fcpxml>"),
        "<fcpxml><media-rep kind=\"original-media\" src=\"https://example.org/x\"/></fcpxml>".into(),
    ] {
        let mut docs = document(&url);
        docs.fcpxml = Some(xml);
        assert!(Collection::collect(docs,selected.clone(),f.output.clone(),&||false).is_err());
    }
    assert!(!f.output.exists());
}
