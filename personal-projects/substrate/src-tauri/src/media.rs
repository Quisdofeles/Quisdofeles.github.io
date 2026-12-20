//! The media library: files in %USERPROFILE%\Substrate, plus a thumbnail cache.
//! A folder in there is a presentation (presentation.rs): its files have ids "folder/file".
//!
//! Kinds: image (png/jpg/webp/gif/bmp/avif), video (mp4/webm/mov/m4v/mkv),
//! shader (.glsl/.frag, Shadertoy-style), scene (.js module, e.g. Three.js) and model
//! (.glb/.gltf, v0.12: shown in the built-in 3D viewer; a .gltf is packed into a .glb on import).

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Emitter, AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

pub const IMAGE: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"];
pub const VIDEO: &[&str] = &["mp4", "webm", "mov", "m4v", "mkv"];
pub const SHADER: &[&str] = &["glsl", "frag"];
pub const SCENE: &[&str] = &["js", "mjs"];
pub const MODEL: &[&str] = &["glb", "gltf"];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    /// File name; also the id used in settings.
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub path: String,
    pub size: u64,
    /// Changes whenever the file changes (used to key the thumbnail cache).
    pub stamp: String,
    /// Cached thumbnail path, if one has been made.
    pub thumb: Option<String>,
    /// Extra info saved with the thumbnail (e.g. video duration, size).
    pub meta: Option<serde_json::Value>,
    /// The presentation folder this file is in (None: top level). A folder itself is listed
    /// as kind "folder" with id "name/" and size = how many items it has.
    pub folder: Option<String>,
}

/// A media id as a path inside the media folder: "file" or "folder/file" (one level), never
/// anything that could leave the folder.
pub fn safe_rel(id: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = id.split('/').collect();
    if parts.is_empty() || parts.len() > 2 {
        return None;
    }
    let mut path = PathBuf::new();
    for p in parts {
        if p.is_empty() || p == "." || p == ".." || p.contains(['\\', ':']) {
            return None;
        }
        path.push(p);
    }
    Some(path)
}

pub fn media_dir() -> PathBuf {
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    let dir = home.join("Substrate");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn thumb_dir(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("thumbs");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn kind_of(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    let e = ext.as_str();
    if IMAGE.contains(&e) {
        Some("image")
    } else if VIDEO.contains(&e) {
        Some("video")
    } else if SHADER.contains(&e) {
        Some("shader")
    } else if SCENE.contains(&e) {
        Some("scene")
    } else if MODEL.contains(&e) {
        Some("model")
    } else {
        None
    }
}

fn stamp(meta: &std::fs::Metadata) -> String {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}-{}", meta.len(), mtime)
}

fn thumb_key(id: &str, stamp: &str) -> String {
    // File-name-safe key.
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
    // "-hd": thumbnails are sized for the full carousel card (older 480px ones are remade).
    format!("{safe}-{stamp}-hd")
}

/// Move one media file to the Recycle Bin (so a mistaken delete can be undone).
#[tauri::command]
pub fn delete_media(app: AppHandle, id: String) -> bool {
    // Only a file inside the media folder (or one of its presentation folders).
    let Some(rel) = safe_rel(&id) else { return false };
    let path = media_dir().join(rel);
    if !path.is_file() {
        return false;
    }
    let ok = recycle(&path);
    if ok {
        let _ = app.emit("substrate:config", ());
    }
    ok
}

/// A file or folder to the Recycle Bin.
fn recycle(path: &Path) -> bool {
    use windows_sys::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW};
    let mut from: Vec<u16> = path.as_os_str().to_string_lossy().encode_utf16().collect();
    from.extend([0, 0]); // double-null-terminated list
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    unsafe { SHFileOperationW(&mut op) == 0 && !path.exists() }
}

// ---------- presentations (folders), made and filled from the carousel ----------

/// A folder name the user typed: trimmed, nothing that could be a path, at most 48 chars.
fn clean_folder(name: &str) -> Option<String> {
    let n: String = name.trim().chars().filter(|c| !"\\/:*?\"<>|".contains(*c) && !c.is_control()).take(48).collect();
    let n = n.trim().trim_end_matches('.').to_string();
    (!n.is_empty() && n != "." && n != "..").then_some(n)
}

