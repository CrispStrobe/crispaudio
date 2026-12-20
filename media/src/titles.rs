//! Lower-third templates: one parameterised composition, resolved to the
//! existing graphics primitives for both CLI and GUI.
use crate::{
    graphics::{GraphicClip, GraphicTrack, TitleStyle},
    video_edit::{Crop, PictureComposition, PictureKeyframe, VideoTrack},
    Result,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleTemplate {
    pub id: String,
    pub name: String,
    pub description: String,
    pub style: TitleStyle,
    pub default_duration: f64,
    pub default_motion: String,
    /// `text` (native text) or `image` (packaged band image + text).
    #[serde(default = "default_kind")]
    pub kind: String,
    /// Packaged band image (PNG with alpha); resolved to an absolute path.
    #[serde(default)]
    pub image: Option<String>,
    /// Optional reference MOV bundled with the package (not used for rendering).
    #[serde(default)]
    pub band: Option<String>,
    /// `lower-third` (standard lower-third anchor) or `center` (full-frame title card).
    #[serde(default = "default_layout")]
    pub layout: String,
}
fn default_kind() -> String {
    "text".into()
}
fn default_layout() -> String {
    "lower-third".into()
}

/// Per-instance overrides for a template's title style. Omitted fields keep the
/// template's values; the merged style is validated before rendering.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TitleStyleOverrides {
    #[serde(default)]
    pub font: Option<String>,
    #[serde(default)]
    pub size: Option<f64>,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub background_opacity: Option<f64>,
    #[serde(default)]
    pub box_width: Option<f64>,
    #[serde(default)]
    pub line_height: Option<f64>,
    #[serde(default)]
    pub slant: Option<f64>,
}
impl TitleStyleOverrides {
    fn apply(&self, style: &mut TitleStyle) {
        if let Some(value) = &self.font {
            style.font = value.clone();
        }
        if let Some(value) = self.size {
            style.size = value;
        }
        if let Some(value) = &self.align {
            style.align = value.clone();
        }
        if let Some(value) = &self.color {
            style.color = value.clone();
        }
        if let Some(value) = &self.background {
            style.background = value.clone();
        }
        if let Some(value) = self.background_opacity {
            style.background_opacity = value;
        }
        if let Some(value) = self.box_width {
            style.box_width = value;
        }
        if let Some(value) = self.line_height {
            style.line_height = value;
        }
        if let Some(value) = self.slant {
            style.slant = value;
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleInstance {
    pub template: String,
    pub name: String,
    pub role: String,
    pub start: f64,
    pub duration: f64,
    #[serde(default)]
    pub motion: Option<String>,
    #[serde(default)]
    pub style: Option<TitleStyleOverrides>,
    /// Optional horizontal/vertical placement override (frame fractions).
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
}

fn style(
    color: &str,
    background: &str,
    opacity: f64,
    slant: f64,
) -> TitleStyle {
    TitleStyle {
        font: "Arial".into(),
        size: 0.038,
        align: "left".into(),
        color: color.into(),
        background: background.into(),
        background_opacity: opacity,
        box_width: if slant > 0.0 { 0.68 } else { 0.62 },
        line_height: 1.25,
        slant,
    }
}

pub fn templates() -> Vec<TitleTemplate> {
    vec![
        TitleTemplate {
            id: "lower-third".into(),
            name: "Lower third".into(),
            description: "Dark box with white text".into(),
            style: style("#ffffff", "#111827", 0.92, 0.0),
            default_duration: 6.0,
            default_motion: "left-right".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "lower-third".into(),
        },
        TitleTemplate {
            id: "light".into(),
            name: "Light".into(),
            description: "Light box with dark text".into(),
            style: style("#111827", "#f4efe6", 0.94, 0.0),
            default_duration: 6.0,
            default_motion: "left-right".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "lower-third".into(),
        },
        TitleTemplate {
            id: "accent".into(),
            name: "Accent".into(),
            description: "High-contrast accent box".into(),
            style: style("#ffffff", "#0f6e5c", 0.94, 0.0),
            default_duration: 6.0,
            default_motion: "left-right".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "lower-third".into(),
        },
        TitleTemplate {
            id: "diagonal".into(),
            name: "Diagonal".into(),
            description: "Light box with a diagonal cut".into(),
            style: style("#111827", "#f4efe6", 0.96, 0.12),
            default_duration: 6.0,
            default_motion: "left-right".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "lower-third".into(),
        },
        TitleTemplate {
            id: "title-card".into(),
            name: "Title card".into(),
            description: "Centred full-frame title card with a dark teal panel".into(),
            style: TitleStyle {
                font: "Avenir Next".into(),
                size: 0.065,
                align: "center".into(),
                color: "#ffffff".into(),
                background: "#0b2b2b".into(),
                background_opacity: 0.94,
                box_width: 0.78,
                line_height: 1.3,
                slant: 0.0,
            },
            default_duration: 4.0,
            default_motion: "fade".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "center".into(),
        },
        TitleTemplate {
            id: "outro".into(),
            name: "Outro card".into(),
            description: "Centred closing card with accent colour".into(),
            style: TitleStyle {
                font: "Avenir Next".into(),
                size: 0.052,
                align: "center".into(),
                color: "#ffffff".into(),
                background: "#0f6e5c".into(),
                background_opacity: 0.94,
                box_width: 0.74,
                line_height: 1.3,
                slant: 0.0,
            },
            default_duration: 4.5,
            default_motion: "fade".into(),
            kind: "text".into(),
            image: None,
            band: None,
            layout: "center".into(),
        },
    ]
}

pub fn titles_root() -> PathBuf {
    if let Some(path) = std::env::var_os("CRISPAUDIO_TITLES_DIR").filter(|value| !value.is_empty()) {
        return PathBuf::from(path);
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join("Library/Application Support/CrispAudio/titles")
}

/// Installed `.crispatitle` packages, resolved to absolute asset paths.
pub fn installed_templates() -> Vec<TitleTemplate> {
    let root = titles_root();
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let folder = entry.path();
        let file = folder.join("template.json");
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let Ok(mut template) = serde_json::from_slice::<TitleTemplate>(&bytes) else {
            continue;
        };
        if template.id.trim().is_empty() {
            continue;
        }
        template.image = template.image.map(|path| {
            let path = PathBuf::from(path);
            if path.is_absolute() { path } else { folder.join(path) }
                .to_string_lossy()
                .into_owned()
        });
        template.band = template.band.map(|path| {
            let path = PathBuf::from(path);
            if path.is_absolute() { path } else { folder.join(path) }
                .to_string_lossy()
                .into_owned()
        });
        out.push(template);
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

pub fn all_templates() -> Vec<TitleTemplate> {
    let mut all = templates();
    for template in installed_templates() {
        if !all.iter().any(|existing| existing.id == template.id) {
            all.push(template);
        }
    }
    all
}

pub fn template(id: &str) -> Option<TitleTemplate> {
    all_templates().into_iter().find(|template| template.id == id)
}

fn copy_tree(source: &Path, target: &Path) -> Result<()> {
    std::fs::create_dir_all(target).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(source).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = target.join(entry.file_name());
        if from.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn csv_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                current.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => {
                fields.push(current.trim().to_string());
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    fields.push(current.trim().to_string());
    fields
}

/// Parse spreadsheet-friendly title instances.
///
/// Header columns are case-insensitive: `template,name,role,start,duration,motion`.
/// Quoted fields may contain commas; extra columns are ignored.
pub fn parse_csv(text: &str) -> Result<Vec<TitleInstance>> {
    let mut lines = text.lines().filter(|line| !line.trim().is_empty());
    let header = lines.next().ok_or("Title CSV is empty")?;
    let header = header.trim_start_matches('\u{feff}');
    let columns: Vec<String> = csv_fields(header)
        .into_iter()
        .map(|column| column.to_ascii_lowercase())
        .collect();
    let index = |name: &str| columns.iter().position(|column| column == name);
    let template = index("template").ok_or("Title CSV needs a template column")?;
    let name = index("name");
    let role = index("role");
    let start = index("start");
    let duration = index("duration");
    let motion = index("motion");
    let mut out = Vec::new();
    for (line_number, line) in lines.enumerate() {
        let fields = csv_fields(line);
        let get = |position: Option<usize>| {
            position
                .and_then(|position| fields.get(position))
                .map(String::as_str)
                .unwrap_or("")
        };
        let template = get(Some(template)).trim();
        if template.is_empty() {
            return Err(format!("Title CSV line {} has no template", line_number + 2).into());
        }
        let start_value = get(start).trim();
        let start_time = if start_value.is_empty() {
            0.0
        } else {
            start_value
                .parse::<f64>()
                .map_err(|_| format!("Title CSV line {} has an invalid start", line_number + 2))?
        };
        let duration_value = get(duration).trim();
        let duration_time = if duration_value.is_empty() {
            0.0
        } else {
            duration_value.parse::<f64>().map_err(|_| {
                format!("Title CSV line {} has an invalid duration", line_number + 2)
            })?
        };
        let motion = get(motion).trim();
        out.push(TitleInstance {
            template: template.into(),
            name: get(name).into(),
            role: get(role).into(),
            start: start_time,
            duration: duration_time,
            motion: (!motion.is_empty()).then(|| motion.into()),
            style: None,
            x: None,
            y: None,
        });
    }
    if out.is_empty() {
        return Err("Title CSV has no instances".into());
    }
    Ok(out)
}

/// Install a `.crispatitle` folder into the user template library.
pub fn install(input: &str) -> Result<String> {
    let folder = Path::new(input);
    let template: TitleTemplate = serde_json::from_slice(
        &std::fs::read(folder.join("template.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    if template.id.trim().is_empty() {
        return Err("Template id is required".into());
    }
    if template.kind == "image"
        && template
            .image
            .as_deref()
            .is_none_or(|image| !folder.join(image).is_file())
    {
        return Err("Image template is missing its band image".into());
    }
    let target = titles_root().join(&template.id);
    if target.exists() {
        return Err("Template already installed".into());
    }
    std::fs::create_dir_all(titles_root()).map_err(|e| e.to_string())?;
    copy_tree(folder, &target)?;
    Ok(target.to_string_lossy().into_owned())
}

fn keyframe(time: f64, x: f64, y: f64, opacity: f64, easing: Option<&str>) -> PictureKeyframe {
    PictureKeyframe {
        easing: easing.map(str::to_owned),
        time,
        x,
        y,
        scale: 1.0,
        rotation: 0.0,
        opacity,
    }
}

fn composition(
    motion: &str,
    duration: f64,
    layout: &str,
    x_override: Option<f64>,
    y_override: Option<f64>,
) -> Result<PictureComposition> {
    let (default_x, default_y) = match layout {
        "lower-third" => (-0.14, 0.33),
        "center" => (0.0, 0.0),
        _ => return Err("Unknown title layout".into()),
    };
    let base_x = x_override.unwrap_or(default_x);
    let base_y = y_override.unwrap_or(default_y);
    if !base_x.is_finite()
        || base_x.abs() > 2.0
        || !base_y.is_finite()
        || base_y.abs() > 2.0
    {
        return Err("Invalid title position".into());
    }
    let mut keyframes = Vec::new();
    let in_end = 0.8_f64.min(duration * 0.4);
    let out_start = (duration - 0.6).max(in_end);
    match motion {
        "left-right" | "right-left" => {
            let (from, to) = if motion == "left-right" {
                (-1.1, 1.1)
            } else {
                (1.1, -1.1)
            };
            keyframes = vec![
                keyframe(0.0, from, base_y, 1.0, Some("ease-out")),
                keyframe(in_end, base_x, base_y, 1.0, None),
                keyframe(out_start, base_x, base_y, 1.0, None),
                keyframe(duration, to, base_y, 1.0, Some("ease-in")),
            ];
        }
        "fade" => {
            keyframes = vec![
                keyframe(0.0, base_x, base_y, 0.0, Some("ease-out")),
                keyframe(in_end, base_x, base_y, 1.0, None),
                keyframe(out_start, base_x, base_y, 1.0, None),
                keyframe(duration, base_x, base_y, 0.0, Some("ease-in")),
            ];
        }
        "none" => {}
        _ => return Err("Unknown title motion".into()),
    }
    Ok(PictureComposition {
        x: base_x,
        y: base_y,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        crop: Crop {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        },
        fill_crop: false,
        keyframes,
        keyframe_offset: None,
    })
}

fn image_composition(motion: &str, duration: f64) -> Result<PictureComposition> {
    let in_end = 0.8_f64.min(duration * 0.4);
    let out_start = (duration - 0.6).max(in_end);
    let keyframes = match motion {
        "left-right" | "right-left" => {
            let (from, to) = if motion == "left-right" {
                (-1.1, 1.1)
            } else {
                (1.1, -1.1)
            };
            vec![
                keyframe(0.0, from, 0.0, 1.0, Some("ease-out")),
                keyframe(in_end, 0.0, 0.0, 1.0, None),
                keyframe(out_start, 0.0, 0.0, 1.0, None),
                keyframe(duration, to, 0.0, 1.0, Some("ease-in")),
            ]
        }
        "fade" => vec![
            keyframe(0.0, 0.0, 0.0, 0.0, Some("ease-out")),
            keyframe(in_end, 0.0, 0.0, 1.0, None),
            keyframe(out_start, 0.0, 0.0, 1.0, None),
            keyframe(duration, 0.0, 0.0, 0.0, Some("ease-in")),
        ],
        "none" => Vec::new(),
        _ => return Err("Unknown title motion".into()),
    };
    Ok(PictureComposition {
        x: 0.0,
        y: 0.0,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        crop: Crop {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        },
        fill_crop: false,
        keyframes,
        keyframe_offset: None,
    })
}

fn text(instance: &TitleInstance) -> String {
    let name = instance.name.trim();
    let role = instance.role.trim();
    match (name.is_empty(), role.is_empty()) {
        (true, true) => "Name\nFunktion".into(),
        (false, true) => name.into(),
        (true, false) => role.into(),
        (false, false) => format!("{name}\n{role}"),
    }
}

/// Resolve one instance to the existing title primitive.
pub fn render_clip(instance: &TitleInstance, id: &str) -> Result<GraphicClip> {
    let template = template(&instance.template)
        .ok_or_else(|| format!("Unknown title template {}", instance.template))?;
    if !instance.start.is_finite() || instance.start < 0.0 {
        return Err("Invalid title start".into());
    }
    let duration = if instance.duration.is_finite() && instance.duration > 0.0 {
        instance.duration
    } else {
        template.default_duration
    };
    let motion = instance
        .motion
        .as_deref()
        .filter(|motion| !motion.is_empty())
        .unwrap_or(&template.default_motion);
    let mut style = template.style.clone();
    if let Some(overrides) = &instance.style {
        overrides.apply(&mut style);
    }
    if !style.valid() {
        return Err("Invalid title style override".into());
    }
    Ok(GraphicClip {
        id: id.into(),
        kind: "title".into(),
        name: template.name.clone(),
        start_time: instance.start,
        duration,
        text: Some(text(instance)),
        path: None,
        style: Some(style),
        composition: composition(
            motion,
            duration,
            &template.layout,
            instance.x,
            instance.y,
        )?,
    })
}

/// Resolve one instance to a graphics track ready for `edit-video`.
pub fn render_track(instance: &TitleInstance) -> Result<GraphicTrack> {
    let template = template(&instance.template)
        .ok_or_else(|| format!("Unknown title template {}", instance.template))?;
    let duration = if instance.duration.is_finite() && instance.duration > 0.0 {
        instance.duration
    } else {
        template.default_duration
    };
    let motion = instance
        .motion
        .as_deref()
        .filter(|motion| !motion.is_empty())
        .unwrap_or(&template.default_motion);
    let mut clips = Vec::new();
    if template.kind == "image" {
        let image = template
            .image
            .as_deref()
            .ok_or("Image title template is missing its band image")?;
        clips.push(GraphicClip {
            id: "band-1".into(),
            kind: "image".into(),
            name: format!("{} band", template.name),
            start_time: instance.start,
            duration,
            text: None,
            path: Some(image.into()),
            style: None,
            composition: image_composition(motion, duration)?,
        });
    }
    clips.push(render_clip(instance, "title-1")?);
    Ok(GraphicTrack {
        track: VideoTrack {
            id: "titles".into(),
            name: "Titles".into(),
            visible: true,
            locked: false,
            ripple_enabled: true,
        },
        clips,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn instance(motion: &str) -> TitleInstance {
        TitleInstance {
            template: "diagonal".into(),
            name: "Tim Florian Siegmund".into(),
            role: "Referent · Islamberatung Baden-Württemberg".into(),
            start: 2.0,
            duration: 6.0,
            motion: Some(motion.into()),
            style: None,
            x: None,
            y: None,
        }
    }

    #[test]
    fn diagonal_template_resolves_with_motion() {
        let clip = render_clip(&instance("left-right"), "t").unwrap();
        assert_eq!(clip.style.as_ref().unwrap().slant, 0.12);
        let keys = &clip.composition.keyframes;
        assert_eq!(keys.len(), 4);
        assert!(keys[0].x < keys[1].x);
        assert!(keys[3].x > keys[2].x);
        assert_eq!(clip.text.as_deref(), Some("Tim Florian Siegmund\nReferent · Islamberatung Baden-Württemberg"));
    }

    #[test]
    fn full_frame_title_card_uses_center_layout_and_style_overrides() {
        let mut card = TitleInstance {
            template: "title-card".into(),
            name: "CrispOffice".into(),
            role: "Local-first office workspace".into(),
            start: 0.0,
            duration: 4.0,
            motion: Some("fade".into()),
            style: Some(TitleStyleOverrides {
                size: Some(0.09),
                background_opacity: Some(0.0),
                color: Some("#9fe3d6".into()),
                ..Default::default()
            }),
            x: Some(0.0),
            y: Some(-0.08),
        };
        let clip = render_clip(&card, "card").unwrap();
        let style = clip.style.as_ref().unwrap();
        assert_eq!(style.size, 0.09);
        assert_eq!(style.background_opacity, 0.0);
        assert_eq!(clip.composition.x, 0.0);
        assert_eq!(clip.composition.y, -0.08);
        assert_eq!(clip.composition.keyframes[0].y, -0.08);
        assert_eq!(clip.composition.keyframes[0].opacity, 0.0);
        card.style = Some(TitleStyleOverrides { size: Some(9.0), ..Default::default() });
        assert!(render_clip(&card, "card").is_err());
        card.style = None;
        card.x = Some(3.0);
        assert!(render_clip(&card, "card").is_err());
    }

    #[test]
    fn reverse_motion_and_fade_are_distinct() {
        let reverse = render_clip(&instance("right-left"), "t").unwrap();
        assert!(reverse.composition.keyframes[0].x > reverse.composition.keyframes[1].x);
        let fade = render_clip(&instance("fade"), "t").unwrap();
        assert_eq!(fade.composition.keyframes[0].opacity, 0.0);
        assert_eq!(fade.composition.keyframes[1].opacity, 1.0);
    }

    #[test]
    fn unknown_template_or_motion_is_an_error() {
        let mut bad = instance("left-right");
        bad.template = "nope".into();
        assert!(render_clip(&bad, "t").is_err());
        bad.template = "diagonal".into();
        bad.motion = Some("wobble".into());
        assert!(render_clip(&bad, "t").is_err());
    }

    #[test]
    fn csv_binds_quoted_title_instances() {
        let parsed = parse_csv(
            "template,name,role,start,duration,motion\n\
             lower-third,\"Siegmund, Tim\",Referent,2.5,6.52,left-right\n\
             minimal,,\"Sprecher:in\",8,4,fade\n",
        )
        .unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "Siegmund, Tim");
        assert_eq!(parsed[0].start, 2.5);
        assert_eq!(parsed[1].motion.as_deref(), Some("fade"));
        assert!(parse_csv("name,start\nA,1\n").is_err());
    }
}
