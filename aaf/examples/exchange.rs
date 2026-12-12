//! Test driver for cross-reader comparisons. Not a bundled CLI.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let command = args.next().ok_or("missing command")?;
    let path = std::path::PathBuf::from(args.next().ok_or("missing file")?);
    match command.as_str() {
        "read" => serde_json::to_writer(std::io::stdout(), &crispaudio_aaf::import(&path)?)?,
        "write" => crispaudio_aaf::export(
            serde_json::from_reader(std::io::stdin())?,
            &args.collect::<Vec<_>>(),
            &path,
        )?,
        "extract-linked" => {
            let output = std::path::PathBuf::from(args.next().ok_or("missing extraction folder")?);
            let result = crispaudio_aaf::package::ExtractionQueue::default().extract_linked(
                &uuid::Uuid::new_v4().to_string(),
                &path,
                &output,
            )?;
            serde_json::to_writer(std::io::stdout(), &result)?;
        }
        "extract" => {
            let output = std::path::PathBuf::from(args.next().ok_or("missing extraction folder")?);
            let edit = crispaudio_aaf::package::extract(&path, &output)?;
            serde_json::to_writer(std::io::stdout(), &edit)?;
        }
        "preview" | "package" | "embed" | "preview-embed" | "split-package" | "preview-split" => {
            let handles = args.next().ok_or("missing handle length")?.parse()?;
            let embedded = command.ends_with("embed");
            let channels = if embedded || command.contains("split") {
                let value = args.next().ok_or("missing channel mode")?;
                serde_json::from_value(serde_json::Value::String(value))?
            } else {
                Default::default()
            };
            let plan = crispaudio_aaf::package::preview_with(
                serde_json::from_reader(std::io::stdin())?,
                &args.collect::<Vec<_>>(),
                &path,
                handles,
                embedded,
                channels,
            )?;
            let report = plan.report().clone();
            if !command.starts_with("preview") {
                plan.export()?;
            }
            serde_json::to_writer(std::io::stdout(), &report)?;
        }
        _ => return Err("unknown exchange command".into()),
    }
    Ok(())
}