/// "name.ext", or "name (2).ext" if that's taken.
fn unique(dir: &Path, file: &str) -> PathBuf {
    let p = Path::new(file);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut dest = dir.join(file);
    let mut n = 2;
    while dest.exists() {
        dest = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    dest
}

/// Make a presentation folder: the given name, or "presentation_NN" (the next free number).
#[tauri::command]
pub fn create_folder(name: Option<String>) -> Option<String> {
    let dir = media_dir();
    let name = match name.as_deref().and_then(clean_folder) {
        Some(n) => n,
        None => (1..1000).map(|i| format!("presentation_{i:02}")).find(|n| !dir.join(n).exists())?,
    };
    let path = dir.join(&name);
    if path.exists() {
        return None;
    }
    std::fs::create_dir(&path).ok()?;
    Some(name)
}

/// Put a media file into a presentation. The original stays where it is: the folder gets a
/// hard link to the same file (no extra disk space), or a copy if a link isn't possible.
/// Returns the new item's id.
#[tauri::command]
pub fn add_to_folder(id: String, folder: String) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::CreateHardLinkW;
    let src = media_dir().join(safe_rel(&id)?);
    let dir = media_dir().join(safe_rel(&folder).filter(|p| p.components().count() == 1)?);
    if !src.is_file() || !dir.is_dir() {
        return None;
    }
    let file = src.file_name()?.to_string_lossy().to_string();
    let dest = unique(&dir, &file);
    let w = |p: &Path| p.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let linked = unsafe { CreateHardLinkW(w(&dest).as_ptr(), w(&src).as_ptr(), std::ptr::null()) } != 0;
    if !linked {
        std::fs::copy(&src, &dest).ok()?;
    }
    Some(format!("{folder}/{}", dest.file_name()?.to_string_lossy()))
}

/// Rename a presentation, carrying its settings (and its items' settings) to the new name.
#[tauri::command]
pub fn rename_folder(app: AppHandle, from: String, to: String) -> Option<String> {
    let to = clean_folder(&to)?;
    safe_rel(&from).filter(|p| p.components().count() == 1)?;
    if to == from {
        return Some(to);
    }
    let dir = media_dir();
    if dir.join(&to).exists() {
        return None;
    }
    std::fs::rename(dir.join(&from), dir.join(&to)).ok()?;
    let (old, new) = (format!("{from}/"), format!("{to}/"));
    crate::update_settings(&app, |s| {
        let ui = &mut s.ui;
        // Keys: the presentation's own settings, and "folder/file" entries of its items.
        for section in ["presentations", "wallpapers", "fit"] {
            let Some(map) = ui.get_mut(section).and_then(|v| v.as_object_mut()) else { continue };
            let keys: Vec<String> = map.keys().filter(|k| **k == from || k.starts_with(&old)).cloned().collect();
            for k in keys {
                let v = map.remove(&k).unwrap();
                let nk = if k == from { to.clone() } else { format!("{new}{}", &k[old.len()..]) };
                map.insert(nk, v);
            }
        }
        if let Some(all) = ui.get_mut("monitors").and_then(|m| m.get_mut("all")).and_then(|a| a.as_object_mut()) {
            if all.get("presentation").and_then(|v| v.as_str()) == Some(from.as_str()) {
                all.insert("presentation".into(), serde_json::Value::String(to.clone()));
            }
            if let Some(m) = all.get("media").and_then(|v| v.as_str()).and_then(|m| m.strip_prefix(&old)).map(str::to_string) {
                all.insert("media".into(), serde_json::Value::String(format!("{new}{m}")));
            }
        }
    });
    let _ = app.emit("substrate:config", ());
    Some(to)
}

/// A presentation folder (and what's in it) to the Recycle Bin.
#[tauri::command]
pub fn delete_folder(app: AppHandle, folder: String) -> bool {
    let Some(rel) = safe_rel(&folder).filter(|p| p.components().count() == 1) else { return false };
    let path = media_dir().join(rel);
    let ok = path.is_dir() && recycle(&path);
    if ok {
        let _ = app.emit("substrate:config", ());
    }
    ok
}

