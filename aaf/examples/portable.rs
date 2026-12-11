//! Test-only bridge to the same queue used by desktop Delivery.
use crispaudio_aaf::package::portable::{Documents, Queue};
use serde::Deserialize;
use std::{io, path::PathBuf};

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Request {
    Collect {
        documents: Documents,
        selected: Vec<String>,
        output: PathBuf,
    },
    Relink {
        root: PathBuf,
        output: PathBuf,
    },
}

fn main() -> io::Result<()> {
    let queue = Queue::default();
    let id = uuid::Uuid::new_v4().to_string();
    let review = match serde_json::from_reader(io::stdin())? {
        Request::Collect {
            documents,
            selected,
            output,
        } => queue.collect(id, documents, selected, output)?,
        Request::Relink { root, output } => queue.relink(id, root, output)?,
    };
    let review = serde_json::to_value(review)?;
    if std::env::args().nth(1).as_deref() != Some("--preview") {
        queue.export(review["token"].as_str().unwrap())?;
    }
    serde_json::to_writer(io::stdout(), &review)?;
    Ok(())
}
