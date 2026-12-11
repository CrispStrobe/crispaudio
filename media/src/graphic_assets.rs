//! Convert title-card artwork (PNG/JPEG/TIFF/SVG/PDF/PPTX/PPT) to a still image
//! the native graphics renderer can decode. External helpers are optional; a
//! missing tool produces an explicit error rather than a silent fallback.
use crate::Result;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

fn run(command: &mut Command, what: &str) -> Result<()> {
    let output = crate::run_command(command)?;
    if !output.status.success() {
        return Err(format!(
            "{what} failed: {}",
            String::from_utf8_lossy(&output.stderr)
                .chars()
                .rev()
                .take(3000)
                .collect::<String>()
                .chars()
                .rev()
                .collect::<String>()
        ));
    }
    Ok(())
}

fn name(input: &Path) -> String {
    input
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "graphic".into())
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn unique(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let parent = path.parent().unwrap_or(Path::new("."));
    for index in 2..1000 {
        let candidate = parent.join(if ext.is_empty() {
            format!("{stem}-{index}")
        } else {
            format!("{stem}-{index}.{ext}")
        });
        if !candidate.exists() {
            return candidate;
        }
    }
    path
}

/// Returns the generated PNG files in page order. `all_pages` applies to PDF
/// and presentation inputs; `page` is 1-based otherwise.
pub fn prepare(
    input: &str,
    output_dir: &str,
    width: u32,
    height: u32,
    all_pages: bool,
    page: u32,
) -> Result<Vec<String>> {
    if !(16..=7680).contains(&width)
        || !(16..=7680).contains(&height)
        || width % 2 != 0
        || height % 2 != 0
    {
        return Err("Graphic dimensions must be even and between 16 and 7680".into());
    }
    let source = Path::new(input);
    if !source.is_file() {
        return Err(format!("Cannot open graphic input {input}"));
    }
    let directory = Path::new(output_dir);
    if !directory.is_dir() {
        return Err("Graphic output folder must already exist".into());
    }
    let ext = source
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let stem = name(source);
    if ["png", "jpg", "jpeg", "tif", "tiff", "webp"].contains(&ext.as_str()) {
        let output = unique(directory.join(format!("{stem}.png")));
        let mut command = Command::new(crate::tool("magick"));
        command.args([
            source.to_string_lossy().as_ref(),
            "-background",
            "none",
            "-resize",
            &format!("{width}x{height}"),
            "-gravity",
            "center",
            "-extent",
            &format!("{width}x{height}"),
            output.to_string_lossy().as_ref(),
        ]);
        run(&mut command, "ImageMagick")?;
        return Ok(vec![output.to_string_lossy().into_owned()]);
    }
    if ext == "svg" {
        let output = unique(directory.join(format!("{stem}.png")));
        let mut command = Command::new(crate::tool("rsvg-convert"));
        command.args([
            "-w",
            &width.to_string(),
            "-h",
            &height.to_string(),
            "--keep-aspect-ratio",
            "-o",
            output.to_string_lossy().as_ref(),
            source.to_string_lossy().as_ref(),
        ]);
        run(&mut command, "rsvg-convert")?;
        return Ok(vec![output.to_string_lossy().into_owned()]);
    }
    if !["pdf", "pptx", "ppt"].contains(&ext.as_str()) {
        return Err("Graphic input must be PNG, JPEG, TIFF, SVG, PDF, PPTX or PPT".into());
    }
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let pdf = if ext == "pdf" {
        source.to_path_buf()
    } else {
        let profile = folder.path().join("lo-profile");
        let mut command = Command::new(crate::tool("soffice"));
        command.args([
            "--headless",
            &format!("-env:UserInstallation=file://{}", profile.to_string_lossy()),
            "--convert-to",
            "pdf",
            "--outdir",
            folder.path().to_string_lossy().as_ref(),
            source.to_string_lossy().as_ref(),
        ]);
        run(&mut command, "LibreOffice")?;
        folder.path().join(format!("{stem}.pdf"))
    };
    if !pdf.is_file() {
        return Err("LibreOffice produced no PDF from the presentation".into());
    }
    let mut identify = Command::new(crate::tool("magick"));
    identify.args(["identify", pdf.to_string_lossy().as_ref()]);
    let count = crate::run_command(&mut identify)?
        .stdout
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .count();
    if count == 0 {
        return Err("The graphic PDF has no pages".into());
    }
    let pages: Vec<u32> = if all_pages {
        (1..=count as u32).collect()
    } else {
        if page < 1 || page as usize > count {
            return Err(format!("Page {page} is outside 1–{count}"));
        }
        vec![page]
    };
    let mut outputs = Vec::new();
    for index in pages {
        let output = unique(directory.join(format!("{stem}-{index:02}.png")));
        let mut command = Command::new(crate::tool("magick"));
        command.args([
            "-density",
            "150",
            &format!("{}[{}]", pdf.to_string_lossy(), index - 1),
            "-resize",
            &format!("{width}x{height}"),
            "-background",
            "white",
            "-gravity",
            "center",
            "-extent",
            &format!("{width}x{height}"),
            output.to_string_lossy().as_ref(),
        ]);
        run(&mut command, "ImageMagick")?;
        outputs.push(output.to_string_lossy().into_owned());
    }
    Ok(outputs)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_odd_or_tiny_dimensions_and_unknown_formats() {
        let folder = tempfile::tempdir().unwrap();
        let input = folder.path().join("card.txt");
        std::fs::write(&input, "x").unwrap();
        assert!(prepare(
            input.to_str().unwrap(),
            folder.path().to_str().unwrap(),
            1920,
            1200,
            false,
            1
        )
        .is_err());
        let png = folder.path().join("card.png");
        std::fs::write(&png, b"not a png").unwrap();
        assert!(prepare(
            png.to_str().unwrap(),
            folder.path().to_str().unwrap(),
            1919,
            1200,
            false,
            1
        )
        .is_err());
    }
}
