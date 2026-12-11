//! Materialize only a completely validated, self-contained PCM composition.
//! Never use a stored label, path or locator as an extraction filename.
use super::*;

pub fn extract(path: &Path, output: &Path) -> Result<Edit> {
    let parent = destination(output)?;
    let (mut edit, media) = read::embedded(load(path)?)?;
    let bytes = media
        .iter()
        .map(|m| 44 + m.samples.len() as u64 + (m.samples.len() % 2) as u64)
        .sum();
    let stage = staging(&parent, bytes)?;
    for (i, (src, item)) in edit.sources.iter_mut().zip(media).enumerate() {
        let name = format!("{:04}.wav", i + 1);
        src.url = pcm::local_url(output.join(&name).to_str().ok_or_else(invalid)?)?;
        let wave = Wave {
            sample_rate: src.rate,
            channels: src.channels,
            bits: item.bits,
            frames: src.frames,
        };
        let wav = stage.path().join(name);
        wave.write(&wav, src, |file| file.write_all(&item.samples))?;
        let mut check_file = File::open(&wav)?;
        check_file.seek(SeekFrom::Start(44))?;
        let mut buffer = [0; 16384];
        for slice in item.samples.chunks(buffer.len()) {
            check_file.read_exact(&mut buffer[..slice.len()])?;
            check(slice == &buffer[..slice.len()])?;
        }
    }
    edit.validate()?;
    publish(stage, output, &parent)?;
    Ok(edit)
}
