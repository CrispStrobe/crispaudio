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
        _ => return Err("expected read or write".into()),
    }
    Ok(())
}
