//! .gltf → .glb on import (v0.12). A .gltf is a JSON file that usually points at separate
//! files (a .bin with the geometry, png/jpg textures). In the media folder those loose files
//! would turn up as wallpapers of their own (textures are images) or go missing, so + add_media
//! packs a .gltf and everything it references into ONE self-contained .glb: every buffer and
//! image goes into the binary chunk, nothing else changes (materials, extensions, animations
//! are kept as they are).

use serde_json::{json, Value};
use std::path::Path;

/// Pack the .gltf at `path` (with its referenced files next to it) into .glb bytes.
pub fn pack(path: &Path) -> Result<Vec<u8>, String> {
    let dir = path.parent().ok_or("no folder")?;
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut doc: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
    let mut bin: Vec<u8> = Vec::new();
    let align = |b: &mut Vec<u8>| {
        while b.len() % 4 != 0 {
            b.push(0);
        }
    };

    // Buffers: all into one, each at a 4-byte aligned offset; their views move along.
    let mut offsets = Vec::new();
    for buf in doc["buffers"].as_array().cloned().unwrap_or_default() {
        align(&mut bin);
        offsets.push(bin.len());
        let bytes = match buf["uri"].as_str() {
            Some(uri) => load(dir, uri)?,
            None => Vec::new(), // already a GLB-style buffer (nothing to load)
        };
        bin.extend_from_slice(&bytes);
    }
    if let Some(views) = doc["bufferViews"].as_array_mut() {
        for v in views {
            let b = v["buffer"].as_u64().unwrap_or(0) as usize;
            let off = v["byteOffset"].as_u64().unwrap_or(0) as usize + offsets.get(b).copied().unwrap_or(0);
            v["buffer"] = json!(0);
            v["byteOffset"] = json!(off);
        }
    }

    // Images given by uri: into the binary chunk as their own buffer views.
    let mut new_views = Vec::new();
    let first_view = doc["bufferViews"].as_array().map(|a| a.len()).unwrap_or(0);
    if let Some(images) = doc["images"].as_array_mut() {
        for img in images {
            let Some(uri) = img["uri"].as_str().map(str::to_string) else { continue };
            let bytes = load(dir, &uri)?;
            align(&mut bin);
            let view = first_view + new_views.len();
            new_views.push(json!({ "buffer": 0, "byteOffset": bin.len(), "byteLength": bytes.len() }));
            bin.extend_from_slice(&bytes);
            let mime = image_mime(&uri, &bytes);
            if let Some(o) = img.as_object_mut() {
                o.remove("uri");
                o.insert("bufferView".into(), json!(view));
                o.insert("mimeType".into(), json!(mime));
            }
        }
    }
    if !new_views.is_empty() {
        match doc["bufferViews"].as_array_mut() {
            Some(v) => v.extend(new_views),
            None => doc["bufferViews"] = Value::Array(new_views),
        }
    }
    align(&mut bin);
    if bin.is_empty() {
        doc.as_object_mut().map(|o| o.remove("buffers"));
    } else {
        doc["buffers"] = json!([{ "byteLength": bin.len() }]);
    }

    // GLB: header, JSON chunk (space padded), BIN chunk (zero padded).
    let mut js = serde_json::to_vec(&doc).map_err(|e| e.to_string())?;
    while js.len() % 4 != 0 {
        js.push(b' ');
    }
    let total = 12 + 8 + js.len() + if bin.is_empty() { 0 } else { 8 + bin.len() };
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(js.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&js);
    if !bin.is_empty() {
        out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(&bin);
    }
    Ok(out)
}

/// A uri from the .gltf: an embedded data: uri, or a file next to it (never outside it).
fn load(dir: &Path, uri: &str) -> Result<Vec<u8>, String> {
    if let Some(rest) = uri.strip_prefix("data:") {
        let (_, data) = rest.split_once(";base64,").ok_or("unsupported data uri")?;
        return base64(data).ok_or_else(|| "bad base64".to_string());
    }
    let rel = crate::media::percent_decode_pub(uri);
    if rel.contains("..") || rel.contains(':') || rel.starts_with('/') || rel.starts_with('\\') {
        return Err(format!("refusing path {rel}"));
    }
    std::fs::read(dir.join(rel.replace('/', "\\"))).map_err(|e| format!("{uri}: {e}"))
}

fn image_mime(uri: &str, bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) || uri.to_lowercase().ends_with(".png") {
        "image/png"
    } else if uri.to_lowercase().ends_with(".webp") {
        "image/webp"
    } else if uri.to_lowercase().ends_with(".ktx2") {
        "image/ktx2"
    } else {
        "image/jpeg"
    }
}

fn base64(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        } as u32)
    };
    let clean: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=').collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1)]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_base64() {
        assert_eq!(super::base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(super::base64("aGk").unwrap(), b"hi");
    }
}
