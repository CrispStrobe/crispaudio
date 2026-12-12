//! CLI project recipes. Preserve unknown metadata and never rewrite input media.
use crate::{run, strings, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
fn number(v: &Value, key: &str) -> Result<f64> {
    v[key]
        .as_f64()
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("Missing finite {key}"))
}
fn id() -> String {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    format!(
        "cli-{}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
        COUNT.fetch_add(1, Ordering::Relaxed)
    )
}
fn same_lane(a: &Value, b: &Value) -> bool {
    if a.get("trackId").is_some() || b.get("trackId").is_some() {
        a.get("trackId") == b.get("trackId")
    } else {
        a["videoTrackId"].as_str().unwrap_or("picture")
            == b["videoTrackId"].as_str().unwrap_or("picture")
    }
}
fn clips(project: &Value) -> Vec<Value> {
    let mut list: Vec<Value> = project["tracks"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|t| t["segments"].as_array().into_iter().flatten().cloned())
        .collect();
    if let Some(video) = project.get("video").filter(|v| !v.is_null()) {
        if let Some(clips) = video["clips"].as_array() {
            list.extend(clips.clone());
        } else {
            list.push(json!({"id":"source-video","startTime":0,"duration":video["duration"],"sourceOffset":0,"fadeIn":0,"fadeOut":0,"transition":"cut","transitionDuration":0}));
        }
    }
    list
}
pub(crate) fn timeline_duration(project: &Value) -> f64 {
    clips(project)
        .iter()
        .map(|c| c["startTime"].as_f64().unwrap_or(0.0) + c["duration"].as_f64().unwrap_or(0.0))
        .fold(project["minimumDuration"].as_f64().unwrap_or(0.0), f64::max)
        .max(crate::graphics::json_duration(&project["video"]))
}
fn mutate(project: &mut Value, mut edit: impl FnMut(&Value) -> Result<Vec<Value>>) -> Result<()> {
    if let Some(tracks) = project["tracks"].as_array_mut() {
        for track in tracks {
            let segments = track["segments"].as_array().ok_or("Missing segments")?;
            let mut out = Vec::new();
            for c in segments {
                out.extend(edit(c)?);
            }
            track["segments"] = json!(out);
        }
    }
    if project.get("video").is_some_and(|v| !v.is_null()) {
        let picture: Vec<Value> = clips(project)
            .into_iter()
            .filter(|c| c.get("trackId").is_none())
            .collect();
        let mut out = Vec::new();
        for c in picture {
            let mut pieces = edit(&c)?;
            for piece in &mut pieces {
                crate::range_edit::retain_picture_clock(&c, piece);
            }
            out.extend(pieces);
        }
        project["video"]["clips"] = json!(out);
        project["video"].as_object_mut().unwrap().remove("inPoint");
        project["video"].as_object_mut().unwrap().remove("outPoint");
    }
    Ok(())
}
fn bounds(doc: &Value, clip: &Value) -> Result<f64> {
    if clip.get("trackId").is_some() {
        doc["sources"]
            .as_array()
            .ok_or("Missing audio sources")?
            .iter()
            .find(|s| s["id"] == clip["sourceId"])
            .ok_or_else(|| "Missing audio source".to_string())
            .and_then(|s| number(s, "duration"))
    } else if let Some(source) = clip["sourceId"].as_str() {
        doc["project"]["video"]["sources"]
            .as_array()
            .ok_or("Missing video sources")?
            .iter()
            .find(|s| s["id"] == source)
            .ok_or_else(|| "Missing video source".to_string())
            .and_then(|s| number(s, "duration"))
    } else {
        number(&doc["project"]["video"], "duration")
    }
}
fn trim_fades(c: &mut Value) {
    let duration = c["duration"].as_f64().unwrap();
    for key in ["fadeInDuration", "fadeOutDuration", "fadeIn", "fadeOut"] {
        if let Some(value) = c[key].as_f64() {
            c[key] = json!(value.min(duration / 2.0));
        }
    }
}
/// Slide fixed source content between two abutting neighbours on every linked lane.
fn slide_edit(doc: &Value, op: &Value, selected: &HashSet<String>) -> Result<Value> {
    let all = clips(&doc["project"]);
    let middle: Vec<_> = all
        .iter()
        .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
        .collect();
    if middle.is_empty() {
        return Err("Select a middle clip".into());
    }
    let equal = |a: f64, b: f64| (a - b).abs() < 1e-6;
    let incoming = |c: &Value| -> f64 {
        if c.get("trackId").is_some() || c["transition"] == "cut" {
            0.0
        } else {
            c["transitionDuration"].as_f64().unwrap_or(0.0)
        }
    };
    let start = number(middle[0], "startTime")? + incoming(middle[0]);
    let end = number(middle[0], "startTime")? + number(middle[0], "duration")?;
    let picture = middle.iter().any(|c| c.get("trackId").is_none());
    let fps = doc["project"]["frameRate"].as_f64().unwrap_or(25.0);
    if picture
        && (!fps.is_finite()
            || fps <= 0.0
            || !equal(start, (start * fps).round() / fps)
            || !equal(end, (end * fps).round() / fps))
    {
        return Err("Slide picture edits require frame-aligned edges".into());
    }
    if picture {
        let p = &doc["project"]["video"];
        let pictures: Vec<_> = all
            .iter()
            .filter(|c| c.get("trackId").is_none())
            .cloned()
            .collect();
        let edit=serde_json::from_value(json!({"path":p["path"],"tracks":p.get("tracks").cloned().unwrap_or(json!([])),"width":p["width"],"height":p["height"],"sources":p.get("sources").cloned().unwrap_or(json!([])),"clips":pictures})).map_err(|e|e.to_string())?;
        crate::video_edit::validate(&edit, number(p, "duration")?)?;
    }
    let width = if picture { 1.0 / fps } else { 0.01 };
    let mut left_ids = HashSet::new();
    let mut right_ids = HashSet::new();
    let mut minimum = f64::NEG_INFINITY;
    let mut maximum = f64::INFINITY;
    for c in &middle {
        if !equal(number(c, "startTime")? + incoming(c), start)
            || !equal(number(c, "startTime")? + number(c, "duration")?, end)
        {
            return Err("Selected slide clips must share start and end".into());
        }
        let lane: Vec<_> = all.iter().filter(|n| same_lane(n, c)).collect();
        if middle.iter().filter(|n| same_lane(n, c)).count() != 1 {
            return Err("Slide needs one middle clip per lane".into());
        }
        let left: Vec<_> = lane
            .iter()
            .filter(|n| {
                n["id"] != c["id"]
                    && equal(
                        n["startTime"].as_f64().unwrap_or(f64::NAN)
                            + n["duration"].as_f64().unwrap_or(f64::NAN),
                        start,
                    )
            })
            .collect();
        let right: Vec<_> = lane
            .iter()
            .filter(|n| {
                n["id"] != c["id"]
                    && equal(
                        n["startTime"].as_f64().unwrap_or(f64::NAN) + incoming(n),
                        end,
                    )
            })
            .collect();
        if left.len() != 1 || right.len() != 1 {
            return Err("Slide needs two unambiguous adjacent neighbours".into());
        }
        let l = *left[0];
        let r = *right[0];
        for n in [*c, l, r] {
            let offset = number(n, "sourceOffset")?;
            let length = number(n, "duration")?;
            if number(n, "startTime")? < 0.0
                || offset < 0.0
                || length < width - 1e-6
                || offset + length > bounds(doc, n)? + 1e-6
            {
                return Err("Slide exceeds source handles".into());
            }
        }
        if lane.iter().any(|n| {
            n["id"] != c["id"]
                && n["id"] != l["id"]
                && n["id"] != r["id"]
                && n["startTime"].as_f64().unwrap_or(f64::NAN)
                    < r["startTime"].as_f64().unwrap() + r["duration"].as_f64().unwrap() - 1e-6
                && n["startTime"].as_f64().unwrap_or(f64::NAN)
                    + n["duration"].as_f64().unwrap_or(f64::NAN)
                    > l["startTime"].as_f64().unwrap() + 1e-6
        }) {
            return Err("Slide neighbours overlap other clips".into());
        }
        let head = incoming(c);
        let tail = incoming(r);
        if picture
            && [number(c, "startTime")?, number(r, "startTime")?]
                .iter()
                .any(|v| !equal(*v, (*v * fps).round() / fps))
        {
            return Err("Slide picture edits require frame-aligned overlap edges".into());
        }
        if number(c, "duration")? < head + tail + width - 1e-6 {
            return Err("Slide consumes the middle transition handles".into());
        }
        minimum = minimum
            .max(head + width - number(l, "duration")?)
            .max(-number(r, "sourceOffset")?);
        maximum = maximum
            .min(bounds(doc, l)? - number(l, "sourceOffset")? - number(l, "duration")?)
            .min(number(r, "duration")? - tail - width);
        left_ids.insert(l["id"].as_str().ok_or("Missing clip id")?.to_owned());
        right_ids.insert(r["id"].as_str().ok_or("Missing clip id")?.to_owned());
    }
    let affected: HashSet<_> = selected
        .iter()
        .chain(left_ids.iter())
        .chain(right_ids.iter())
        .cloned()
        .collect();
    if affected.len() != middle.len() * 3 {
        return Err("Slide selections overlap".into());
    }
    let links: HashSet<_> = all
        .iter()
        .filter(|c| affected.contains(c["id"].as_str().unwrap_or("")))
        .filter_map(|c| c["linkGroup"].as_str())
        .collect();
    let groups: HashSet<_> = all
        .iter()
        .filter(|c| affected.contains(c["id"].as_str().unwrap_or("")))
        .filter_map(|c| c["editGroup"]["id"].as_str())
        .collect();
    if all.iter().any(|c| {
        !affected.contains(c["id"].as_str().unwrap_or(""))
            && (c["linkGroup"].as_str().is_some_and(|g| links.contains(g))
                || (doc["project"]["groupEditingEnabled"] != false
                    && c["editGroup"]["id"]
                        .as_str()
                        .is_some_and(|g| groups.contains(g))))
    }) {
        return Err("Include every linked neighbour".into());
    }
    let raw = number(op, "seconds")?;
    let delta = if picture {
        ((start + raw) * fps).round() / fps - start
    } else {
        raw
    };
    if delta == 0.0 || delta < minimum - 1e-6 || delta > maximum + 1e-6 {
        return Err("Slide exceeds source handles or has zero movement".into());
    }
    let mut out = doc.clone();
    mutate(&mut out["project"], |c| {
        let mut n = c.clone();
        let key = c["id"].as_str().unwrap_or("");
        if selected.contains(key) {
            n["startTime"] = json!(number(c, "startTime")? + delta);
        } else if left_ids.contains(key) {
            n["duration"] = json!(number(c, "duration")? + delta);
        } else if right_ids.contains(key) {
            let start = number(c, "startTime")?;
            let duration = number(c, "duration")?;
            n["startTime"] = json!(start + delta);
            n["sourceOffset"] = json!(number(c, "sourceOffset")? + delta);
            n["duration"] = json!((start + duration) - (start + delta));
        }
        if left_ids.contains(key) || right_ids.contains(key) {
            let audio = c.get("trackId").is_some();
            let duration = number(&n, "duration")?;
            for key in if audio {
                ["fadeInDuration", "fadeOutDuration"]
            } else {
                ["fadeIn", "fadeOut"]
            } {
                if let Some(v) = n[key].as_f64() {
                    n[key] = json!(v.min(if audio { duration } else { duration / 2.0 }));
                }
            }
        }
        Ok(vec![n])
    })?;
    if picture {
        let p = &out["project"]["video"];
        let pictures: Vec<_> = clips(&out["project"])
            .into_iter()
            .filter(|c| c.get("trackId").is_none())
            .collect();
        let edit=serde_json::from_value(json!({"path":p["path"],"tracks":p.get("tracks").cloned().unwrap_or(json!([])),"width":p["width"],"height":p["height"],"sources":p.get("sources").cloned().unwrap_or(json!([])),"clips":pictures})).map_err(|e|e.to_string())?;
        crate::video_edit::validate(&edit, number(p, "duration")?)?;
    }
    Ok(out)
}
fn advanced_trim(doc: &Value, op: &Value, selected: &HashSet<String>) -> Result<Value> {
    let mut out = doc.clone();
    let operation = op["op"].as_str().unwrap();
    let all = clips(&doc["project"]);
    let left: Vec<&Value> = all
        .iter()
        .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
        .collect();
    if left.is_empty() {
        return Err("Select clips for a shared-edge trim".into());
    }
    let side = op["side"].as_str().unwrap_or("right");
    if !matches!(side, "left" | "right") {
        return Err("Invalid trim side".into());
    }
    let mut ordered_picture: Vec<_> = all.iter().filter(|c| c.get("trackId").is_none()).collect();
    ordered_picture.sort_by(|a, b| {
        crate::range_edit::picture_lane(a)
            .cmp(crate::range_edit::picture_lane(b))
            .then(
                a["startTime"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&b["startTime"].as_f64().unwrap_or(0.0)),
            )
    });
    let incoming = |c: &Value| -> f64 {
        if c.get("trackId").is_some() {
            return 0.0;
        }
        let index = ordered_picture
            .iter()
            .position(|p| p["id"] == c["id"])
            .unwrap_or(0);
        index
            .checked_sub(1)
            .filter(|i| same_lane(ordered_picture[*i], c))
            .map(|i| {
                (ordered_picture[i]["startTime"].as_f64().unwrap_or(0.0)
                    + ordered_picture[i]["duration"].as_f64().unwrap_or(0.0)
                    - c["startTime"].as_f64().unwrap_or(0.0))
                .max(0.0)
            })
            .unwrap_or(0.0)
    };
    let edge = number(left[0], "startTime")?
        + if side == "left" && operation != "roll" {
            if operation == "ripple-trim" {
                incoming(left[0])
            } else {
                0.0
            }
        } else {
            number(left[0], "duration")?
        };
    let equal = |a: f64, b: f64| (a - b).abs() < 1e-6;
    for c in &left {
        let end = number(c, "startTime")?
            + if side == "left" && operation != "roll" {
                if operation == "ripple-trim" {
                    incoming(c)
                } else {
                    0.0
                }
            } else {
                number(c, "duration")?
            };
        if !equal(edge, end) {
            return Err("Selected linked clips must share the edited edge".into());
        }
    }
    let fps = doc["project"]["frameRate"].as_f64().unwrap_or(25.0);
    if !fps.is_finite() || fps <= 0.0 {
        return Err("Invalid frame rate".into());
    }
    let picture = left.iter().any(|c| c.get("trackId").is_none())
        || (operation == "ripple-trim"
            && !doc["project"]["video"].is_null()
            && doc["project"]["video"]["rippleEnabled"] != false);
    if operation == "ripple-trim" && picture && !equal(edge, (edge * fps).round() / fps) {
        return Err("Ripple picture edits require a frame-aligned cut".into());
    }
    let raw = if operation == "trim-to-playhead" {
        number(op, "at")? - edge
    } else {
        number(op, "seconds")?
    };
    let delta = if picture {
        ((edge + raw) * fps).round() / fps - edge
    } else {
        raw
    };
    let mut right_ids = HashSet::new();
    if operation == "roll" {
        if picture {
            let p = &doc["project"]["video"];
            let pictures: Vec<_> = all
                .iter()
                .filter(|c| c.get("trackId").is_none())
                .cloned()
                .collect();
            let edit=serde_json::from_value(json!({"path":p["path"],"tracks":p.get("tracks").cloned().unwrap_or(json!([])),"width":p["width"],"height":p["height"],"sources":p.get("sources").cloned().unwrap_or(json!([])),"clips":pictures})).map_err(|e|e.to_string())?;
            crate::video_edit::validate(&edit, number(p, "duration")?)?;
        }
        for c in &left {
            let neighbours: Vec<_> = all
                .iter()
                .filter(|n| {
                    n["id"] != c["id"]
                        && same_lane(n, c)
                        && n["startTime"].as_f64().is_some_and(|v| {
                            equal(v, edge)
                                || (n.get("trackId").is_none()
                                    && v > c["startTime"].as_f64().unwrap_or(f64::NAN)
                                    && v < edge
                                    && v + n["duration"].as_f64().unwrap_or(f64::NAN) > edge
                                    && n["transition"] != "cut"
                                    && n["transitionDuration"]
                                        .as_f64()
                                        .is_some_and(|d| equal(d, edge - v)))
                        })
                })
                .collect();
            if neighbours.len() != 1 {
                return Err("Each left clip needs one adjacent right clip".into());
            }
            let n = neighbours[0];
            let id = n["id"].as_str().ok_or("Missing clip id")?;
            if selected.contains(id) {
                return Err("Left and right selections overlap".into());
            }
            right_ids.insert(id.to_owned());
            if picture {
                if !equal(edge, (edge * fps).round() / fps)
                    || (n.get("trackId").is_none()
                        && !equal(
                            number(n, "startTime")?,
                            (number(n, "startTime")? * fps).round() / fps,
                        ))
                {
                    return Err("Rolling picture edits require frame-aligned edges".into());
                }
                if n.get("trackId").is_none()
                    && equal(number(n, "startTime")?, edge)
                    && n["transition"] != "cut"
                {
                    return Err("Roll needs a cut or an existing picture overlap".into());
                }
            }
            let overlap = if n.get("trackId").is_none() {
                (edge - number(n, "startTime")?).max(0.0)
            } else {
                0.0
            };
            let width = if picture { 1.0 / fps } else { 0.01 };
            if number(c, "duration")? + delta < overlap + width - 1e-6
                || number(n, "duration")? - delta < overlap + width - 1e-6
            {
                return Err("Trim exceeds transition source handles".into());
            }
            for clip in [*c, n] {
                let offset = number(clip, "sourceOffset")?;
                let length = number(clip, "duration")?;
                if number(clip, "startTime")? < 0.0
                    || offset < 0.0
                    || length <= 0.0
                    || offset + length > bounds(doc, clip)? + 1e-6
                {
                    return Err("Trim exceeds source handles".into());
                }
            }
            if number(n, "duration")? - delta < 0.01 || number(n, "sourceOffset")? + delta < 0.0 {
                return Err("Trim exceeds source handles".into());
            }
        }
        let groups: HashSet<_> = all
            .iter()
            .filter(|c| right_ids.contains(c["id"].as_str().unwrap_or("")))
            .filter_map(|c| c["linkGroup"].as_str())
            .collect();
        let edit_groups: HashSet<_> = all
            .iter()
            .filter(|c| right_ids.contains(c["id"].as_str().unwrap_or("")))
            .filter_map(|c| c["editGroup"]["id"].as_str())
            .collect();
        if all.iter().any(|c| {
            (c["linkGroup"].as_str().is_some_and(|g| groups.contains(g))
                || (doc["project"]["groupEditingEnabled"] != false
                    && c["editGroup"]["id"]
                        .as_str()
                        .is_some_and(|g| edit_groups.contains(g))))
                && !right_ids.contains(c["id"].as_str().unwrap_or(""))
        }) {
            return Err("Include every linked right-hand clip".into());
        }
    }
    for c in &left {
        let source = bounds(doc, c)?;
        let length = number(c, "duration")?;
        let offset = number(c, "sourceOffset")?;
        if operation != "roll" && side == "left" {
            if (operation != "ripple-trim" && edge + delta < 0.0)
                || offset + delta < 0.0
                || length - delta < 0.01
            {
                return Err("Trim exceeds source handles".into());
            }
        } else if length + delta < 0.01 || offset + length + delta > source + 1e-6 {
            return Err("Trim exceeds source handles".into());
        }
    }
    if operation == "ripple-trim" {
        if delta == 0.0 {
            return Err("Choose a nonzero trim".into());
        }
        for c in &left {
            let excluded = if let Some(track) = c["trackId"].as_str() {
                doc["project"]["tracks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["id"] == track)
                    .is_some_and(|t| t["rippleEnabled"] == false)
            } else {
                doc["project"]["video"]["rippleEnabled"] == false
                    || doc["project"]["video"]["tracks"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|t| {
                            t["id"].as_str() == Some(crate::range_edit::picture_lane(c))
                                && t["rippleEnabled"] == false
                        })
            };
            if excluded {
                return Err("Selected lanes must participate in ripple edits".into());
            }
        }
        let shorten = if side == "left" {
            delta > 0.0
        } else {
            delta < 0.0
        };
        let range = if shorten {
            json!({"operation":"extract","start":edge.min(edge+delta),"end":edge.max(edge+delta)})
        } else {
            json!({"operation":"insert","start":edge,"end":edge+delta.abs()})
        };
        if let Some(pic) = left
            .iter()
            .find(|c| c.get("trackId").is_none())
            .filter(|_| {
                ordered_picture.iter().any(|c| {
                    c["transition"] != "cut"
                        && c["transitionDuration"].as_f64().unwrap_or(0.0) > 0.0
                })
            })
        {
            let p = &doc["project"]["video"];
            let edit=serde_json::from_value(json!({"path":p["path"],"tracks":p.get("tracks").cloned().unwrap_or(json!([])),"width":p["width"],"height":p["height"],"sources":p.get("sources").cloned().unwrap_or(json!([])),"clips":ordered_picture})).map_err(|e|e.to_string())?;
            crate::video_edit::validate(&edit, number(p, "duration")?)?;
            let index = ordered_picture
                .iter()
                .position(|c| c["id"] == pic["id"])
                .unwrap();
            let head = incoming(pic);
            let next = ordered_picture.get(index + 1);
            let tail = next
                .map(|c| {
                    (pic["startTime"].as_f64().unwrap() + pic["duration"].as_f64().unwrap()
                        - c["startTime"].as_f64().unwrap())
                    .max(0.0)
                })
                .unwrap_or(0.0);
            let mut edges = vec![
                number(pic, "startTime")?,
                number(pic, "startTime")? + number(pic, "duration")?,
                number(pic, "startTime")? + head,
            ];
            if tail > 0.0 {
                edges.push(number(next.unwrap(), "startTime")?);
            }
            if edges.iter().any(|t| !equal(*t, (*t * fps).round() / fps)) {
                return Err("Ripple transition trims need frame-aligned overlap edges".into());
            }
            if number(pic, "duration")? + if side == "left" { -delta } else { delta }
                < head + tail + 1.0 / fps - 1e-6
            {
                return Err("Trim consumes picture transition handles".into());
            }
            let mut trims = HashMap::new();
            for c in &left {
                let offset = number(c, "sourceOffset")?;
                let length = number(c, "duration")?;
                if number(c, "startTime")? < 0.0
                    || offset < 0.0
                    || offset + length > bounds(doc, c)? + 1e-6
                {
                    return Err("Trim exceeds source handles".into());
                }
                let mut trimmed = (*c).clone();
                trimmed["sourceOffset"] = json!(offset + if side == "left" { delta } else { 0.0 });
                let duration = length + if side == "left" { -delta } else { delta };
                trimmed["duration"] = json!(duration);
                let audio = c.get("trackId").is_some();
                for key in if audio {
                    ["fadeInDuration", "fadeOutDuration"]
                } else {
                    ["fadeIn", "fadeOut"]
                } {
                    if let Some(v) = trimmed[key].as_f64() {
                        trimmed[key] = json!(v.min(if audio { duration } else { duration / 2.0 }));
                    }
                }
                trims.insert(
                    c["id"].as_str().ok_or("Missing clip id")?.to_owned(),
                    trimmed,
                );
            }
            let shift = if side == "left" { -delta } else { delta };
            for c in &ordered_picture {
                if c["id"] == pic["id"] {
                    continue;
                }
                let mut trimmed = (*c).clone();
                if number(c, "startTime")? > number(pic, "startTime")? {
                    trimmed["startTime"] = json!(number(c, "startTime")? + shift);
                }
                trims.insert(
                    c["id"].as_str().ok_or("Missing clip id")?.to_owned(),
                    trimmed,
                );
            }
            out["project"] = crate::range_edit::apply_trim(&doc["project"], &range, &trims)?;
            if !shorten {
                if let Some(layout) = doc["project"].get("transcriptLayout") {
                    out["project"]["transcriptLayout"] = layout.clone();
                }
            }
            return Ok(out);
        }
        out["project"] = crate::range_edit::apply(&doc["project"], &range)?;
        if shorten {
            return Ok(out);
        }
    }
    mutate(&mut out["project"], |c| {
        let mut c = c.clone();
        let id = c["id"].as_str().unwrap_or("");
        if selected.contains(id) || right_ids.contains(id) {
            let start = number(&c, "startTime")?;
            let offset = number(&c, "sourceOffset")?;
            let length = number(&c, "duration")?;
            if operation == "roll" {
                if right_ids.contains(id) {
                    c["startTime"] = json!(start + delta);
                    c["sourceOffset"] = json!(offset + delta);
                    c["duration"] = json!((start + length) - (start + delta));
                } else {
                    c["duration"] = json!(length + delta);
                }
            } else if operation == "ripple-trim" {
                if side == "left" {
                    c["startTime"] = json!(start - delta.abs());
                    c["sourceOffset"] = json!(offset - delta.abs());
                }
                c["duration"] = json!(length + delta.abs());
            } else {
                if side == "left" {
                    c["startTime"] = json!(start + delta);
                    c["sourceOffset"] = json!(offset + delta);
                }
                c["duration"] = json!(length + if side == "left" { -delta } else { delta });
            }
            let duration = number(&c, "duration")?;
            let audio = c.get("trackId").is_some();
            for key in if audio {
                ["fadeInDuration", "fadeOutDuration"]
            } else {
                ["fadeIn", "fadeOut"]
            } {
                if let Some(v) = c[key].as_f64() {
                    c[key] = json!(v.min(if audio { duration } else { duration / 2.0 }));
                }
            }
        }
        Ok(vec![c])
    })?;
    if !out["project"]["video"].is_null() {
        let p = &out["project"]["video"];
        let pictures: Vec<_> = clips(&out["project"])
            .into_iter()
            .filter(|c| c.get("trackId").is_none())
            .collect();
        let edit=serde_json::from_value(json!({"path":p["path"],"tracks":p.get("tracks").cloned().unwrap_or(json!([])),"width":p["width"],"height":p["height"],"sources":p.get("sources").cloned().unwrap_or(json!([])),"clips":pictures})).map_err(|e|e.to_string())?;
        if !pictures.is_empty() {
            crate::video_edit::validate(&edit, number(p, "duration")?)?;
        }
    }
    Ok(out)
}
fn retime_project(doc: &Value, selected: &HashSet<String>, op: &Value) -> Result<Value> {
    let restore = op["restore"].as_bool().unwrap_or(false);
    let all = clips(&doc["project"]);
    let chosen: Vec<_> = all
        .iter()
        .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
        .collect();
    if chosen.is_empty() {
        return Err("Select clips to retime".into());
    }
    for c in &chosen {
        let locked = if let Some(track) = c["trackId"].as_str() {
            doc["project"]["tracks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["id"] == track && t["locked"] == true)
        } else {
            doc["project"]["video"]["locked"] == true
                || doc["project"]["video"]["tracks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|t| {
                        t["id"].as_str() == Some(crate::range_edit::picture_lane(c))
                            && t["locked"] == true
                    })
        };
        if locked {
            return Err("Unlock selected clips before retiming".into());
        }
    }
    let folder = if restore {
        None
    } else {
        let folder = std::path::Path::new(
            op["directory"]
                .as_str()
                .ok_or("Retime recipe needs a directory for derived media")?,
        );
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        Some(std::fs::canonicalize(folder).map_err(|e| e.to_string())?)
    };
    let mut replacements = HashMap::new();
    let mut audio_sources = Vec::new();
    let mut video_sources = Vec::new();
    for c in chosen {
        let audio = c.get("trackId").is_some();
        let mut original = if c["retime"].is_object() {
            c["retime"]["original"].clone()
        } else {
            json!({"sourceId":c["sourceId"],"offset":c["sourceOffset"],"duration":c["duration"]})
        };
        if c["retime"]["rate"].as_f64() == Some(0.0) {
            use crate::retime::{MAX_CAMERA_PREFIX, MAX_PICTURE_SPAN};
            // Every trim of a freeze points to the same complete camera frame.
            // Scaling by the fraction of the MP4 left would shift its start.
            let fps = c["sourceClock"]["sourceRate"]
                .as_f64()
                .or_else(|| doc["project"]["frameRate"].as_f64())
                .unwrap_or(25.0);
            let first = number(&original, "offset")? * fps;
            let count = number(&c["retime"], "renderDuration")? * fps;
            if audio
                || crate::retime::picture_rate(fps).is_none()
                || c["retime"]["reverse"] != false
                || c["retime"]["preservePitch"] != false
                || c["retime"]["semitones"].as_f64() != Some(0.0)
                || number(&original, "duration")? != 1.0 / fps
                || (first - first.round()).abs() > 1e-7
                || !(0.0..MAX_CAMERA_PREFIX as f64).contains(&first.round())
                || (count - count.round()).abs() > 1e-7
                || !(1.0..=MAX_PICTURE_SPAN as f64).contains(&count.round())
            {
                return Err("Invalid frozen picture source".into());
            }
        } else if c["retime"].is_object() {
            let rate = if let Some(render_duration) = c["retime"]["renderDuration"].as_f64() {
                number(&original, "duration")? / render_duration
            } else {
                number(&c["retime"], "rate")?
            };
            let offset = number(c, "sourceOffset")?;
            let duration = number(c, "duration")?;
            let local = if c["retime"]["reverse"] == true {
                number(&original, "duration")? - (offset + duration) * rate
            } else {
                offset * rate
            };
            original["offset"] = json!(number(&original, "offset")? + local);
            original["duration"] = json!(duration * rate);
        }
        let source = if audio {
            doc["sources"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|s| s["id"] == original["sourceId"])
        } else if original["sourceId"].is_string() {
            doc["project"]["video"]["sources"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|s| s["id"] == original["sourceId"])
        } else {
            Some(&doc["project"]["video"])
        }
        .ok_or("Missing original retime source")?;
        let offset = number(&original, "offset")?;
        let duration = number(&original, "duration")?;
        if offset < 0.0 || duration <= 0.0 || offset + duration > number(source, "duration")? + 1e-6
        {
            return Err("Original retime interval exceeds source".into());
        }
        let settings = crate::retime::Settings {
            offset,
            duration,
            rate: op["rate"].as_f64().unwrap_or(1.0),
            reverse: op["reverse"].as_bool().unwrap_or(false),
            preserve_pitch: op["preservePitch"].as_bool().unwrap_or(true),
            semitones: op["semitones"].as_f64().unwrap_or(0.0),
            video: !audio,
            otio_picture: false,
            frame_rate: doc["project"]["frameRate"].as_f64().unwrap_or(25.0),
            freeze_frames: None,
        };
        settings.validate()?;
        let mut next = c.clone();
        let new_duration = if restore {
            duration
        } else {
            duration / settings.rate
        };
        let scale = new_duration / number(c, "duration")?;
        if restore {
            next["sourceId"] = original["sourceId"].clone();
            next["sourceOffset"] = json!(offset);
            next.as_object_mut().unwrap().remove("retime");
        } else {
            let id = id();
            let output = folder.as_ref().unwrap().join(format!(
                "retimed-{id}.{}",
                if audio { "wav" } else { "mp4" }
            ));
            crate::retime::derive(
                source["path"]
                    .as_str()
                    .ok_or("Retiming requires linked original media")?,
                &output.to_string_lossy(),
                &settings,
            )?;
            let derived = json!({"id":id,"name":"Retimed media","path":output.to_string_lossy(),"duration":new_duration,"sampleRate":48000,"channels":source["channels"].as_u64().unwrap_or(2)});
            if audio {
                audio_sources.push(derived);
            } else {
                video_sources.push(derived);
                original["path"] = source["path"].clone();
            }
            next["sourceId"] = json!(id);
            next["sourceOffset"] = json!(0);
            next["retime"] = json!({"original":original,"rate":settings.rate,"reverse":settings.reverse,"preservePitch":settings.preserve_pitch,"semitones":settings.semitones});
        }
        next["duration"] = json!(new_duration);
        for key in if audio {
            ["fadeInDuration", "fadeOutDuration"]
        } else {
            ["fadeIn", "fadeOut"]
        } {
            if let Some(v) = c[key].as_f64() {
                next[key] = json!(v * scale);
            }
        }
        if audio {
            for effect in next["effects"].as_array_mut().into_iter().flatten() {
                for points in effect["automation"]
                    .as_object_mut()
                    .into_iter()
                    .flat_map(|m| m.values_mut())
                {
                    for point in points.as_array_mut().into_iter().flatten() {
                        point["time"] = json!(
                            number(c, "startTime")?
                                + (number(point, "time")? - number(c, "startTime")?) * scale
                        );
                    }
                }
            }
        } else {
            if let Some(v) = c["transitionDuration"].as_f64() {
                next["transitionDuration"] = json!(v * scale);
            }
            if next["composition"].is_object() {
                next["composition"]["keyframeOffset"] =
                    json!(c["composition"]["keyframeOffset"].as_f64().unwrap_or(0.0) * scale);
                for key in next["composition"]["keyframes"]
                    .as_array_mut()
                    .into_iter()
                    .flatten()
                {
                    key["time"] = json!(number(key, "time")? * scale);
                }
            }
        }
        replacements.insert(c["id"].as_str().unwrap().to_owned(), next);
    }
    let mut out = doc.clone();
    out["sources"]
        .as_array_mut()
        .ok_or("Missing sources")?
        .extend(audio_sources);
    if !video_sources.is_empty() {
        if !out["project"]["video"]["sources"].is_array() {
            out["project"]["video"]["sources"] = json!([]);
        }
        out["project"]["video"]["sources"]
            .as_array_mut()
            .unwrap()
            .extend(video_sources);
    }
    mutate(&mut out["project"], |c| {
        Ok(vec![replacements
            .get(c["id"].as_str().unwrap_or(""))
            .cloned()
            .unwrap_or_else(|| c.clone())])
    })?;
    Ok(out)
}

pub fn apply(doc: &Value, recipe: &Value) -> Result<Value> {
    if doc["format"] != "crispaudio-project" || !doc["project"]["tracks"].is_array() {
        return Err("Expected CrispAudio project".into());
    }
    let operations = recipe
        .as_array()
        .ok_or("Recipe must be an array of operations")?;
    let mut out = doc.clone();
    out["version"] = json!(doc["version"].as_u64().unwrap_or(3).max(3));
    for op in operations {
        let all = clips(&out["project"]);
        let requested: HashSet<&str> = op["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let mut selected: HashSet<String> = requested.iter().map(|v| v.to_string()).collect();
        loop {
            let old = selected.len();
            let links: HashSet<_> = all
                .iter()
                .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
                .filter_map(|c| c["linkGroup"].as_str())
                .collect();
            let groups: HashSet<_> = all
                .iter()
                .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
                .filter_map(|c| c["editGroup"]["id"].as_str())
                .collect();
            for c in &all {
                if c["linkGroup"].as_str().is_some_and(|g| links.contains(g))
                    || (op["op"] != "unlink"
                        && out["project"]["groupEditingEnabled"] != false
                        && c["editGroup"]["id"]
                            .as_str()
                            .is_some_and(|g| groups.contains(g)))
                {
                    if let Some(id) = c["id"].as_str() {
                        selected.insert(id.to_owned());
                    }
                }
            }
            if selected.len() == old {
                break;
            }
        }
        let chosen: Vec<&Value> = all
            .iter()
            .filter(|c| selected.contains(c["id"].as_str().unwrap_or("")))
            .collect();
        let operation = op["op"].as_str().ok_or("Missing operation")?;
        match operation {
            "retime" => {
                out = retime_project(&out, &selected, op)?;
            }
            "output-limiter" => {
                let enabled = op["enabled"]
                    .as_bool()
                    .ok_or("Invalid limiter enabled flag")?;
                let previous = &out["project"]["outputLimiter"];
                let read = |key: &str, default: f64| -> Result<f64> {
                    if op.get(key).is_some() {
                        number(op, key)
                    } else if previous.get(key).is_some() {
                        number(previous, key)
                    } else {
                        Ok(default)
                    }
                };
                let ceiling = read("ceiling", -1.0)?.clamp(-24.0, 0.0);
                let release = read("release", 0.1)?.clamp(0.01, 2.0);
                out["project"]["outputLimiter"] =
                    json!({"enabled":enabled,"ceiling":ceiling,"release":release});
            }
            "edit-group" | "ungroup" => {
                if chosen.is_empty() {
                    return Err("Select clips for an edit group".into());
                }
                let name = op["name"].as_str().unwrap_or("").trim();
                if operation == "edit-group" && (name.is_empty() || name.chars().count() > 120) {
                    return Err("Group name needs 1–120 characters".into());
                }
                let group = json!({"id":id(),"name":name});
                mutate(&mut out["project"], |c| {
                    let mut c = c.clone();
                    if selected.contains(c["id"].as_str().unwrap_or("")) {
                        if operation == "ungroup" {
                            c.as_object_mut().unwrap().remove("editGroup");
                        } else {
                            c["editGroup"] = group.clone();
                        }
                    }
                    Ok(vec![c])
                })?;
            }
            "group-editing" => {
                out["project"]["groupEditingEnabled"] =
                    json!(op["enabled"].as_bool().ok_or("Missing grouping state")?);
            }

            "slide" => {
                out = slide_edit(&out, op, &selected)?;
            }
            "roll" | "ripple-trim" | "trim-to-playhead" => {
                out = advanced_trim(&out, op, &selected)?;
            }
            "keep-words" => {
                let ids = op["wordIds"]
                    .as_array()
                    .ok_or("Missing wordIds")?
                    .iter()
                    .map(|id| id.as_str().map(str::to_owned).ok_or("Invalid wordId"))
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out["project"] = crate::spoken_edit::keep_words(&out["project"], &ids)?;
            }
            "delete-word" => {
                out["project"] = crate::spoken_edit::delete_word(
                    &out["project"],
                    op["wordId"].as_str().ok_or("Missing wordId")?,
                )?;
            }
            "range-edit" => {
                out["project"] = crate::range_edit::apply(&out["project"], op)?;
            }
            "color" | "orientation" | "composition" => {
                let settings = op
                    .get("settings")
                    .ok_or("Missing colour settings; use null to reset")?;
                if !settings.is_null() {
                    let valid = if operation == "composition" {
                        serde_json::from_value::<crate::video_edit::PictureComposition>(
                            settings.clone(),
                        )
                        .map_err(|e| e.to_string())?
                        .valid()
                    } else if operation == "color" {
                        serde_json::from_value::<crate::video_edit::VideoColor>(settings.clone())
                            .map_err(|e| e.to_string())?
                            .valid()
                    } else {
                        serde_json::from_value::<crate::video_edit::VideoTransform>(
                            settings.clone(),
                        )
                        .map_err(|e| e.to_string())?
                        .valid()
                    };
                    if !valid {
                        return Err("Invalid picture settings".into());
                    }
                }
                let mut pictures: Vec<Value> = all
                    .iter()
                    .filter(|c| c.get("trackId").is_none())
                    .cloned()
                    .collect();
                if !pictures
                    .iter()
                    .any(|c| requested.contains(c["id"].as_str().unwrap_or("")))
                {
                    return Err("No selected picture clips".into());
                }
                let field = if operation == "composition" {
                    "composition"
                } else if operation == "color" {
                    "colorCorrection"
                } else {
                    "transform"
                };
                for picture in &mut pictures {
                    if requested.contains(picture["id"].as_str().unwrap_or("")) {
                        if settings.is_null() {
                            picture.as_object_mut().unwrap().remove(field);
                        } else {
                            picture[field] = settings.clone();
                        }
                    }
                }
                out["project"]["video"]["clips"] = json!(pictures);
            }
            "move" | "slip" | "trim" => {
                if chosen.is_empty() {
                    return Err("No selected clips".into());
                }
                let side = op["side"].as_str().unwrap_or("right");
                if operation == "trim" && !matches!(side, "left" | "right") {
                    return Err("Invalid trim side".into());
                }
                let mut lower = f64::NEG_INFINITY;
                let mut upper = f64::INFINITY;
                for c in &chosen {
                    let start = number(c, "startTime")?;
                    let offset = number(c, "sourceOffset")?;
                    let duration = number(c, "duration")?;
                    if operation == "move" {
                        lower = lower.max(-start);
                    } else if operation == "slip" {
                        lower = lower.max(-offset);
                        upper = upper.min(bounds(&out, c)? - offset - duration);
                    } else if side == "left" {
                        lower = lower.max(-offset).max(-start);
                        upper = upper.min(duration - 0.01);
                    } else {
                        lower = lower.max(0.01 - duration);
                        upper = upper.min(bounds(&out, c)? - offset - duration);
                    }
                }
                let delta = number(op, "seconds")?.max(lower).min(upper);
                mutate(&mut out["project"], |c| {
                    let mut c = c.clone();
                    if selected.contains(c["id"].as_str().unwrap_or("")) {
                        if operation == "move" {
                            c["startTime"] = json!(number(&c, "startTime")? + delta);
                        } else if operation == "slip" {
                            c["sourceOffset"] = json!(number(&c, "sourceOffset")? + delta);
                        } else {
                            if side == "left" {
                                c["startTime"] = json!(number(&c, "startTime")? + delta);
                                c["sourceOffset"] = json!(number(&c, "sourceOffset")? + delta);
                            }
                            c["duration"] = json!(
                                number(&c, "duration")?
                                    + if side == "left" { -delta } else { delta }
                            );
                            trim_fades(&mut c);
                        }
                    }
                    Ok(vec![c])
                })?;
            }
            "link" | "unlink" => {
                let group = id();
                mutate(&mut out["project"], |c| {
                    let mut c = c.clone();
                    if (operation == "unlink" && selected.contains(c["id"].as_str().unwrap_or("")))
                        || (operation == "link"
                            && requested.contains(c["id"].as_str().unwrap_or("")))
                    {
                        if operation == "unlink" {
                            c.as_object_mut().unwrap().remove("linkGroup");
                        } else {
                            c["linkGroup"] = json!(group);
                        }
                    }
                    Ok(vec![c])
                })?;
            }
            "split" => {
                let time = number(op, "at")?;
                let mut right_groups = HashMap::new();
                mutate(&mut out["project"], |c| {
                    let start = number(c, "startTime")?;
                    let duration = number(c, "duration")?;
                    // As in the editor, one frame boundary can have two
                    // representations when adding durations in seconds.
                    if !selected.contains(c["id"].as_str().unwrap_or(""))
                        || time - start <= 1e-9
                        || start + duration - time <= 1e-9
                    {
                        return Ok(vec![c.clone()]);
                    }
                    let mut left = c.clone();
                    let mut right = c.clone();
                    left["duration"] = json!(time - start);
                    right["id"] = json!(id());
                    right["startTime"] = json!(time);
                    right["duration"] = json!(start + duration - time);
                    right["sourceOffset"] = json!(number(c, "sourceOffset")? + time - start);
                    if let Some(group) = c["linkGroup"].as_str() {
                        right["linkGroup"] =
                            json!(right_groups.entry(group.to_owned()).or_insert_with(id));
                    }
                    let audio = c.get("trackId").is_some();
                    left[if audio { "fadeOutDuration" } else { "fadeOut" }] = json!(0);
                    right[if audio { "fadeInDuration" } else { "fadeIn" }] = json!(0);
                    if !audio {
                        right["transition"] = json!("cut");
                        right["transitionDuration"] = json!(0);
                    }
                    trim_fades(&mut left);
                    trim_fades(&mut right);
                    Ok(vec![left, right])
                })?;
            }
            "ripple" => {
                let mut options = op.clone();
                options["operation"] = json!("extract");
                out["project"] = crate::range_edit::apply(&out["project"], &options)?;
            }
            "tighten-pauses" => {
                let project = &out["project"];
                let duration = timeline_duration(project);
                let pauses = op["pauses"]
                    .as_array()
                    .ok_or("Missing pauses")?
                    .iter()
                    .map(|p| {
                        let pair = (
                            p[0].as_f64().or(p["start"].as_f64()),
                            p[1].as_f64().or(p["end"].as_f64()),
                        );
                        match pair {
                            (Some(a), Some(b)) if b <= duration + 1e-6 => Ok((a, b)),
                            _ => Err("Invalid pause"),
                        }
                    })
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let picture = !project["video"].is_null();
                let fps = picture.then(|| project["frameRate"].as_f64().unwrap_or(25.0));
                let cuts = crate::crispasr::pause_cuts(&pauses, number(op, "keep")?, fps)?;
                let tracks: Vec<_> = project["tracks"]
                    .as_array()
                    .ok_or("Missing tracks")?
                    .iter()
                    .map(|t| t["id"].clone())
                    .collect();
                for &(start, end) in cuts.iter().rev() {
                    out["project"] = crate::range_edit::apply(
                        &out["project"],
                        &json!({"operation":"extract","start":start,"end":end,"trackIds":tracks,"includeVideo":picture,"retimeGlobal":true}),
                    )?;
                }
            }
            "beat-markers" => {
                let offset = op["offset"].as_f64().unwrap_or(0.0);
                let downbeats_only = op["downbeatsOnly"].as_bool().unwrap_or(true);
                let beats = op["beats"].as_array().ok_or("Missing beats")?;
                if !offset.is_finite() || offset < 0.0 || beats.len() > 100_000 {
                    return Err("Invalid beats".into());
                }
                if !out["project"]["markers"].is_array() {
                    out["project"]["markers"] = json!([]);
                }
                let markers = out["project"]["markers"].as_array_mut().unwrap();
                let (mut bar, mut beat) = (0, 0);
                let mut previous = f64::NEG_INFINITY;
                for b in beats {
                    let time = number(b, "time")? + offset;
                    if time < 0.0 || time <= previous {
                        return Err("Beats must be ordered and non-negative".into());
                    }
                    previous = time;
                    let downbeat = b["downbeat"].as_bool().unwrap_or(false);
                    beat += 1;
                    if downbeat {
                        bar += 1;
                        beat = 1;
                    }
                    if downbeats_only && !downbeat {
                        continue;
                    }
                    let name = if downbeat {
                        format!("Bar {bar}")
                    } else {
                        format!("Beat {bar}.{beat}")
                    };
                    markers.push(json!({"id":id(),"time":time,"name":name}));
                }
                if markers.len() > 5000 {
                    return Err("More than 5000 markers".into());
                }
            }
            "marker" => {
                let time = number(op, "at")?;
                if time < 0.0 {
                    return Err("Negative marker time".into());
                }
                if !out["project"]["markers"].is_array() {
                    out["project"]["markers"] = json!([]);
                }
                out["project"]["markers"].as_array_mut().unwrap().push(
                    json!({"id":id(),"time":time,"name":op["name"].as_str().unwrap_or("Marker")}),
                );
            }
            "paste-effect-automation" => {
                out["project"] = crate::effect_envelope::paste(&out["project"], op)?;
            }
            "paste-automation" => {
                out["project"] = crate::gain_envelope::paste(&out["project"], op)?;
            }
            "shape-automation" => {
                out["project"] = crate::automation_shape::apply(&out["project"], op)?;
            }
            "automation-pass" => {
                out["project"] = crate::automation_pass::apply(&out["project"], op)?;
            }
            "effect-automation" => {
                let parameter = match op["parameter"].as_str() {
                    Some("mix") => "mix",
                    Some("feedback") => "feedback",
                    Some("time") => "time",
                    Some("depth") => "depth",
                    Some("rate") => "rate",
                    _ => return Err("Unsupported effect parameter".into()),
                };
                let maximum = match parameter {
                    "rate" => 8.0,
                    "time" => 2.0,
                    "feedback" => 0.95,
                    _ => 1.0,
                };
                let track = out["project"]["tracks"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|t| t["id"] == op["trackId"])
                    .ok_or("Missing track")?;
                if track["locked"] == true {
                    return Err("Track is locked".into());
                }
                let index = op["effectIndex"].as_u64().ok_or("Missing effect index")? as usize;
                let effect = track["effects"]
                    .as_array_mut()
                    .and_then(|v| v.get_mut(index))
                    .ok_or("Missing effect")?;
                if !crate::effect_envelope::supports(effect, parameter) {
                    return Err("Unsupported effect parameter".into());
                }
                let mut points = op["points"].as_array().ok_or("Missing points")?.clone();
                for p in &points {
                    crate::automation_curve::validate(p)?;
                    if number(p, "time")? < 0.0 || !(0.0..=maximum).contains(&number(p, "value")?) {
                        return Err("Invalid effect automation".into());
                    }
                }
                points.sort_by(|a, b| {
                    a["time"]
                        .as_f64()
                        .unwrap()
                        .total_cmp(&b["time"].as_f64().unwrap())
                });
                points.reverse();
                points.dedup_by(|a, b| a["time"].as_f64() == b["time"].as_f64());
                points.reverse();
                if effect.get("automation").is_none() {
                    effect["automation"] = json!({});
                }
                if !effect["automation"].is_object() {
                    return Err("Invalid effect automation".into());
                }
                effect["automation"][parameter] = json!(points);
            }
            "automation" => {
                let pan = match op["parameter"].as_str() {
                    None | Some("gain") => false,
                    Some("pan") => true,
                    _ => return Err("Unknown automation parameter".into()),
                };
                let track = out["project"]["tracks"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|t| t["id"] == op["trackId"])
                    .ok_or("Missing track")?;
                let mut points = op["points"]
                    .as_array()
                    .ok_or("Missing automation points")?
                    .clone();
                for p in &points {
                    crate::automation_curve::validate(p)?;
                    if number(p, "time")? < 0.0
                        || if pan {
                            !(-1.0..=1.0).contains(&number(p, "value")?)
                        } else {
                            number(p, "value")? < 0.0
                        }
                    {
                        return Err("Invalid automation".into());
                    }
                }
                points.sort_by(|a, b| {
                    a["time"]
                        .as_f64()
                        .unwrap()
                        .total_cmp(&b["time"].as_f64().unwrap())
                });
                if track["locked"].as_bool().unwrap_or(false) {
                    return Err("Track is locked".into());
                }
                points.reverse();
                points.dedup_by(|a, b| a["time"].as_f64() == b["time"].as_f64());
                points.reverse();
                track[if pan { "panAutomation" } else { "automation" }] = json!(points);
            }
            _ => return Err(format!("Unknown recipe operation: {operation}")),
        }
    }
    if operations.iter().any(|op| {
        !matches!(
            op["op"].as_str(),
            Some(
                "color"
                    | "orientation"
                    | "automation"
                    | "paste-automation"
                    | "effect-automation"
                    | "automation-pass"
                    | "paste-effect-automation"
            )
        )
    }) {
        out["project"]["duration"] = json!(timeline_duration(&out["project"]));
    }
    for track in doc["project"]["tracks"].as_array().unwrap() {
        if track["locked"].as_bool() != Some(true) {
            continue;
        }
        let after = out["project"]["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == track["id"]);
        if after.is_none_or(|t| t["segments"] != track["segments"]) {
            return Err(format!(
                "Unlock track {} before editing its clips",
                track["name"].as_str().unwrap_or("")
            ));
        }
    }
    let picture = &doc["project"]["video"];
    if picture["locked"].as_bool() == Some(true)
        && (picture["clips"] != out["project"]["video"]["clips"]
            || picture["sources"] != out["project"]["video"]["sources"]
            || picture["path"] != out["project"]["video"]["path"])
    {
        return Err("Unlock the video track before editing its clips".into());
    }
    for track in picture["tracks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| t["locked"] == true)
    {
        let lane = |v: &Value| {
            v["videoTrackId"].as_str().unwrap_or("picture") == track["id"].as_str().unwrap_or("")
        };
        let before: Vec<_> = clips(&doc["project"]).into_iter().filter(&lane).collect();
        let after: Vec<_> = clips(&out["project"]).into_iter().filter(&lane).collect();
        if before != after {
            return Err("Unlock the picture track before editing its clips".into());
        }
    }
    Ok(out)
}
fn curve(progress: &str, kind: &str) -> String {
    match kind {
        "exponential" => format!("(exp(6*({progress}))-1)/(exp(6)-1)"),
        "scurve" => format!("({progress})*({progress})*(3-2*({progress}))"),
        _ => format!("({progress})"),
    }
}
fn envelope(
    time: &str,
    duration: f64,
    fade_in: f64,
    fade_out: f64,
    in_curve: &str,
    out_curve: &str,
) -> String {
    let a = if fade_in > 0.0 {
        curve(&format!("min(1,max(0,({time})/{fade_in}))"), in_curve)
    } else {
        "1".into()
    };
    let b = if fade_out > 0.0 {
        curve(
            &format!("min(1,max(0,({duration}-({time}))/{fade_out}))"),
            out_curve,
        )
    } else {
        "1".into()
    };
    format!("({a})*({b})")
}
fn automation(points: &Value, time: &str) -> Result<String> {
    let Some(points) = points.as_array().filter(|p| !p.is_empty()) else {
        return Ok("1".into());
    };
    let mut points = points.clone();
    points.sort_by(|a, b| {
        a["time"]
            .as_f64()
            .unwrap_or(0.0)
            .total_cmp(&b["time"].as_f64().unwrap_or(0.0))
    });
    for p in &points {
        crate::automation_curve::validate(p)?;
        if number(p, "time")? < 0.0 || number(p, "value")? < 0.0 {
            return Err("Invalid automation".into());
        }
    }
    points.reverse();
    points.dedup_by(|a, b| a["time"].as_f64() == b["time"].as_f64());
    points.reverse();
    let mut expr = number(points.last().unwrap(), "value")?.to_string();
    for i in (1..points.len()).rev() {
        let a = &points[i - 1];
        let b = &points[i];
        let at = number(a, "time")?;
        let bt = number(b, "time")?;
        let av = number(a, "value")?;
        let bv = number(b, "value")?;
        if bt > at {
            expr = if crate::automation_curve::step(a) {
                format!("if(lt({time},{bt}),{av},{expr})")
            } else {
                format!("if(lt({time},{bt}),{av}+({bv}-{av})*(({time})-{at})/({bt}-{at}),{expr})")
            };
        }
    }
    Ok(format!(
        "if(lte({time},{}),{},{expr})",
        number(&points[0], "time")?,
        number(&points[0], "value")?
    ))
}
/// Linked-media CLI mix. Unsupported DSP fails explicitly instead of producing
/// a plausible export with effects silently omitted.
pub fn render_audio(doc: &Value, output: &str) -> Result<()> {
    crate::audio_mix::reject_native_effects(doc)?;
    if std::path::Path::new(output).extension().is_some_and(|e| {
        ["aac", "m4a"]
            .iter()
            .any(|ext| e.to_string_lossy().eq_ignore_ascii_case(ext))
    }) {
        return crate::audio_encode::render_aac(doc, output, 192);
    }
    if std::path::Path::new(output)
        .extension()
        .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case("flac"))
    {
        return crate::audio_encode::render_flac(doc, output);
    }
    if !std::path::Path::new(output)
        .extension()
        .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case("wav"))
    {
        return Err(
            "CLI audio rendering exports WAV or native Mac FLAC/AAC; choose .wav, .flac, .aac or .m4a"
                .into(),
        );
    }
    let backend = crate::apple::Backend::configured()?;
    if backend != crate::apple::Backend::Ffmpeg {
        match crate::audio_mix::render(doc, output) {
            Ok(()) => return Ok(()),
            Err(error) if backend == crate::apple::Backend::Auto && !crate::jobs::cancelled() => {
                eprintln!("Native audio mix: {error}; using optional FFmpeg compatibility backend")
            }
            Err(error) => return Err(error),
        }
    }
    render_audio_ffmpeg(doc, output)
}
// Use the native mixer's 48 kHz clock and the same RIFF budget for
// FFmpeg's stereo float WAV. A delayed second input can leave amix
// without usable packet timestamps. Time-based trim and -t alone can
// then fail to stop an unlimited apad. Bound both filters by samples.
fn ffmpeg_mix_frames(duration: f64) -> Result<u32> {
    let frames = crate::audio_mix::frames(duration)?;
    if frames == 0 || u64::from(frames) * 8 + 128 > u64::from(u32::MAX) {
        return Err("Empty arrangement or output exceeds standard WAV size limits".into());
    }
    Ok(frames)
}

fn render_audio_ffmpeg(doc: &Value, output: &str) -> Result<()> {
    if doc["project"]["outputLimiter"]["enabled"] == true {
        return Err("Output limiter requires native or GUI mixing".into());
    }
    if doc.get("renderRange").is_some() {
        return Err(
            "Sample-bounded range mixing requires the native mixer; select --backend apple or auto"
                .into(),
        );
    }
    let project = &doc["project"];
    let duration = number(project, "duration")?;
    let frames = ffmpeg_mix_frames(duration)?;
    let tracks = project["tracks"].as_array().ok_or("Missing tracks")?;
    if project["masterEffects"]
        .as_array()
        .is_some_and(|e| e.iter().any(|e| e["enabled"] == true))
    {
        return Err("CLI cannot render master effects; render this project in the GUI".into());
    }
    let master_gain = project["masterVolume"].as_f64().unwrap_or(1.0);
    if !master_gain.is_finite() || master_gain < 0.0 {
        return Err("Invalid master volume".into());
    }
    let has_solo = tracks.iter().any(|t| t["solo"] == true);
    let mut nodes = Vec::new();
    let mut args = strings(&[
        "-v",
        "error",
        "-nostdin",
        "-n",
        "-filter_complex_threads",
        "1",
    ]);
    let mut input = 0;
    let mut buses = Vec::new();
    for track in tracks {
        if if has_solo {
            track["solo"] != true
        } else {
            track["muted"] == true
        } {
            continue;
        }
        if track["pan"].as_f64().unwrap_or(0.0) != 0.0
            || track["panAutomation"]
                .as_array()
                .is_some_and(|p| !p.is_empty())
        {
            return Err("CLI pan rendering is unsupported; use GUI export".into());
        }
        let segments = track["segments"].as_array().ok_or("Missing clips")?;
        let start = segments
            .iter()
            .filter_map(|c| c["startTime"].as_f64())
            .fold(f64::INFINITY, f64::min);
        let stop = segments
            .iter()
            .map(|c| c["startTime"].as_f64().unwrap_or(0.0) + c["duration"].as_f64().unwrap_or(0.0))
            .fold(0.0, f64::max);
        let mut labels = Vec::new();
        for c in segments {
            let source = doc["sources"]
                .as_array()
                .ok_or("Missing sources")?
                .iter()
                .find(|s| s["id"] == c["sourceId"])
                .ok_or("Missing audio source")?;
            let path = source["path"].as_str().ok_or(
                "CLI render requires linked audio files; save a linked project in the desktop app",
            )?;
            let length = number(c, "duration")?;
            let position = number(c, "startTime")?;
            if length <= 0.0 || position < 0.0 {
                return Err("Invalid clip timing".into());
            }
            args.extend(strings(&[
                "-threads",
                "1",
                "-ss",
                &number(c, "sourceOffset")?.to_string(),
                "-t",
                &length.to_string(),
                "-i",
                path,
            ]));
            let fades = envelope(
                "t",
                length,
                c["fadeInDuration"].as_f64().unwrap_or(0.0),
                c["fadeOutDuration"].as_f64().unwrap_or(0.0),
                c["fadeInCurve"].as_str().unwrap_or("linear"),
                c["fadeOutCurve"].as_str().unwrap_or("linear"),
            );
            let fx = effect_filters(&c["effects"])?;
            let gain = c["gain"].as_f64().unwrap_or(1.0);
            let factor = format!("({gain})*({fades})");
            let label = format!("clip{input}");
            nodes.push(format!("[{input}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS{fx},aeval=exprs='val(0)*({factor})|val(1)*({factor})',adelay={}S:all=1[{label}]",(position*48000.0).round() as u64));
            labels.push(format!("[{label}]"));
            input += 1;
        }
        if !labels.is_empty() {
            let label = format!("track{}", buses.len());
            let fades = envelope(
                &format!("t-{start}"),
                stop - start,
                track["fadeInDuration"].as_f64().unwrap_or(0.0),
                track["fadeOutDuration"].as_f64().unwrap_or(0.0),
                track["fadeInCurve"].as_str().unwrap_or("linear"),
                track["fadeOutCurve"].as_str().unwrap_or("linear"),
            );
            let gain = track["volume"].as_f64().unwrap_or(1.0);
            let automation = automation(&track["automation"], "t")?;
            let factor = format!("({fades})*({automation})");
            let fx = effect_filters(&track["effects"])?;
            nodes.push(format!("{}amix=inputs={}:normalize=0,asetpts=N/SR/TB,aeval=exprs='val(0)*({factor})|val(1)*({factor})'{fx},volume={gain}[{label}]",labels.join(""),labels.len()));
            buses.push(format!("[{label}]"));
        }
    }
    if buses.is_empty() {
        args.extend(strings(&[
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
        ]));
        nodes.push(format!(
            "[0:a]atrim=end_sample={frames},asetpts=N/SR/TB[out]"
        ));
    } else {
        nodes.push(format!(
            "{}amix=inputs={}:normalize=0,apad=whole_len={frames},atrim=end_sample={frames},asetpts=N/SR/TB,volume={}[out]",
            buses.join(""),
            buses.len(),
            master_gain
        ));
    }
    args.extend(strings(&[
        "-filter_complex",
        &nodes.join(";"),
        "-map",
        "[out]",
        "-t",
        &duration.to_string(),
        "-c:a",
        "pcm_f32le",
        output,
    ]));
    run("ffmpeg", &args)?;
    Ok(())
}
fn effect_filters(effects: &Value) -> Result<String> {
    let mut filters = String::new();
    for effect in effects
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["enabled"] == true)
    {
        let params = &effect["params"];
        match effect["type"].as_str().unwrap_or("") {
            "highpass" | "lowpass" => {
                let kind = effect["type"].as_str().unwrap();
                filters += &format!(
                    ",{kind}=f={}:t=q:w={}",
                    number(params, "freq")?,
                    number(params, "q")?
                );
            }
            // Web Audio's compressor and FFmpeg's have different detector behavior.
            _ => {
                return Err(
                    "CLI cannot match this effect exactly; render this project in the GUI".into(),
                )
            }
        }
    }
    Ok(filters)
}

pub fn render_project(doc: &Value, output: &str, video: bool) -> Result<()> {
    if !video {
        return render_audio(doc, output);
    }
    let picture = &doc["project"]["video"];
    if picture.is_null() {
        return Err("Project has no picture".into());
    }
    let mix_folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mix = mix_folder
        .path()
        .join("mix.wav")
        .to_string_lossy()
        .into_owned();
    let result = (|| {
        render_audio(doc, &mix)?;
        let picture_clips: Vec<Value> = clips(&doc["project"])
            .into_iter()
            .filter(|c| c.get("trackId").is_none())
            .collect();
        let edit=serde_json::from_value(json!({"path":picture["path"],"graphics":picture.get("graphics").cloned().unwrap_or(json!([])),"captions":picture["captions"],"tracks":picture.get("tracks").cloned().unwrap_or(json!([])),"width":picture["width"],"height":picture["height"],"sources":picture.get("sources").cloned().unwrap_or(json!([])),"frameRate":doc["project"].get("frameRate"),"backend":picture.get("backend"),"outputFormat":picture.get("outputFormat"),"duration":doc["project"]["duration"],"clips":picture_clips})).map_err(|e|e.to_string())?;
        let duration = picture_clips
            .iter()
            .map(|c| c["startTime"].as_f64().unwrap_or(0.0) + c["duration"].as_f64().unwrap_or(0.0))
            .fold(doc["project"]["duration"].as_f64().unwrap_or(0.0), f64::max);
        crate::video_edit::export_edit(
            &edit,
            output,
            Some(&mix),
            picture["inPoint"].as_f64().unwrap_or(0.0),
            picture["outPoint"].as_f64().unwrap_or(duration),
            false,
        )
    })();
    result
}
#[cfg(test)]
mod tests {
    #[test]
    fn ffmpeg_mix_uses_rounded_samples_and_a_finite_riff_budget() {
        use super::ffmpeg_mix_frames;
        assert_eq!(ffmpeg_mix_frames(1.0 / 48000.0).unwrap(), 1);
        assert_eq!(ffmpeg_mix_frames(2.0 + 0.51 / 48000.0).unwrap(), 96001);
        let limit = (u32::MAX - 128) / 8;
        assert_eq!(
            ffmpeg_mix_frames(f64::from(limit) / 48000.0).unwrap(),
            limit
        );
        for invalid in [
            -1.0,
            0.0,
            0.49 / 48000.0,
            f64::from(limit + 1) / 48000.0,
            f64::MAX,
        ] {
            assert!(ffmpeg_mix_frames(invalid).is_err());
        }
    }

    #[test]
    fn layered_picture_trim_and_locks_preserve_animation_clock() {
        let mut d = serde_json::json!({"format":"crispaudio-project","version":3,"project":{"duration":4,"frameRate":25,"sampleRate":48000,"tracks":[],"video":{"path":"v.mp4","duration":10,"tracks":[{"id":"upper","name":"Upper","visible":true,"locked":false,"rippleEnabled":true},{"id":"picture","name":"Base","visible":true,"locked":true,"rippleEnabled":false}],"clips":[{"id":"base","startTime":0,"duration":4,"sourceOffset":0,"fadeIn":0,"fadeOut":0,"transition":"cut","transitionDuration":0},{"id":"top","videoTrackId":"upper","startTime":0,"duration":4,"sourceOffset":0,"fadeIn":0,"fadeOut":0,"transition":"cut","transitionDuration":0,"composition":{"x":0,"y":0,"scale":1,"rotation":0,"opacity":1,"crop":{"left":0,"top":0,"right":0,"bottom":0},"keyframes":[{"time":0,"x":0,"y":0,"scale":1,"rotation":0,"opacity":1},{"time":4,"x":1,"y":0,"scale":1,"rotation":0,"opacity":1}]}}]}},"sources":[]});
        let trimmed = super::apply(
            &d,
            &serde_json::json!([{"op":"trim","ids":["top"],"side":"left","seconds":1}]),
        )
        .unwrap();
        assert_eq!(
            trimmed["project"]["video"]["clips"][1]["composition"]["keyframeOffset"].as_f64(),
            Some(1.0)
        );
        assert_eq!(
            trimmed["project"]["video"]["clips"][0],
            d["project"]["video"]["clips"][0]
        );
        assert!(super::apply(
            &d,
            &serde_json::json!([{"op":"move","ids":["base"],"seconds":1}])
        )
        .is_err());
        let extracted = super::apply(
            &d,
            &serde_json::json!([{"op":"range-edit","operation":"extract","start":1,"end":2}]),
        )
        .unwrap();
        assert_eq!(
            extracted["project"]["video"]["clips"][0],
            d["project"]["video"]["clips"][0]
        );
        let right = extracted["project"]["video"]["clips"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["videoTrackId"] == "upper" && c["startTime"].as_f64() == Some(1.0))
            .unwrap();
        assert_eq!(right["composition"]["keyframeOffset"].as_f64(), Some(2.0));
        d["project"]["video"]["tracks"][0]["locked"] = serde_json::json!(true);
        assert!(super::apply(
            &d,
            &serde_json::json!([{"op":"move","ids":["top"],"seconds":1}])
        )
        .is_err());
    }

    use super::*;
    #[test]
    fn trimmed_reverse_restores_the_ascending_camera_interval() {
        for fps in [
            24.0,
            25.0,
            30.0,
            50.0,
            60.0,
            24000.0 / 1001.0,
            30000.0 / 1001.0,
            60000.0 / 1001.0,
        ] {
            for (input, output, left, length, first, consumed) in [
                (8, 8, 3, 4, 215_993, 4),
                (24, 96, 8, 40, 215_988, 10),
                (24, 32, 4, 20, 215_982, 15),
                (24, 16, 2, 10, 215_982, 15),
                (24, 6, 1, 4, 215_980, 16),
            ] {
                let d = json!({
                    "format":"crispaudio-project", "version":6, "sources":[],
                    "project":{"frameRate":fps, "tracks":[], "video":{
                        "duration":1.0, "sources":[
                            {"id":"camera", "duration":216_000.0/fps},
                            {"id":"reverse", "duration":f64::from(output)/fps}
                        ],
                        "clips":[{
                            "id":"v", "sourceId":"reverse", "startTime":0.0,
                            "sourceOffset":f64::from(left)/fps, "duration":f64::from(length)/fps,
                            "sourceClock":{"sourceId":"camera", "sourceRate":fps},
                            "retime":{"rate":f64::from(input)/f64::from(output), "reverse":true, "preservePitch":false,
                                "semitones":0, "renderDuration":f64::from(output)/fps,
                                "original":{"sourceId":"camera", "offset":f64::from(216_000-input)/fps, "duration":f64::from(input)/fps}
                            }
                        }]
                    }}
                });
                let out = apply(&d, &json!([{"op":"retime","ids":["v"],"restore":true}])).unwrap();
                let clip = &out["project"]["video"]["clips"][0];
                assert_eq!(clip["sourceId"], "camera");
                assert!(
                    (clip["sourceOffset"].as_f64().unwrap() * fps - f64::from(first)).abs() < 1e-7
                );
                assert!(
                    (clip["duration"].as_f64().unwrap() * fps - f64::from(consumed)).abs() < 1e-7
                );
                assert!(clip.get("retime").is_none());
            }
        }
    }

    #[test]
    fn trimmed_freeze_restores_the_whole_camera_frame() {
        let fps = 30000.0 / 1001.0;
        let mut d = json!({
            "format":"crispaudio-project", "version":6, "sources":[],
            "project":{"frameRate":fps, "tracks":[], "video":{
                "duration":1.0, "sources":[
                    {"id":"camera", "duration":25.0/fps},
                    {"id":"hold", "duration":8.0/fps}
                ],
                "clips":[{
                    "id":"v", "sourceId":"hold", "startTime":0.0,
                    "sourceOffset":3.0/fps, "duration":4.0/fps,
                    "sourceClock":{"sourceId":"camera", "sourceRate":fps},
                    "retime":{"rate":0, "reverse":false, "preservePitch":false,
                        "semitones":0, "renderDuration":8.0/fps,
                        "original":{"sourceId":"camera", "offset":24.0/fps, "duration":1.0/fps}
                    }
                }]
            }}
        });
        let restore = json!([{"op":"retime","ids":["v"],"restore":true}]);
        let out = apply(&d, &restore).unwrap();
        let clip = &out["project"]["video"]["clips"][0];
        assert_eq!(clip["sourceId"], "camera");
        assert_eq!(clip["sourceOffset"], 24.0 / fps);
        assert_eq!(clip["duration"], 1.0 / fps);
        assert!(clip.get("retime").is_none());
        // Leave an extra camera frame so the refusal tests the scan limit,
        // independently of the recording's duration.
        d["project"]["video"]["sources"][0]["duration"] = json!(216_001.0 / fps);
        d["project"]["video"]["clips"][0]["retime"]["original"]["offset"] = json!(215_999.0 / fps);
        let late = apply(&d, &restore).unwrap();
        let clip = &late["project"]["video"]["clips"][0];
        assert_eq!(clip["sourceOffset"], 215_999.0 / fps);
        assert_eq!(clip["duration"], 1.0 / fps);
        d["project"]["video"]["clips"][0]["retime"]["original"]["offset"] = json!(216_000.0 / fps);
        assert_eq!(
            apply(&d, &restore).unwrap_err(),
            "Invalid frozen picture source"
        );
        d["project"]["video"]["clips"][0]["retime"]["original"]["offset"] = json!(24.0 / fps);
        d["project"]["video"]["clips"][0]["retime"]["original"]["duration"] = json!(0.5 / fps);
        assert!(apply(&d, &restore).is_err());
    }

    fn doc() -> Value {
        json!({"format":"crispaudio-project","version":2,"project":{"id":"p","duration":6,"tracks":[{"id":"t","segments":[{"id":"a","linkGroup":"g","trackId":"t","sourceId":"s","startTime":1,"sourceOffset":2,"duration":5}]}],"video":{"path":"unused","duration":10,"clips":[{"id":"v","linkGroup":"g","startTime":1,"sourceOffset":2,"duration":5,"transition":"cut"}]}},"sources":[{"id":"s","duration":10}]})
    }

    #[test]
    fn tighten_pauses_extracts_pause_centres_across_lanes_and_frames() {
        let mut p = doc();
        p["project"]["frameRate"] = json!(25);
        p["project"]["markers"] = json!([{"id":"m","time":5.0,"name":"After"}]);
        // Pause 2.0..3.0 keeping 0.2 s removes 2.1..2.9, rounded inward to 2.12..2.88.
        let out = apply(
            &p,
            &json!([{"op":"tighten-pauses","pauses":[[2.0,3.0]],"keep":0.2}]),
        )
        .unwrap();
        let audio = out["project"]["tracks"][0]["segments"].as_array().unwrap();
        let total: f64 = audio.iter().map(|c| c["duration"].as_f64().unwrap()).sum();
        assert!((total - 4.24).abs() < 1e-6, "audio {total}");
        let picture = out["project"]["video"]["clips"].as_array().unwrap();
        let total: f64 = picture
            .iter()
            .map(|c| c["duration"].as_f64().unwrap())
            .sum();
        assert!((total - 4.24).abs() < 1e-6, "picture {total}");
        assert!((out["project"]["markers"][0]["time"].as_f64().unwrap() - 4.24).abs() < 1e-6);
        // Short pauses are left alone; overlapping pauses are rejected.
        let same = apply(
            &p,
            &json!([{"op":"tighten-pauses","pauses":[[2.0,2.1]],"keep":0.2}]),
        )
        .unwrap();
        assert_eq!(same["project"]["tracks"], p["project"]["tracks"]);
        assert!(apply(
            &p,
            &json!([{"op":"tighten-pauses","pauses":[[2.0,3.0],[2.5,4.0]],"keep":0.2}])
        )
        .is_err());
        assert!(apply(
            &p,
            &json!([{"op":"tighten-pauses","pauses":[[2.0,30.0]],"keep":0.2}])
        )
        .is_err());
    }

    #[test]
    fn beat_markers_name_bars_and_reject_unordered_beats() {
        let p = doc();
        let beats = json!([{"time":0.5,"downbeat":true},{"time":1.0},{"time":1.5,"downbeat":true},{"time":2.0}]);
        let out = apply(&p, &json!([{"op":"beat-markers","beats":beats}])).unwrap();
        let names: Vec<_> = out["project"]["markers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["name"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(names, ["Bar 1", "Bar 2"]);
        let all = apply(
            &p,
            &json!([{"op":"beat-markers","beats":beats,"downbeatsOnly":false,"offset":1}]),
        )
        .unwrap();
        let markers = all["project"]["markers"].as_array().unwrap();
        assert_eq!(markers.len(), 4);
        assert_eq!(markers[1]["name"], "Beat 1.2");
        assert_eq!(markers[0]["time"].as_f64(), Some(1.5));
        assert!(apply(
            &p,
            &json!([{"op":"beat-markers","beats":[{"time":2},{"time":1}]}])
        )
        .is_err());
    }

    #[test]
    fn ring_mix_recipes_support_points_shapes_passes_and_reject_other_parameters() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"ringmod","enabled":true,"params":{"mix":0.7,"freq":43}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shaped = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"mix","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"mix","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shaped, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["segments"],
            p["project"]["tracks"][0]["segments"]
        );
        assert!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
                .as_array()
                .unwrap()
                .len()
                > 3
        );
        for parameter in ["feedback", "time"] {
            let mut bad = point.clone();
            bad["parameter"] = json!(parameter);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn bitcrush_mix_recipes_support_points_shapes_passes_and_reject_other_parameters() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"bitcrush","enabled":true,"params":{"mix":0.7,"bits":4}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shaped = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"mix","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"mix","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shaped, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["segments"],
            p["project"]["tracks"][0]["segments"]
        );
        assert!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
                .as_array()
                .unwrap()
                .len()
                > 3
        );
        for parameter in ["feedback", "time"] {
            let mut bad = point.clone();
            bad["parameter"] = json!(parameter);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn distortion_mix_recipes_support_points_shapes_passes_and_reject_other_parameters() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"distortion","enabled":true,"params":{"mix":0.7,"drive":0.5}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shaped = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"mix","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"mix","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shaped, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["segments"],
            p["project"]["tracks"][0]["segments"]
        );
        assert!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
                .as_array()
                .unwrap()
                .len()
                > 3
        );
        for parameter in ["feedback", "time"] {
            let mut bad = point.clone();
            bad["parameter"] = json!(parameter);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn chorus_depth_recipes_preserve_mix_and_validate_locks_and_caps() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] = json!([{"type":"chorus","enabled":true,"params":{"mix":0.3,"depth":0.7},"automation":{"mix":[{"time":0,"value":0.3}]}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"depth","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shape = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"depth","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"depth","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shape, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"],
            p["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
        );
        let copy = json!({"op":"paste-effect-automation","parameter":"depth","trackId":"t","effectIndex":0,"sourceTrackId":"t","sourceEffectIndex":0,"sourceStart":1,"sourceEnd":4,"time":4,"duration":2});
        assert!(apply(&out, &json!([copy])).is_ok());
        for value in [-0.1, 1.01] {
            let mut bad = point.clone();
            bad["points"][0]["value"] = json!(value);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point.clone()])).is_err());
        p["project"]["tracks"][0]["locked"] = json!(false);
        p["project"]["tracks"][0]["effects"][0]["type"] = json!("delay");
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn chorus_rate_recipes_preserve_mix_and_validate_locks_and_caps() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] = json!([{"type":"chorus","enabled":true,"params":{"mix":0.3,"rate":0.7},"automation":{"mix":[{"time":0,"value":0.3}]}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"rate","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":8.0},{"time":6,"value":0.1}]});
        let shape = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"rate","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"rate","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shape, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"],
            p["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
        );
        let copy = json!({"op":"paste-effect-automation","parameter":"rate","trackId":"t","effectIndex":0,"sourceTrackId":"t","sourceEffectIndex":0,"sourceStart":1,"sourceEnd":4,"time":4,"duration":2});
        assert!(apply(&out, &json!([copy])).is_ok());
        for operation in ["insert", "extract"] {
            let range = apply(
                &out,
                &json!([{"op":"range-edit","operation":operation,"start":1,"end":2}]),
            )
            .unwrap();
            assert!(
                range["project"]["tracks"][0]["effects"][0]["automation"]["rate"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|p| p["value"].as_f64() == Some(8.0))
            );
        }
        for value in [-0.1, 8.01] {
            let mut bad = point.clone();
            bad["points"][0]["value"] = json!(value);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point.clone()])).is_err());
        p["project"]["tracks"][0]["locked"] = json!(false);
        p["project"]["tracks"][0]["effects"][0]["type"] = json!("delay");
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn chorus_mix_recipes_support_points_shapes_passes_and_reject_other_parameters() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"chorus","enabled":true,"params":{"mix":0.7,"rate":1.5,"depth":0.5}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shaped = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"mix","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"mix","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shaped, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["segments"],
            p["project"]["tracks"][0]["segments"]
        );
        assert!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
                .as_array()
                .unwrap()
                .len()
                > 3
        );
        for parameter in ["feedback", "time"] {
            let mut bad = point.clone();
            bad["parameter"] = json!(parameter);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn reverb_mix_recipes_support_points_shapes_passes_and_reject_other_parameters() {
        let mut p = doc();
        p["project"]["sampleRate"] = json!(48000);
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"reverb","enabled":true,"params":{"mix":0.7,"size":0.5,"decay":1.5}}]);
        let point = json!({"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0.2,"curve":"step"},{"time":2,"value":0.8},{"time":6,"value":0.1}]});
        let shaped = json!({"op":"shape-automation","trackId":"t","effectIndex":0,"parameter":"mix","pointTime":2,"shape":"custom","controls":{"x1":0.2,"y1":0.9,"x2":0.7,"y2":0.2}});
        let pass = json!({"op":"automation-pass","trackId":"t","effectIndex":0,"parameter":"mix","spans":[{"points":[{"time":3,"value":0},{"time":4,"value":1}]}]});
        let out = apply(&p, &json!([point.clone(), shaped, pass])).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["segments"],
            p["project"]["tracks"][0]["segments"]
        );
        assert!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
                .as_array()
                .unwrap()
                .len()
                > 3
        );
        for parameter in ["feedback", "time"] {
            let mut bad = point.clone();
            bad["parameter"] = json!(parameter);
            assert!(apply(&p, &json!([bad])).is_err());
        }
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &json!([point])).is_err());
    }
    #[test]
    fn effect_automation_recipe_preserves_geometry_and_locks() {
        let mut p = doc();
        p["project"]["tracks"][0]["effects"] =
            json!([{"type":"delay","enabled":true,"params":{"mix":0.3}}]);
        let op = json!([{"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"mix","points":[{"time":0,"value":0},{"time":0.0,"value":1},{"time":2,"value":0}]}]);
        let out = apply(&p, &op).unwrap();
        assert_eq!(out["project"]["duration"], p["project"]["duration"]);
        assert_eq!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"],
            json!([{"time":0.0,"value":1},{"time":2,"value":0}])
        );
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &op).is_err());
    }
    #[test]
    fn feedback_recipe_preserves_mix_and_rejects_over_unity() {
        let mut p = doc();
        p["project"]["tracks"][0]["effects"] = json!([{"type":"delay","enabled":true,"params":{"mix":0.3},"automation":{"mix":[{"time":0,"value":0.5}]}}]);
        let mut op = json!([{"op":"effect-automation","trackId":"t","effectIndex":0,"parameter":"feedback","points":[{"time":0,"value":0},{"time":0.0,"value":0.95}]}]);
        let out = apply(&p, &op).unwrap();
        assert_eq!(out["project"]["duration"], p["project"]["duration"]);
        assert_eq!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["mix"],
            p["project"]["tracks"][0]["effects"][0]["automation"]["mix"]
        );
        assert_eq!(
            out["project"]["tracks"][0]["effects"][0]["automation"]["feedback"],
            json!([{"time":0.0,"value":0.95}])
        );
        op[0]["points"][0]["value"] = json!(0.96);
        assert!(apply(&p, &op).is_err());
        p["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&p, &op).is_err());
    }
    #[test]
    fn pan_recipe_validates_bounds_locks_and_preserves_gain_and_geometry() {
        let mut original = doc();
        original["version"] = json!(3);
        original["project"]["tracks"][0]["automation"] = json!([{"time":0,"value":0.5}]);
        let recipe = json!([{"op":"automation","parameter":"pan","trackId":"t","points":[{"time":0,"value":0.5},{"time":0,"value":-1},{"time":2,"value":1}]}]);
        let out = apply(&original, &recipe).unwrap();
        assert_eq!(
            out["project"]["tracks"][0]["panAutomation"],
            json!([{"time":0,"value":-1},{"time":2,"value":1}])
        );
        let mut unchanged = out.clone();
        unchanged["project"]["tracks"][0]
            .as_object_mut()
            .unwrap()
            .remove("panAutomation");
        assert_eq!(unchanged, original);
        for value in [-1.01, 1.01] {
            let mut bad = recipe.clone();
            bad[0]["points"][0]["value"] = json!(value);
            assert!(apply(&original, &bad).is_err());
        }
        original["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&original, &recipe).is_err());
    }
    #[test]
    fn automation_recipe_last_duplicate_wins_and_locked_track_rejects() {
        let mut doc = doc();
        doc["project"]["tracks"][0]["id"] = json!("t");
        let recipe = json!([{"op":"automation","trackId":"t","points":[{"time":0,"value":1},{"time":0,"value":0},{"time":2,"value":2}]}]);
        let edited = apply(&doc, &recipe).unwrap();
        assert_eq!(
            edited["project"]["tracks"][0]["automation"],
            json!([{"time":0,"value":0},{"time":2,"value":2}])
        );
        let mut locked = doc.clone();
        locked["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&locked, &recipe).is_err());
    }
    #[test]
    fn output_limiter_recipe_preserves_geometry_and_validates_settings() {
        let original = doc();
        let configured = apply(
            &original,
            &json!([{"op":"output-limiter","enabled":true,"ceiling":-6,"release":0.2}]),
        )
        .unwrap();
        assert_eq!(
            configured["project"]["outputLimiter"],
            json!({"enabled":true,"ceiling":-6.0,"release":0.2})
        );
        assert_eq!(
            configured["project"]["tracks"],
            original["project"]["tracks"]
        );
        assert_eq!(configured["project"]["video"], original["project"]["video"]);
        let disabled = apply(
            &configured,
            &json!([{"op":"output-limiter","enabled":false}]),
        )
        .unwrap();
        assert_eq!(disabled["project"]["outputLimiter"]["ceiling"], -6.0);
        assert!(apply(&original, &json!([{"op":"output-limiter","enabled":"yes"}])).is_err());
        assert!(apply(
            &original,
            &json!([{"op":"output-limiter","enabled":true,"release":"bad"}])
        )
        .is_err());
    }
    #[test]
    fn named_groups_preserve_links_and_respect_independent_editing() {
        let mut input = doc();
        input["project"]["tracks"][0]["segments"].as_array_mut().unwrap().push(json!({"id":"b","trackId":"t","sourceId":"s","startTime":7,"sourceOffset":0,"duration":2,"linkGroup":"other"}));
        let grouped = apply(
            &input,
            &json!([{"op":"edit-group","ids":["a","b"],"name":"Section"}]),
        )
        .unwrap();
        assert_eq!(
            grouped["project"]["tracks"][0]["segments"][0]["linkGroup"],
            "g"
        );
        assert_eq!(
            grouped["project"]["video"]["clips"][0]["editGroup"]["name"],
            "Section"
        );
        let moved = apply(&grouped, &json!([{"op":"move","ids":["b"],"seconds":1}])).unwrap();
        assert_eq!(moved["project"]["video"]["clips"][0]["startTime"], 2.0);
        let single = apply(
            &grouped,
            &json!([{"op":"group-editing","enabled":false},{"op":"move","ids":["b"],"seconds":1}]),
        )
        .unwrap();
        assert_eq!(single["project"]["video"]["clips"][0]["startTime"], 1);
        let unlinked = apply(&grouped, &json!([{"op":"unlink","ids":["a"]}])).unwrap();
        assert_eq!(
            unlinked["project"]["tracks"][0]["segments"][1]["linkGroup"],
            "other"
        );
        let split = apply(&grouped, &json!([{"op":"split","ids":["a"],"at":3}])).unwrap();
        assert_eq!(
            split["project"]["tracks"][0]["segments"][1]["editGroup"],
            grouped["project"]["tracks"][0]["segments"][0]["editGroup"]
        );
        let mut locked = grouped.clone();
        locked["project"]["video"]["locked"] = json!(true);
        assert!(apply(&locked, &json!([{"op":"move","ids":["b"],"seconds":1}])).is_err());
    }
    #[test]
    fn advanced_trim_keeps_linked_cuts_and_ripple_clocks() {
        let d = json!({"format":"crispaudio-project","version":3,"project":{"duration":10,"tracks":[{"id":"t","segments":[{"id":"a","trackId":"t","sourceId":"s","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5},{"id":"b","trackId":"t","sourceId":"s","linkGroup":"right","startTime":5,"sourceOffset":7,"duration":5}]}],"video":{"path":"v.mp4","duration":20,"clips":[{"id":"v","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5,"transition":"cut"},{"id":"w","linkGroup":"right","startTime":5,"sourceOffset":7,"duration":5,"transition":"cut"}]}},"sources":[{"id":"s","duration":20}]});
        let rolled = apply(&d, &json!([{"op":"roll","ids":["a"],"seconds":0.2}])).unwrap();
        assert_eq!(rolled["project"]["duration"], 10.0);
        assert_eq!(rolled["project"]["video"]["clips"][1]["startTime"], 5.2);
        assert_eq!(
            rolled["project"]["tracks"][0]["segments"][1]["sourceOffset"],
            7.2
        );
        let extended = apply(
            &d,
            &json!([{"op":"ripple-trim","ids":["a"],"side":"right","seconds":1}]),
        )
        .unwrap();
        assert_eq!(extended["project"]["duration"], 11.0);
        assert_eq!(extended["project"]["video"]["clips"][1]["startTime"], 6.0);
        let prepend = apply(
            &d,
            &json!([{"op":"ripple-trim","ids":["a"],"side":"left","seconds":-1}]),
        )
        .unwrap();
        assert_eq!(
            prepend["project"]["tracks"][0]["segments"][0]["sourceOffset"],
            1.0
        );
        let shorten = apply(
            &d,
            &json!([{"op":"ripple-trim","ids":["a"],"side":"right","seconds":-1}]),
        )
        .unwrap();
        assert_eq!(shorten["project"]["duration"], 9.0);
        let trim = apply(
            &d,
            &json!([{"op":"trim-to-playhead","ids":["a"],"side":"right","at":4}]),
        )
        .unwrap();
        assert_eq!(trim["project"]["video"]["clips"][1]["startTime"], 5);
        assert!(apply(&d, &json!([{"op":"roll","ids":["a"],"seconds":-10}])).is_err());
        let mut locked = d.clone();
        locked["project"]["video"]["locked"] = json!(true);
        assert!(apply(&locked, &json!([{"op":"roll","ids":["a"],"seconds":0.2}])).is_err());
    }
    #[test]
    fn track_lock_blocks_linked_recipe_edits() {
        let mut locked = doc();
        locked["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&locked, &json!([{"op":"move","ids":["v"],"seconds":1}])).is_err());
        assert!(apply(&locked, &json!([{"op":"split","ids":["a"],"at":3}])).is_err());
        assert_eq!(
            locked["project"]["tracks"][0]["segments"][0]["startTime"],
            1
        );
    }
    #[test]
    fn linked_move_and_slip_are_clamped_together() {
        let d=apply(&doc(),&json!([{"op":"move","ids":["a"],"seconds":-20},{"op":"slip","ids":["v"],"seconds":100}])).unwrap();
        let c = clips(&d["project"]);
        assert!(c
            .iter()
            .all(|c| c["startTime"] == 0.0 && c["sourceOffset"] == 5.0));
    }
    #[test]
    fn split_at_fractional_frame_clock_endpoint_leaves_both_lanes_intact() {
        let fps = 30000.0 / 1001.0;
        let mut input = doc();
        input["project"]["frameRate"] = json!(fps);
        for clip in ["/project/tracks/0/segments/0", "/project/video/clips/0"] {
            let c = input.pointer_mut(clip).unwrap();
            c["startTime"] = json!(3.0 / fps);
            c["duration"] = json!(8.0 / fps);
        }
        for (frame, count) in [(11.0, 2), (10.0, 4)] {
            let op = json!([{"op":"split", "ids":["v"], "at":frame / fps}]);
            let d = apply(&input, &op).unwrap();
            assert_eq!(clips(&d["project"]).len(), count);
        }
    }
    #[test]
    fn split_preserves_separate_linked_halves() {
        let d = apply(&doc(), &json!([{"op":"split","ids":["v"],"at":3}])).unwrap();
        let audio = d["project"]["tracks"][0]["segments"].as_array().unwrap();
        let picture = d["project"]["video"]["clips"].as_array().unwrap();
        assert_eq!(audio[1]["linkGroup"], picture[1]["linkGroup"]);
        assert_ne!(audio[0]["linkGroup"], audio[1]["linkGroup"]);
        assert_eq!(audio[1]["sourceOffset"], 4.0);
    }
    #[test]
    fn ripple_trims_both_transition_edges_and_retimes_the_canvas() {
        let d = json!({"format":"crispaudio-project","version":3,"project":{"duration":15,"minimumDuration":15,"frameRate":25,"sampleRate":48000,"markers":[{"id":"m","name":"Later","time":12}],"tracks":[{"id":"t","segments":[{"id":"a","trackId":"t","sourceId":"s","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5},{"id":"b","trackId":"t","sourceId":"s","linkGroup":"middle","startTime":5,"sourceOffset":7,"duration":5},{"id":"c","trackId":"t","sourceId":"s","linkGroup":"right","startTime":10,"sourceOffset":12,"duration":5}]}],"video":{"path":"v.mp4","duration":20,"clips":[{"id":"v","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5,"transition":"cut"},{"id":"w","linkGroup":"middle","startTime":4.6,"sourceOffset":6.6,"duration":5.4,"transition":"fade","transitionDuration":0.4},{"id":"x","linkGroup":"right","startTime":9.6,"sourceOffset":11.6,"duration":5.4,"transition":"wipeleft","transitionDuration":0.4}]}},"sources":[{"id":"s","duration":20}]});
        for side in ["left", "right"] {
            for delta in [-0.2, 0.2] {
                let out = apply(
                    &d,
                    &json!([{"op":"ripple-trim","ids":["b"],"side":side,"seconds":delta}]),
                )
                .unwrap();
                let shift = if side == "left" { -delta } else { delta };
                let v = out["project"]["video"]["clips"].as_array().unwrap();
                for i in [1, 2] {
                    assert!(
                        (v[i - 1]["startTime"].as_f64().unwrap()
                            + v[i - 1]["duration"].as_f64().unwrap()
                            - v[i]["startTime"].as_f64().unwrap()
                            - 0.4)
                            .abs()
                            < 1e-9
                    );
                    assert_eq!(v[i]["transitionDuration"], 0.4);
                }
                assert!((out["project"]["duration"].as_f64().unwrap() - 15.0 - shift).abs() < 1e-9);
                assert!(
                    (out["project"]["markers"][0]["time"].as_f64().unwrap() - 12.0 - shift).abs()
                        < 1e-9
                );
                assert_eq!(out["project"]["tracks"][0]["segments"][1]["id"], "b");
                assert_eq!(v[1]["linkGroup"], "middle");
            }
        }
        let mut locked = d.clone();
        locked["project"]["video"]["locked"] = json!(true);
        assert!(apply(
            &locked,
            &json!([{"op":"ripple-trim","ids":["b"],"side":"right","seconds":-0.2}])
        )
        .is_err());
        assert!(apply(
            &d,
            &json!([{"op":"ripple-trim","ids":["b"],"side":"left","seconds":4.8}])
        )
        .is_err());
        assert!(apply(
            &d,
            &json!([{"op":"range-edit","operation":"extract","start":9.8,"end":10}])
        )
        .is_err());
    }
    #[test]
    fn slide_keeps_both_picture_overlaps_and_linked_audio_content() {
        let d = json!({"format":"crispaudio-project","version":3,"project":{"duration":15,"frameRate":25,"tracks":[{"id":"t","segments":[{"id":"a","trackId":"t","sourceId":"s","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5},{"id":"b","trackId":"t","sourceId":"s","linkGroup":"middle","startTime":5,"sourceOffset":7,"duration":5},{"id":"c","trackId":"t","sourceId":"s","linkGroup":"right","startTime":10,"sourceOffset":12,"duration":5}]}],"video":{"path":"v.mp4","duration":20,"clips":[{"id":"v","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5,"transition":"cut"},{"id":"w","linkGroup":"middle","startTime":4.6,"sourceOffset":6.6,"duration":5.4,"transition":"fade","transitionDuration":0.4},{"id":"x","linkGroup":"right","startTime":9.6,"sourceOffset":11.6,"duration":5.4,"transition":"wipeleft","transitionDuration":0.4}]}},"sources":[{"id":"s","duration":20}]});
        for delta in [0.2, -0.2] {
            let out = apply(&d, &json!([{"op":"slide","ids":["b"],"seconds":delta}])).unwrap();
            let v = out["project"]["video"]["clips"].as_array().unwrap();
            for i in [1, 2] {
                assert!(
                    (v[i - 1]["startTime"].as_f64().unwrap()
                        + v[i - 1]["duration"].as_f64().unwrap()
                        - v[i]["startTime"].as_f64().unwrap()
                        - 0.4)
                        .abs()
                        < 1e-9
                );
                assert_eq!(v[i]["transitionDuration"], 0.4);
            }
            assert_eq!(v[1]["sourceOffset"], 6.6);
            assert_eq!(v[1]["duration"], 5.4);
            assert!(
                (out["project"]["tracks"][0]["segments"][1]["startTime"]
                    .as_f64()
                    .unwrap()
                    - v[1]["startTime"].as_f64().unwrap()
                    - 0.4)
                    .abs()
                    < 1e-9
            );
            assert_eq!(out["project"]["duration"], 15.0);
        }
        assert!(apply(&d, &json!([{"op":"slide","ids":["b"],"seconds":-4.6}])).is_err());
        let mut bad = d.clone();
        bad["project"]["video"]["clips"][2]["transitionDuration"] = json!(0.3);
        assert!(apply(&bad, &json!([{"op":"slide","ids":["b"],"seconds":0.2}])).is_err());
    }
    #[test]
    fn rolling_picture_overlap_preserves_transition_and_linked_sound() {
        let d = json!({"format":"crispaudio-project","version":3,"project":{"duration":10,"frameRate":25,"tracks":[{"id":"t","segments":[{"id":"a","trackId":"t","sourceId":"s","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5},{"id":"b","trackId":"t","sourceId":"s","linkGroup":"right","startTime":5,"sourceOffset":7,"duration":5}]}],"video":{"path":"v.mp4","duration":20,"clips":[{"id":"v","linkGroup":"left","startTime":0,"sourceOffset":2,"duration":5,"transition":"cut"},{"id":"w","linkGroup":"right","startTime":4.6,"sourceOffset":6.6,"duration":5.4,"transition":"fade","transitionDuration":0.4}]}},"sources":[{"id":"s","duration":20}]});
        for delta in [0.2, -0.2] {
            let out = apply(&d, &json!([{"op":"roll","ids":["a"],"seconds":delta}])).unwrap();
            let left = &out["project"]["video"]["clips"][0];
            let right = &out["project"]["video"]["clips"][1];
            assert!(
                (left["duration"].as_f64().unwrap() - right["startTime"].as_f64().unwrap() - 0.4)
                    .abs()
                    < 1e-9
            );
            assert_eq!(right["transition"], "fade");
            assert_eq!(right["transitionDuration"], 0.4);
            assert!(
                (right["startTime"].as_f64().unwrap() + right["duration"].as_f64().unwrap() - 10.0)
                    .abs()
                    < 1e-9
            );
            assert!(
                (out["project"]["tracks"][0]["segments"][1]["startTime"]
                    .as_f64()
                    .unwrap()
                    - right["startTime"].as_f64().unwrap()
                    - 0.4)
                    .abs()
                    < 1e-9
            );
            assert_eq!(out["project"]["duration"], 10.0);
        }
        assert!(apply(&d, &json!([{"op":"roll","ids":["a"],"seconds":-4.6}])).is_err());
        let mut bad = d.clone();
        bad["project"]["video"]["clips"][1]["transitionDuration"] = json!(0.3);
        assert!(apply(&bad, &json!([{"op":"roll","ids":["a"],"seconds":0.2}])).is_err());
        let mut locked = d.clone();
        locked["project"]["video"]["locked"] = json!(true);
        assert!(apply(&locked, &json!([{"op":"roll","ids":["a"],"seconds":0.2}])).is_err());
    }
    #[test]
    fn slide_preserves_content_and_linked_outer_endpoints() {
        let original = doc();
        let mut d = apply(&original, &json!([{"op":"split","ids":["a"],"at":2}])).unwrap();
        // Locate the independently linked middle halves after splitting.
        let middle = clips(&d["project"])
            .into_iter()
            .find(|c| c.get("trackId").is_some() && c["startTime"] == 2.0)
            .unwrap();
        d = apply(&d, &json!([{"op":"split","ids":[middle["id"]],"at":4}])).unwrap();
        let recipe = json!([{"op":"slide","ids":[middle["id"]],"seconds":0.08}]);
        let edited = apply(&d, &recipe).unwrap();
        let c = clips(&edited["project"]);
        for lane in [true, false] {
            let lane: Vec<_> = c
                .iter()
                .filter(|c| c.get("trackId").is_some() == lane)
                .collect();
            assert!((lane[0]["duration"].as_f64().unwrap() - 1.08).abs() < 1e-9);
            assert_eq!(lane[1]["startTime"], 2.08);
            assert_eq!(lane[1]["duration"], 2.0);
            assert_eq!(lane[1]["sourceOffset"], 3.0);
            assert_eq!(lane[2]["startTime"], 4.08);
            assert_eq!(lane[2]["sourceOffset"], 5.08);
            assert!(
                (lane[2]["startTime"].as_f64().unwrap() + lane[2]["duration"].as_f64().unwrap()
                    - 6.0)
                    .abs()
                    < 1e-9
            );
        }
        assert_eq!(edited["project"]["duration"], 6.0);
        assert!(apply(
            &d,
            &json!([{"op":"slide","ids":[middle["id"]],"seconds":10}])
        )
        .is_err());
        d["project"]["tracks"][0]["locked"] = json!(true);
        assert!(apply(&d, &recipe).is_err());
    }
    #[test]
    fn unknown_operations_do_not_modify_original() {
        let d = doc();
        assert!(apply(&d, &json!([{"op":"delete_everything"}])).is_err());
        assert_eq!(d, doc());
    }
    #[test]
    fn ripple_closes_interval_on_all_tracks() {
        let d = apply(&doc(), &json!([{"op":"ripple","start":2,"end":4}])).unwrap();
        let c = &d["project"]["tracks"][0]["segments"];
        assert_eq!(c[0]["duration"], 1.0);
        assert_eq!(c[1]["sourceOffset"], 5.0);
        assert_eq!(c[1]["startTime"], 2.0);
        assert_eq!(d["project"]["duration"], 4.0);
    }
    #[test]
    fn colour_recipe_preserves_linked_audio_range_and_canvas() {
        let mut original = doc();
        original["project"]["duration"] = json!(20);
        original["project"]["video"]["inPoint"] = json!(2);
        original["project"]["video"]["outPoint"] = json!(4);
        let settings = json!({"enabled":true,"exposure":0.5,"contrast":1.1,"saturation":0.8});
        let edited = apply(
            &original,
            &json!([{"op":"color","ids":["v"],"settings":settings}]),
        )
        .unwrap();
        assert_eq!(edited["project"]["tracks"], original["project"]["tracks"]);
        assert_eq!(edited["project"]["duration"], 20);
        assert_eq!(edited["project"]["video"]["inPoint"], 2);
        assert_eq!(
            edited["project"]["video"]["clips"][0]["colorCorrection"],
            settings
        );
        let reset = apply(
            &edited,
            &json!([{"op":"color","ids":["v"],"settings":null}]),
        )
        .unwrap();
        assert!(reset["project"]["video"]["clips"][0]
            .get("colorCorrection")
            .is_none());
        assert!(apply(
            &original,
            &json!([{"op":"color","ids":["a"],"settings":settings}])
        )
        .is_err());
        assert!(apply(&original,&json!([{"op":"color","ids":["v"],"settings":{"enabled":true,"exposure":3,"contrast":1,"saturation":1}}])).is_err());
    }
    #[test]
    fn orientation_recipe_preserves_audio_and_duration_and_rejects_bad_rotation() {
        let mut original = doc();
        original["project"]["duration"] = json!(20);
        let settings = json!({"rotation":90,"flipHorizontal":true,"flipVertical":false});
        let edited = apply(
            &original,
            &json!([{"op":"orientation","ids":["v"],"settings":settings}]),
        )
        .unwrap();
        assert_eq!(edited["project"]["tracks"], original["project"]["tracks"]);
        assert_eq!(edited["project"]["duration"], 20);
        assert_eq!(
            edited["project"]["video"]["clips"][0]["transform"],
            settings
        );
        let reset = apply(
            &edited,
            &json!([{"op":"orientation","ids":["v"],"settings":null}]),
        )
        .unwrap();
        assert!(reset["project"]["video"]["clips"][0]
            .get("transform")
            .is_none());
        assert!(apply(&original,&json!([{"op":"orientation","ids":["v"],"settings":{"rotation":45,"flipHorizontal":false,"flipVertical":false}}])).is_err());
    }
}

#[cfg(test)]
mod native_project_version_tests {
    use super::*;
    #[test]
    fn recipe_preserves_native_project_version_and_program_metadata() {
        let doc = json!({"format":"crispaudio-project","version":4,"project":{"tracks":[],"nativeEffects":[{"instanceId":"m","state":"program","enabled":false}]},"sources":[]});
        let out = apply(&doc, &json!([])).unwrap();
        assert_eq!(out["version"], json!(4));
        assert_eq!(
            out["project"]["nativeEffects"],
            doc["project"]["nativeEffects"]
        );
    }
}