/// Every media file: the top level, each folder (as a "folder" entry) and the files in it.
#[tauri::command]
pub fn list_media(app: AppHandle) -> Vec<MediaItem> {
    let dir = media_dir();
    let thumbs = thumb_dir(&app);
    let mut items = files_in(&dir, None, &thumbs);
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if !meta.is_dir() || name.starts_with('.') {
            continue;
        }
        let inside = files_in(&entry.path(), Some(&name), &thumbs);
        items.push(MediaItem {
            id: format!("{name}/"),
            name: name.clone(),
            kind: "folder",
            path: entry.path().to_string_lossy().to_string(),
            size: inside.len() as u64,
            stamp: inside.len().to_string(),
            thumb: None,
            meta: None,
            folder: None,
        });
        items.extend(inside);
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    items
}

/// The ids of a presentation folder's items, in name order.
pub fn folder_items(folder: &str) -> Vec<(String, &'static str)> {
    let Some(rel) = safe_rel(folder) else { return Vec::new() };
    let mut items: Vec<(String, String, &'static str)> = std::fs::read_dir(media_dir().join(rel))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if !e.metadata().ok()?.is_file() {
                return None;
            }
            let kind = kind_of(&path)?;
            let name = e.file_name().to_string_lossy().to_string();
            let stem = path.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            Some((stem, format!("{folder}/{name}"), kind))
        })
        .collect();
    items.sort();
    items.into_iter().map(|(_, id, kind)| (id, kind)).collect()
}

fn files_in(dir: &Path, folder: Option<&str>, thumbs: &Path) -> Vec<MediaItem> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let meta = entry.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let kind = kind_of(&path)?;
            let file = entry.file_name().to_string_lossy().to_string();
            let id = match folder {
                Some(f) => format!("{f}/{file}"),
                None => file,
            };
            let st = stamp(&meta);
            let key = thumb_key(&id, &st);
            let thumb_path = thumbs.join(format!("{key}.jpg"));
            let meta_json = std::fs::read_to_string(thumbs.join(format!("{key}.json")))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok());
            Some(MediaItem {
                name: path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| id.clone()),
                id,
                kind,
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                stamp: st,
                thumb: thumb_path.exists().then(|| thumb_path.to_string_lossy().to_string()),
                meta: meta_json,
                folder: folder.map(str::to_string),
            })
        })
        .collect()
}

/// Save a thumbnail (JPEG bytes) and its info, made by the frontend.
#[tauri::command]
pub fn save_thumb(app: AppHandle, id: String, stamp: String, jpeg: Vec<u8>, meta: serde_json::Value) -> Option<String> {
    let thumbs = thumb_dir(&app);
    let key = thumb_key(&id, &stamp);
    let path = thumbs.join(format!("{key}.jpg"));
    std::fs::write(&path, jpeg).ok()?;
    let _ = std::fs::write(thumbs.join(format!("{key}.json")), meta.to_string());
    Some(path.to_string_lossy().to_string())
}

/// Open the Windows file picker and copy the chosen files into the media folder (or into a
/// presentation folder). Returns the ids of the copied files.
#[tauri::command]
pub async fn add_media(app: AppHandle, folder: Option<String>) -> Vec<String> {
    let all: Vec<&str> = IMAGE.iter().chain(VIDEO).chain(SHADER).chain(SCENE).chain(MODEL).copied().collect();
    // The picker must appear in front even though the click came from the desktop.
    crate::foreground::allow();
    let picked = app
        .dialog()
        .file()
        .set_title("Add media to Substrate:.")
        .add_filter("Images, videos, shaders, scenes, 3D models", &all)
        .add_filter("Images", IMAGE)
        .add_filter("Videos", VIDEO)
        .add_filter("Shaders", SHADER)
        .add_filter("Scenes (JS)", SCENE)
        .add_filter("3D models (glb, gltf)", MODEL)
        .blocking_pick_files();
    let Some(files) = picked else { return Vec::new() };
    let sub = folder.as_deref().and_then(safe_rel).filter(|p| p.components().count() == 1);
    let dir = match &sub {
        Some(p) => media_dir().join(p),
        None => media_dir(),
    };
    let prefix = sub.as_ref().map(|_| format!("{}/", folder.as_deref().unwrap_or_default())).unwrap_or_default();
    let mut added = Vec::new();
    for f in files {
        let Ok(src) = f.into_path() else { continue };
        let Some(name) = src.file_name().map(|n| n.to_string_lossy().to_string()) else { continue };
        let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        // A .gltf (and the files it points at) goes in as one packed .glb.
        let packed = if src.extension().is_some_and(|e| e.eq_ignore_ascii_case("gltf")) {
            match crate::gltf_pack::pack(&src) {
                Ok(bytes) => Some(bytes),
                Err(e) => {
                    eprintln!("[substrate] couldn't pack {}: {e} (copied as it is)", src.display());
                    None
                }
            }
        } else {
            None
        };
        let name = if packed.is_some() { format!("{stem}.glb") } else { name };
        // Don't overwrite: "name (2).ext" if needed.
        let mut dest = dir.join(&name);
        let ext = if packed.is_some() { ".glb".to_string() } else { src.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default() };
        let mut n = 2;
        while dest.exists() {
            if same_file(&src, &dest) {
                break;
            }
            dest = dir.join(format!("{stem} ({n}){ext}"));
            n += 1;
        }
        if !dest.exists() {
            let ok = match &packed {
                Some(bytes) => std::fs::write(&dest, bytes).is_ok(),
                None => std::fs::copy(&src, &dest).is_ok(),
            };
            if !ok {
                continue;
            }
        }
        added.push(format!("{prefix}{}", dest.file_name().unwrap().to_string_lossy()));
    }
    added
}

