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
        "preview" | "package" => {
            let handles = args.next().ok_or("missing handle length")?.parse()?;
            let plan = crispaudio_aaf::package::preview(
                serde_json::from_reader(std::io::stdin())?,
                &args.collect::<Vec<_>>(),
                &path,
                handles,
            )?;
            let report = plan.report().clone();
            if command == "package" {
                plan.export()?;
            }
            serde_json::to_writer(std::io::stdout(), &report)?;
        }
        _ => return Err("expected read, write, preview or package".into()),
    }
    Ok(())
}