/// The `media` protocol: http://media.localhost/<file name> serves files from the
/// media folder (only that folder, by name). Unlike the built-in asset protocol it
/// sends CORS headers on every response, including the partial (range) responses
/// videos use, so the wallpaper can draw video frames into WebGL and thumbnails.
pub fn serve(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    use tauri::http::Response;

    let respond = |status: u16| {
        Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };

    let raw = request.uri().path().trim_start_matches('/');
    let name = percent_decode(raw);
    // A file in the media folder or one of its presentation folders, nothing else.
    let Some(rel) = safe_rel(&name) else { return respond(404) };
    let path = media_dir().join(rel);
    let Ok(mut file) = std::fs::File::open(&path) else { return respond(404) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mime = mime_of(&path);

    let base = |status: u16| {
        Response::builder()
            .status(status)
            .header("Content-Type", mime)
            .header("Accept-Ranges", "bytes")
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
            .header("Cache-Control", "no-cache")
    };

    let range = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, len));

    match range {
        Some((start, end)) => {
            // Cap each piece so a long video never loads into memory at once.
            const MAX: u64 = 4 * 1024 * 1024;
            let end = end.min(start + MAX - 1);
            let mut buf = Vec::with_capacity((end - start + 1) as usize);
            if file.seek(SeekFrom::Start(start)).is_err()
                || (&mut file).take(end - start + 1).read_to_end(&mut buf).is_err()
            {
                return respond(500);
            }
            base(206)
                .header("Content-Range", format!("bytes {start}-{end}/{len}"))
                .header("Content-Length", buf.len().to_string())
                .body(buf)
                .unwrap()
        }
        None if request.headers().contains_key("range") => Response::builder()
            .status(416)
            .header("Content-Range", format!("bytes */{len}"))
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap(),
        None => {
            let mut buf = Vec::with_capacity(len as usize);
            if file.read_to_end(&mut buf).is_err() {
                return respond(500);
            }
            base(200).header("Content-Length", buf.len().to_string()).body(buf).unwrap()
        }
    }
}

/// "bytes=START-END", "bytes=START-" or "bytes=-SUFFIX" (first range only).
fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    let (start, end) = if a.is_empty() {
        let suffix: u64 = b.parse().ok()?;
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()?.min(len - 1) };
        (start, end)
    };
    (start <= end && start < len).then_some((start, end))
}

/// For gltf_pack: uris inside a .gltf are percent-encoded too.
pub fn percent_decode_pub(s: &str) -> String {
    percent_decode(s)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(v) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn mime_of(path: &Path) -> &'static str {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "js" | "mjs" => "text/javascript",
        "glsl" | "frag" => "text/plain; charset=utf-8",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        _ => "application/octet-stream",
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(x), Ok(y)) => x.len() == y.len() && x.modified().ok() == y.modified().ok(),
        _ => false,
    }
}
