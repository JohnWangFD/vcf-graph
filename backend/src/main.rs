#[allow(dead_code)]
mod logyaml;
mod layout;
mod community;

use hyper::service::{make_service_fn, service_fn};
use hyper::{Body, Method, Request, Response, Server, StatusCode};
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use walkdir::WalkDir;

#[derive(RustEmbed)]
#[folder = "../dist"]
struct DistAssets;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Phone { pub r#type: String, pub value: String }
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Email { pub r#type: String, pub value: String }
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Address { pub r#type: String, pub value: String }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CompactContact {
    pub id: String,
    pub uid: String,
    #[serde(default)]
    pub has_uid: bool,
    pub name: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    pub nickname: String,
    pub org: String,
    pub title: String,
    pub categories: Vec<String>,
    pub photo_url: Option<String>,
    #[serde(default)]
    pub bday: String,
    #[serde(default)]
    pub anniversary: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub phones: Vec<Phone>,
    #[serde(default)]
    pub emails: Vec<Email>,
    #[serde(default)]
    pub addresses: Vec<Address>,
    #[serde(default)]
    pub private_fields: Vec<PrivateField>,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Deserialize)]
pub struct PhotoUpload {
    #[serde(default)]
    pub b64: String,
    #[serde(rename = "type", default)]
    pub photo_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PrivateField {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contact {
    pub id: String,
    pub uid: String,
    #[serde(default)]
    pub has_uid: bool,
    pub file_path: String,
    /// Raw structured-name (N) value, kept verbatim so saves do not drop it.
    #[serde(default)]
    pub n: String,
    pub name: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    pub org: String,
    pub dept: String,
    pub title: String,
    pub role: String,
    pub nickname: String,
    pub note: String,
    pub url: String,
    pub bday: String,
    pub anniversary: String,
    pub photo: String,
    pub phones: Vec<Phone>,
    pub emails: Vec<Email>,
    pub addresses: Vec<Address>,
    pub categories: Vec<String>,
    pub related: Vec<String>,
    #[serde(default)]
    pub private_fields: Vec<PrivateField>,
    pub extras: Vec<String>,
    // raw preserved for photo serving
    pub photo_b64: Option<String>,
    pub photo_type: Option<String>,
    #[serde(default)]
    pub hidden: bool,
}

/// Minimal payload for creating a card from the "+ New" row.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct NewContact {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    #[serde(default)]
    pub nickname: String,
    #[serde(default)]
    pub org: String,
    #[serde(default)]
    pub dept: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub bday: String,
    #[serde(default)]
    pub categories: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub label: String,
    pub photo_url: Option<String>,
    pub org: Option<String>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

struct AppState {
    start: PathBuf,
    root: PathBuf,
    db: HashMap<String, Contact>,
    dist_dir: Option<PathBuf>,
    last_heartbeat: Option<std::time::Instant>,
}

type State = Arc<Mutex<AppState>>;

fn unfold_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(last) = lines.last_mut() {
                last.push_str(&line[1..]);
            }
        } else {
            lines.push(line.to_string());
        }
    }
    lines
}

/// Short, stable version tag for a photo, used to bust browser/canvas caches.
fn photo_version(b64: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    b64.hash(&mut h);
    format!("{:08x}", (h.finish() & 0xffff_ffff) as u32)
}

/// Photo endpoint URL for a contact, versioned so a replaced photo reloads.
fn photo_url_for(uid: &str, b64: Option<&String>) -> Option<String> {
    b64.map(|b| format!("/api/photo/{}?v={}", uid, photo_version(b)))
}

fn split_n(n: &str) -> (String, String, String, String, String) {
    let mut parts = n.splitn(5, ';');
    let family = parts.next().unwrap_or("").trim().to_string();
    let given = parts.next().unwrap_or("").trim().to_string();
    let additional = parts.next().unwrap_or("").trim().to_string();
    let prefix = parts.next().unwrap_or("").trim().to_string();
    let suffix = parts.next().unwrap_or("").trim().to_string();
    (family, given, additional, prefix, suffix)
}

fn compose_n(last: &str, first: &str, additional: &str, prefix: &str, suffix: &str) -> String {
    format!("{};{};{};{};{}", last.trim(), first.trim(), additional.trim(), prefix.trim(), suffix.trim())
}

fn compose_fn(first: &str, last: &str) -> String {
    let f = first.trim();
    let l = last.trim();
    match (f.is_empty(), l.is_empty()) {
        (true, true) => String::new(),
        (false, true) => f.to_string(),
        (true, false) => l.to_string(),
        (false, false) => format!("{} {}", f, l),
    }
}

fn is_valid_vcard_date(s: &str) -> bool {
    let s = s.trim();
    if s.is_empty() { return true; }
    if s.to_lowercase().starts_with("text=") { return s.len() > 5; }
    let bytes = s.as_bytes();
    let is_digit = |b: u8| b.is_ascii_digit();
    // YYYY-MM-DD
    if bytes.len() == 10 && is_digit(bytes[0]) && is_digit(bytes[1]) && is_digit(bytes[2]) && is_digit(bytes[3])
        && bytes[4] == b'-' && is_digit(bytes[5]) && is_digit(bytes[6]) && bytes[7] == b'-' && is_digit(bytes[8]) && is_digit(bytes[9]) {
        return true;
    }
    // YYYYMMDD
    if bytes.len() == 8 && bytes.iter().all(|b| is_digit(*b)) { return true; }
    // YYYY-MM-DDTHH:MM[:SS][Z|+HH:MM|+HHMM|-HH:MM|-HHMM]
    if bytes.len() >= 16 && bytes.len() <= 25
        && is_digit(bytes[0]) && is_digit(bytes[1]) && is_digit(bytes[2]) && is_digit(bytes[3])
        && bytes[4] == b'-' && is_digit(bytes[5]) && is_digit(bytes[6]) && bytes[7] == b'-' && is_digit(bytes[8]) && is_digit(bytes[9])
        && (bytes[10] == b'T' || bytes[10] == b't')
        && is_digit(bytes[11]) && is_digit(bytes[12]) && bytes[13] == b':' && is_digit(bytes[14]) && is_digit(bytes[15]) {
        return true;
    }
    // --MM-DD or --MMDD (vCard 4.0)
    if s.starts_with("--") {
        let rest = &s[2..];
        let rb = rest.as_bytes();
        if rb.len() == 5 && is_digit(rb[0]) && is_digit(rb[1]) && rb[2] == b'-' && is_digit(rb[3]) && is_digit(rb[4]) { return true; }
        if rb.len() == 4 && rb.iter().all(|b| is_digit(*b)) { return true; }
    }
    // ---DD
    if s.starts_with("---") {
        let rest = &s[3..];
        return rest.len() == 2 && rest.as_bytes().iter().all(|b| b.is_ascii_digit());
    }
    false
}

/// Returns (first, last) from N, falling back to FN.
fn name_parts_from_n_and_fn(n: &str, fn_name: &str) -> (String, String) {
    let (family, given, _add, _pre, _suf) = split_n(n);
    if !family.is_empty() || !given.is_empty() {
        return (given, family);
    }
    let fn_name = fn_name.trim();
    if fn_name.is_empty() {
        return (String::new(), String::new());
    }
    if let Some(idx) = fn_name.rfind(char::is_whitespace) {
        let first = fn_name[..idx].trim().to_string();
        let last = fn_name[idx..].trim().to_string();
        if !first.is_empty() && !last.is_empty() {
            return (first, last);
        }
    }
    (String::new(), fn_name.to_string())
}

fn unescape_vcard_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some('\\') => out.push('\\'),
                Some(',') => out.push(','),
                Some(';') => out.push(';'),
                Some(other) => { out.push('\\'); out.push(other); }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_vcard(path: &PathBuf) -> Option<Contact> {
    let raw = fs::read_to_string(path).ok()?;
    parse_vcard_str(&raw, path.as_path())
}

fn parse_vcard_str(raw: &str, path: &Path) -> Option<Contact> {
    let lines = unfold_lines(raw);

    let mut uid = String::new();
    let mut n = String::new();
    let mut fn_name = String::new();
    let mut nickname = String::new();
    let mut org = String::new();
    let mut dept = String::new();
    let mut title = String::new();
    let mut role = String::new();
    let mut categories: Vec<String> = Vec::new();
    let mut emails: Vec<Email> = Vec::new();
    let mut phones: Vec<Phone> = Vec::new();
    let mut addresses: Vec<Address> = Vec::new();
    let mut photo_b64 = None;
    let mut photo_type = None;
    let mut bday = String::new();
    let mut anniversary = String::new();
    let mut note = String::new();
    let mut url = String::new();
    let mut related: Vec<String> = Vec::new();
    let mut private_fields: Vec<PrivateField> = Vec::new();
    let mut extras: Vec<String> = Vec::new();

    for line in &lines {
        if line.trim().is_empty() { continue; }
        let (keypart, value) = match line.split_once(':') {
            Some(x) => x,
            None => continue,
        };
        let key_upper = keypart.to_uppercase();
        let key_name = key_upper.split(';').next().unwrap_or("").trim();

        // type extraction helper
        let types: Vec<String> = {
            let mut t = Vec::new();
            if key_upper.contains("TYPE=") {
                if let Some(v) = key_upper.split("TYPE=").nth(1) {
                    for part in v.split(';') {
                        for sub in part.split(',') {
                            let s = sub.trim().to_lowercase();
                            if !s.is_empty() && !s.contains('=') { t.push(s); }
                        }
                    }
                }
            }
            t
        };

        match key_name {
            "UID" => uid = value.trim().to_string(),
            "FN" => { if fn_name.is_empty() { fn_name = value.trim().to_string(); } }
            "N" => n = value.trim().to_string(),
            "NICKNAME" => nickname = value.trim().to_string(),
            "ORG" => {
                let seg: Vec<&str> = value.split(';').collect();
                org = seg.get(0).unwrap_or(&"").trim().to_string();
                dept = seg.get(1).unwrap_or(&"").trim().to_string();
            }
            "TITLE" => title = value.trim().to_string(),
            "ROLE" => role = value.trim().to_string(),
            "CATEGORIES" => {
                for c in value.split(',') {
                    let c = c.trim();
                    if !c.is_empty() { categories.push(c.to_string()); }
                }
            }
            "EMAIL" => {
                let v = value.trim().replace("mailto:", "");
                let ty = if types.is_empty() { "other".to_string() } else { types.join("/") };
                emails.push(Email { r#type: ty, value: v });
            }
            "TEL" => {
                let v = value.trim().replace("tel:", "");
                let ty = if types.is_empty() { "other".to_string() } else { types.join("/") };
                phones.push(Phone { r#type: ty, value: v });
            }
            "ADR" => {
                let seg: Vec<&str> = value.split(';').collect();
                let text = [seg.get(2), seg.get(3), seg.get(4), seg.get(5), seg.get(6)]
                    .iter().filter_map(|x| *x).map(|x| x.trim()).filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ");
                if !text.is_empty() {
                    let ty = if types.is_empty() { "other".to_string() } else { types.join("/") };
                    addresses.push(Address { r#type: ty, value: text });
                }
            }
            "BDAY" => bday = value.trim().to_string(),
            "ANNIVERSARY" => anniversary = value.trim().to_string(),
            "NOTE" => note = unescape_vcard_text(value.trim()),
            "URL" => url = value.trim().to_string(),
            "PHOTO" => {
                let v = value.trim();
                photo_b64 = Some(v.to_string());
                if key_upper.contains("TYPE=") {
                    if let Some(t) = key_upper.split("TYPE=").nth(1) {
                        let t = t.split(';').next().unwrap_or("").trim();
                        photo_type = Some(t.to_lowercase().replace("image/", ""));
                    }
                }
                if photo_type.is_none() { photo_type = Some("jpeg".to_string()); }
            }
            "RELATED" | "X-ABRELATEDNAMES" => {
                related.push(value.trim().to_string());
            }
            "VERSION" | "BEGIN" | "END" | "REV" => {}
            k if k.starts_with("X-") => {
                private_fields.push(PrivateField { key: key_name.to_string(), value: value.trim().to_string() });
            }
            _ => {
                extras.push(line.clone());
            }
        }
    }

    let has_uid = !uid.trim().is_empty();
    if uid.is_empty() {
        uid = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
    }
    if fn_name.is_empty() {
        fn_name = uid.clone();
    }
    categories = categories.into_iter().collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    // dedup categories
    let mut seen = std::collections::HashSet::new();
    categories.retain(|c| seen.insert(c.clone()));

    let photo_url = photo_url_for(&uid, photo_b64.as_ref());
    let (first_name, last_name) = name_parts_from_n_and_fn(&n, &fn_name);

    let hidden = path.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with('.')).unwrap_or(false);
    Some(Contact {
        id: uid.clone(),
        uid,
        has_uid,
        file_path: path.to_string_lossy().to_string(),
        n,
        name: fn_name,
        first_name,
        last_name,
        org,
        dept,
        title,
        role,
        nickname,
        note,
        url,
        bday,
        anniversary,
        photo: photo_url.unwrap_or_default(),
        phones,
        emails,
        addresses,
        categories,
        related,
        private_fields,
        extras,
        photo_b64,
        photo_type,
        hidden,
    })
}

/// Random UUID v4. Uses the kernel entropy pool; falls back to a hashed
/// time/pid/counter mix if /dev/urandom cannot be read.
fn generate_uuid_v4() -> String {
    use std::io::Read;
    let mut bytes = [0u8; 16];
    let from_urandom = std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .is_ok();
    if !from_urandom {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let count = COUNTER.fetch_add(1, Ordering::Relaxed);
        let mut seed = |salt: u64| {
            let mut h = DefaultHasher::new();
            now.hash(&mut h);
            std::process::id().hash(&mut h);
            count.hash(&mut h);
            salt.hash(&mut h);
            h.finish()
        };
        bytes[0..8].copy_from_slice(&seed(1).to_le_bytes());
        bytes[8..16].copy_from_slice(&seed(2).to_le_bytes());
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
    )
}

/// Replace (or insert) the UID line without touching the rest of the vCard.
fn set_uid_line(raw: &str, uid: &str) -> String {
    let crlf = raw.contains("\r\n");
    let nl = if crlf { "\r\n" } else { "\n" };
    let lines: Vec<&str> = raw
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len() + 1);
    let mut replaced = false;
    let mut skip_continuation = false;
    let mut version_at: Option<usize> = None;
    let mut begin_at: Option<usize> = None;
    for line in lines {
        let continuation = line.starts_with(' ') || line.starts_with('\t');
        if skip_continuation && continuation {
            continue;
        }
        skip_continuation = false;
        if !continuation {
            let upper = line.to_uppercase();
            let key = upper
                .split(':')
                .next()
                .unwrap_or("")
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            if key == "UID" && !replaced {
                out.push(format!("UID:{}", uid));
                replaced = true;
                skip_continuation = true;
                continue;
            }
            if key == "VERSION" && version_at.is_none() {
                version_at = Some(out.len());
            }
            if key == "BEGIN" && begin_at.is_none() {
                begin_at = Some(out.len());
            }
        }
        out.push(line.to_string());
    }
    if !replaced {
        let at = version_at
            .map(|i| i + 1)
            .or_else(|| begin_at.map(|i| i + 1))
            .unwrap_or(0);
        out.insert(at, format!("UID:{}", uid));
    }
    out.join(nl)
}

/// Replace (or remove, when `replacement` is None) the PHOTO line without
/// touching anything else. Folded continuation lines of the old value go too.
fn rewrite_photo(raw: &str, replacement: Option<String>) -> String {
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = raw
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len() + 1);
    let mut seen = false;
    let mut skip_continuation = false;
    let mut end_at: Option<usize> = None;
    for line in lines {
        let continuation = line.starts_with(' ') || line.starts_with('\t');
        if skip_continuation && continuation {
            continue;
        }
        skip_continuation = false;
        if !continuation {
            let upper = line.to_uppercase();
            let key = upper
                .split(':')
                .next()
                .unwrap_or("")
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            if key == "PHOTO" {
                if !seen {
                    if let Some(rep) = &replacement {
                        out.push(rep.clone());
                    }
                    seen = true;
                }
                skip_continuation = true;
                continue;
            }
            if key == "END" && end_at.is_none() {
                end_at = Some(out.len());
            }
        }
        out.push(line.to_string());
    }
    if !seen {
        if let Some(rep) = replacement {
            let at = end_at.unwrap_or(out.len());
            out.insert(at, rep);
        }
    }
    out.join(nl)
}

fn expand_tilde(input: &str, home: &Path) -> PathBuf {
    if input == "~" { return home.to_path_buf(); }
    if let Some(rest) = input.strip_prefix("~/") { return home.join(rest); }
    PathBuf::from(input)
}

fn config_file_new() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("vcfgraph").join("config.json"))
}

fn config_file_old() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("kingraph").join("config.json"))
}

fn load_saved_root() -> Option<PathBuf> {
    if let Some(path) = config_file_new() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(r) = v.get("root").and_then(|x| x.as_str()) {
                    return Some(PathBuf::from(r));
                }
            }
        }
    }
    if let Some(path) = config_file_old() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(r) = v.get("root").and_then(|x| x.as_str()) {
                    return Some(PathBuf::from(r));
                }
            }
        }
    }
    None
}

fn save_saved_root(root: &Path) -> std::io::Result<()> {
    let Some(path) = config_file_new() else { return Ok(()) };
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir)?; }
    let body = serde_json::json!({ "root": root.to_string_lossy() }).to_string();
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, body)?;
    std::fs::rename(tmp, path)
}

fn choose_start_root(
    cli: Option<String>,
    env_dir: Option<String>,
    saved: Option<PathBuf>,
    home: &Path,
) -> Result<PathBuf, String> {
    // Explicit choices must exist; the default is created.
    if let Some(raw) = cli.or(env_dir) {
        let p = expand_tilde(&raw, home);
        let canon = std::fs::canonicalize(&p)
            .map_err(|_| format!("vault folder not found: {}", p.display()))?;
        if !canon.is_dir() { return Err(format!("not a directory: {}", canon.display())); }
        return Ok(canon);
    }
    if let Some(saved) = saved {
        if let Ok(canon) = std::fs::canonicalize(&saved) {
            if canon.is_dir() { return Ok(canon); }
        }
    }
    let default = home.join("Contacts");
    std::fs::create_dir_all(&default)
        .map_err(|e| format!("cannot create {}: {}", default.display(), e))?;
    std::fs::canonicalize(&default).map_err(|e| format!("cannot resolve {}: {}", default.display(), e))
}

#[derive(Clone, Debug, Default)]
struct CliArgs {
    dir: Option<String>,
    dist: Option<String>,
    open: bool,
    host: Option<String>,
    port: Option<u16>,
    browser_args: Option<String>,
}

fn usage() -> String {
    "usage: vcfgraph [--dir PATH] [--dist DIR] [--open] [--host HOST] [--port PORT] [--browser-args ARGS] [PATH]\n\n\
     Scans PATH recursively for .vcf cards. Without an argument it uses\n\
     $VCFGRAPH_DIR (or $KINGRAPH_DIR), then the last used folder, then ~/Contacts.\n\
     --dist DIR          Serve frontend static files from DIR ($VCFGRAPH_DIST or $KINGRAPH_DIST).\n\
     --open              Open the UI in an independent app window (falls back to default browser).\n\
     --host HOST         Listen address (default: 127.0.0.1; use 0.0.0.0 for LAN/remote access).\n\
     --port PORT         Listen port (default: 8090, 0 = auto).\n\
     --browser-args ARGS Extra args passed to Chromium/Chrome when --open is used.\n"
        .to_string()
}

/// Parses CLI args.
fn parse_cli_args() -> Result<CliArgs, String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut out = CliArgs::default();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "-h" || a == "--help" {
            print!("{}", usage());
            std::process::exit(0);
        } else if a == "--dir" {
            let Some(v) = args.get(i + 1) else { return Err(format!("--dir needs a path\n\n{}", usage())); };
            out.dir = Some(v.clone());
            i += 2;
            continue;
        } else if let Some(v) = a.strip_prefix("--dir=") {
            out.dir = Some(v.to_string());
        } else if a == "--dist" {
            let Some(v) = args.get(i + 1) else { return Err(format!("--dist needs a path\n\n{}", usage())); };
            out.dist = Some(v.clone());
            i += 2;
            continue;
        } else if let Some(v) = a.strip_prefix("--dist=") {
            out.dist = Some(v.to_string());
        } else if a == "--open" {
            out.open = true;
        } else if a == "--host" {
            let Some(v) = args.get(i + 1) else { return Err(format!("--host needs an address\n\n{}", usage())); };
            out.host = Some(v.clone());
            i += 2;
            continue;
        } else if let Some(v) = a.strip_prefix("--host=") {
            out.host = Some(v.to_string());
        } else if a == "--port" {
            let Some(v) = args.get(i + 1) else { return Err(format!("--port needs a number\n\n{}", usage())); };
            out.port = Some(v.parse::<u16>().map_err(|_| format!("invalid port: {}\n\n{}", v, usage()))?);
            i += 2;
            continue;
        } else if let Some(v) = a.strip_prefix("--port=") {
            out.port = Some(v.parse::<u16>().map_err(|_| format!("invalid port: {}\n\n{}", v, usage()))?);
        } else if a == "--browser-args" {
            let Some(v) = args.get(i + 1) else { return Err(format!("--browser-args needs a value\n\n{}", usage())); };
            out.browser_args = Some(v.clone());
            i += 2;
            continue;
        } else if let Some(v) = a.strip_prefix("--browser-args=") {
            out.browser_args = Some(v.to_string());
        } else if a.starts_with('-') {
            return Err(format!("unknown option: {}\n\n{}", a, usage()));
        } else if out.dir.is_none() {
            out.dir = Some(a.clone());
        } else {
            return Err(format!("unexpected argument: {}\n\n{}", a, usage()));
        }
        i += 1;
    }
    Ok(out)
}

fn legacy_uid_to_hyphenated(uid: &str) -> Option<String> {
    if uid.len() != 36 || uid.contains('-') {
        return None;
    }
    if !uid.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    let mut chars: Vec<char> = uid.chars().collect();
    for idx in [8usize, 13, 18, 23] {
        if let Some(ch) = chars.get_mut(idx) { *ch = '-'; }
    }
    let new_uid: String = chars.into_iter().collect();
    if new_uid == uid { None } else { Some(new_uid) }
}

fn migrate_legacy_uid(attachments_base: &Path, c: Contact) -> Contact {
    let Some(new_uid) = legacy_uid_to_hyphenated(&c.uid) else { return c };
    let old_uid = c.uid.clone();
    let old_path = PathBuf::from(&c.file_path);
    let Some(parent) = old_path.parent() else { return c };
    let new_path = parent.join(format!("{}.vcf", new_uid));
    if new_path.exists() {
        eprintln!("uid migration skipped (target vcf exists): {} -> {}", old_uid, new_uid);
        return c;
    }
    let new_att = person_attachments_dir(attachments_base, &new_uid);
    if new_att.exists() {
        eprintln!("uid migration skipped (target attachment dir exists): {} -> {}", old_uid, new_uid);
        return c;
    }
    if safe_attachment_name(&new_uid).is_err() {
        eprintln!("uid migration skipped (unsafe target uid): {} -> {}", old_uid, new_uid);
        return c;
    }

    let mut updated = c.clone();
    updated.uid = new_uid.clone();
    updated.id = new_uid.clone();
    updated.has_uid = true;
    updated.file_path = new_path.to_string_lossy().to_string();
    let content = serialize_vcard(&updated);
    if let Err(e) = fs::write(&new_path, content) {
        eprintln!("uid migration write failed {} -> {}: {}", old_uid, new_uid, e);
        return c;
    }
    if let Err(e) = move_attachments_dir(attachments_base, &old_uid, &new_uid) {
        eprintln!("uid migration attachment move failed {} -> {}: {}", old_uid, new_uid, e);
        let _ = fs::remove_file(&new_path);
        return c;
    }
    if old_path != new_path {
        if let Err(e) = fs::remove_file(&old_path) {
            eprintln!("uid migration old vcf remove failed {} -> {}: {}", old_uid, new_uid, e);
            let _ = fs::remove_file(&new_path);
            let _ = move_attachments_dir(attachments_base, &new_uid, &old_uid);
            return c;
        }
    }
    eprintln!("uid migrated: {} -> {}", old_uid, new_uid);
    updated
}

/// One log line per duplicated UID, listing every file that carries it:
/// `/path/a.vcf /path/b.vcf duplicate uid in scan`.
fn duplicate_uid_log_lines(uid_paths: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    let mut groups: Vec<Vec<String>> = uid_paths
        .values()
        .filter(|paths| paths.len() > 1)
        .cloned()
        .collect();
    for paths in &mut groups {
        paths.sort();
    }
    groups.sort();
    groups
        .into_iter()
        .map(|paths| format!("{} duplicate uid in scan", paths.join(" ")))
        .collect()
}

/// Gives a card without a UID a fresh one and renames its file to `<UID>.vcf`,
/// moving any stem-named attachments folder along with it. Cards that already
/// have a UID are returned unchanged. If the existing filename is itself a
/// UUID, it is adopted so the file and attachments keep their paths.
fn ensure_uid(attachments_base: &Path, c: Contact, taken: &HashMap<String, Contact>) -> Contact {
    if c.has_uid && !c.uid.trim().is_empty() {
        return c;
    }
    let old_path = PathBuf::from(&c.file_path);
    let Some(parent) = old_path.parent() else {
        eprintln!("uid add skipped (no parent dir): {}", old_path.display());
        return c;
    };
    let stem = old_path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let adopt = is_safe_attachment_owner_id(&stem)
        && !stem.starts_with('_')
        && !taken.contains_key(&stem);

    let new_uid = if adopt {
        stem.clone()
    } else {
        let mut chosen = String::new();
        let mut guard = 0;
        loop {
            let candidate = generate_uuid_v4();
            let candidate_path = parent.join(format!("{}.vcf", candidate));
            if taken.contains_key(&candidate)
                || candidate_path.exists()
                || person_attachments_dir(attachments_base, &candidate).exists()
            {
                guard += 1;
                if guard >= 16 {
                    eprintln!("uid add skipped (no free target): {}", old_path.display());
                    return c;
                }
                continue;
            }
            chosen = candidate;
            break;
        }
        chosen
    };

    let new_path = parent.join(format!("{}.vcf", new_uid));
    let raw = match fs::read_to_string(&old_path) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("uid add read failed {}: {}", old_path.display(), e);
            return c;
        }
    };
    if let Err(e) = fs::write(&new_path, set_uid_line(&raw, &new_uid)) {
        eprintln!("uid add write failed {} -> {}: {}", old_path.display(), new_path.display(), e);
        return c;
    }
    if old_path != new_path {
        if let Err(e) = move_attachments_dir(attachments_base, &stem, &new_uid) {
            let _ = fs::remove_file(&new_path);
            eprintln!(
                "uid add attachment move failed {} -> {}: {}",
                stem, new_uid, e
            );
            return c;
        }
        if let Err(e) = fs::remove_file(&old_path) {
            let _ = fs::remove_file(&new_path);
            let _ = move_attachments_dir(attachments_base, &new_uid, &stem);
            eprintln!("uid add old vcf remove failed {}: {}", old_path.display(), e);
            return c;
        }
    }

    let mut updated = c;
    updated.uid = new_uid.clone();
    updated.id = new_uid.clone();
    updated.has_uid = true;
    updated.file_path = new_path.to_string_lossy().to_string();
    eprintln!("uid added: {} -> {}", old_path.display(), new_path.display());
    updated
}

fn load_all(scan_root: &Path, attachments_base: &Path) -> HashMap<String, Contact> {
    let mut map = HashMap::new();
    let mut uid_paths: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for entry in WalkDir::new(scan_root).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        let is_hidden = path.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with('.')).unwrap_or(false);
        if path.extension().map(|e| e == "vcf").unwrap_or(false) {
            if let Some(c) = parse_vcard(&path.to_path_buf()) {
                let c = if is_hidden {
                    c
                } else {
                    let c = migrate_legacy_uid(attachments_base, c);
                    ensure_uid(attachments_base, c, &map)
                };
                uid_paths.entry(c.uid.clone()).or_default().push(c.file_path.clone());
                if map.contains_key(&c.uid) {
                    continue;
                }
                map.insert(c.uid.clone(), c);
            }
        }
    }
    for line in duplicate_uid_log_lines(&uid_paths) {
        eprintln!("{}", line);
    }
    map
}

fn normalize_categories (raw: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for cat in raw {
        let cleaned = cat.replace(',', " ").trim().to_string();
        if !cleaned.is_empty() && seen.insert(cleaned.clone()) {
            out.push(cleaned);
        }
    }
    out
}

/// Builds a fresh card from the "+ New" payload. Returns None when the name is
/// blank, so the caller can answer 400 without generating a file.
fn new_contact_from (uid: String, file_path: PathBuf, p: &NewContact) -> Option<Contact> {
    let mut first = p.first_name.trim().to_string();
    let mut last = p.last_name.trim().to_string();
    let mut name = p.name.trim().to_string();
    if first.is_empty() && last.is_empty() {
        if name.is_empty() {
            return None;
        }
        let (f, l) = name_parts_from_n_and_fn("", &name);
        first = f;
        last = l;
    }
    if name.is_empty() {
        name = compose_fn(&first, &last);
    }
    if name.is_empty() {
        return None;
    }
    let n = compose_n(&last, &first, "", "", "");
    Some(Contact {
        id: uid.clone(),
        uid,
        has_uid: true,
        file_path: file_path.to_string_lossy().to_string(),
        n,
        name,
        first_name: first,
        last_name: last,
        org: p.org.trim().to_string(),
        dept: p.dept.trim().to_string(),
        title: p.title.trim().to_string(),
        role: p.role.trim().to_string(),
        nickname: p.nickname.trim().to_string(),
        note: p.note.trim().to_string(),
        url: p.url.trim().to_string(),
        bday: p.bday.trim().to_string(),
        anniversary: String::new(),
        photo: String::new(),
        phones: Vec::new(),
        emails: Vec::new(),
        addresses: Vec::new(),
        categories: normalize_categories(&p.categories),
        related: Vec::new(),
        private_fields: Vec::new(),
        extras: Vec::new(),
        photo_b64: None,
        photo_type: None,
        hidden: false,
    })
}

fn fold_vcard_line(line: &str) -> String {
    let bytes = line.as_bytes();
    if bytes.len() <= 75 { return format!("{}\r\n", line); }
    let mut out = String::new();
    let mut start = 0usize;
    let mut first = true;
    while start < bytes.len() {
        let limit = if first { 75usize } else { 74usize }; // continuation line has leading space
        let mut end = std::cmp::min(start + limit, bytes.len());
        while end > start && (end < bytes.len()) && !line.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            end = std::cmp::min(start + limit, bytes.len());
            while end < bytes.len() && !line.is_char_boundary(end) { end += 1; }
        }
        if !first { out.push(' '); }
        out.push_str(&line[start..end]);
        out.push_str("\r\n");
        start = end;
        first = false;
    }
    out
}

fn push_v3_line(out: &mut String, line: String) {
    out.push_str(&fold_vcard_line(&line));
}

fn serialize_vcard(c: &Contact) -> String {
    let (_family, _given, additional, prefix, suffix) = split_n(&c.n);
    let (first, last) = if !c.first_name.trim().is_empty() || !c.last_name.trim().is_empty() {
        (c.first_name.trim().to_string(), c.last_name.trim().to_string())
    } else {
        name_parts_from_n_and_fn(&c.n, &c.name)
    };
    let fn_name = {
        let f = compose_fn(&first, &last);
        if !f.is_empty() { f } else { c.name.trim().to_string() }
    };
    let n_value = compose_n(&last, &first, &additional, &prefix, &suffix);
    let has_n = !last.is_empty() || !first.is_empty() || !additional.is_empty() || !prefix.is_empty() || !suffix.is_empty();

    let mut out = String::new();
    out.push_str("BEGIN:VCARD\n");
    out.push_str("VERSION:4.0\n");
    out.push_str(&format!("UID:{}\n", c.uid));
    out.push_str(&format!("FN:{}\n", fn_name));
    if !c.nickname.is_empty() { out.push_str(&format!("NICKNAME:{}\n", c.nickname)); }
    if !c.categories.is_empty() {
        out.push_str(&format!("CATEGORIES:{}\n", c.categories.join(",")));
    }
    if has_n { out.push_str(&format!("N:{}\n", n_value)); }
    if !c.org.is_empty() || !c.dept.is_empty() {
        if c.dept.is_empty() {
            out.push_str(&format!("ORG:{}\n", c.org));
        } else {
            out.push_str(&format!("ORG:{};{}\n", c.org, c.dept));
        }
    }
    if !c.title.is_empty() { out.push_str(&format!("TITLE:{}\n", c.title)); }
    if !c.role.is_empty() { out.push_str(&format!("ROLE:{}\n", c.role)); }
    for e in &c.emails {
        out.push_str(&format!("EMAIL;TYPE={}:{}\n", e.r#type.to_uppercase(), e.value));
    }
    for ph in &c.phones {
        out.push_str(&format!("TEL;TYPE={}:{}\n", ph.r#type.to_uppercase(), ph.value));
    }
    for a in &c.addresses {
        out.push_str(&format!("ADR;TYPE={}:{}\n", a.r#type.to_uppercase(), a.value));
    }
    if !c.bday.is_empty() { out.push_str(&format!("BDAY:{}\n", c.bday)); }
    if !c.anniversary.is_empty() { out.push_str(&format!("ANNIVERSARY:{}\n", c.anniversary)); }
    if !c.note.is_empty() { out.push_str(&format!("NOTE:{}\n", c.note.replace('\n', "\\n"))); }
    if !c.url.is_empty() { out.push_str(&format!("URL:{}\n", c.url)); }
    for r in &c.related {
        out.push_str(&format!("RELATED:{}\n", r));
    }
    for pf in &c.private_fields {
        let key = pf.key.trim().to_uppercase();
        let value = pf.value.trim();
        if !key.is_empty() && !value.is_empty() {
            out.push_str(&format!("{}:{}\n", key, value));
        }
    }
    if let (Some(b64), Some(ty)) = (&c.photo_b64, &c.photo_type) {
        out.push_str(&format!("PHOTO;ENCODING=b;TYPE={}:{}\n", ty.to_uppercase(), b64));
    }
    for e in &c.extras {
        out.push_str(&format!("{}\n", e));
    }
    out.push_str(&format!("REV:{}\n", chrono_now()));
    out.push_str("END:VCARD\n");
    out
}

fn serialize_vcard_v3(c: &Contact) -> String {
    let (_family, _given, additional, prefix, suffix) = split_n(&c.n);
    let (first, last) = if !c.first_name.trim().is_empty() || !c.last_name.trim().is_empty() {
        (c.first_name.trim().to_string(), c.last_name.trim().to_string())
    } else {
        name_parts_from_n_and_fn(&c.n, &c.name)
    };
    let fn_name = {
        let f = compose_fn(&first, &last);
        if !f.is_empty() { f } else { c.name.trim().to_string() }
    };
    let n_value = compose_n(&last, &first, &additional, &prefix, &suffix);
    let has_n = !last.is_empty() || !first.is_empty() || !additional.is_empty() || !prefix.is_empty() || !suffix.is_empty();

    let mut out = String::new();
    push_v3_line(&mut out, "BEGIN:VCARD".to_string());
    push_v3_line(&mut out, "VERSION:3.0".to_string());
    push_v3_line(&mut out, format!("UID:{}", c.uid));
    push_v3_line(&mut out, format!("FN:{}", fn_name));
    if !c.nickname.is_empty() { push_v3_line(&mut out, format!("NICKNAME:{}", c.nickname)); }
    if !c.categories.is_empty() { push_v3_line(&mut out, format!("CATEGORIES:{}", c.categories.join(","))); }
    if has_n { push_v3_line(&mut out, format!("N:{}", n_value)); }
    if !c.org.is_empty() || !c.dept.is_empty() {
        if c.dept.is_empty() { push_v3_line(&mut out, format!("ORG:{}", c.org)); }
        else { push_v3_line(&mut out, format!("ORG:{};{}", c.org, c.dept)); }
    }
    if !c.title.is_empty() { push_v3_line(&mut out, format!("TITLE:{}", c.title)); }
    if !c.role.is_empty() { push_v3_line(&mut out, format!("ROLE:{}", c.role)); }
    for e in &c.emails { push_v3_line(&mut out, format!("EMAIL;TYPE={}:{}", e.r#type.to_uppercase(), e.value)); }
    for ph in &c.phones { push_v3_line(&mut out, format!("TEL;TYPE={}:{}", ph.r#type.to_uppercase(), ph.value)); }
    for a in &c.addresses { push_v3_line(&mut out, format!("ADR;TYPE={}:{}", a.r#type.to_uppercase(), a.value)); }
    if !c.bday.is_empty() { push_v3_line(&mut out, format!("BDAY:{}", c.bday)); }
    if !c.anniversary.is_empty() { push_v3_line(&mut out, format!("ANNIVERSARY:{}", c.anniversary)); }
    if !c.note.is_empty() { push_v3_line(&mut out, format!("NOTE:{}", c.note.replace('\n', "\\n"))); }
    if !c.url.is_empty() { push_v3_line(&mut out, format!("URL:{}", c.url)); }
    for r in &c.related { push_v3_line(&mut out, format!("RELATED:{}", r)); }
    for pf in &c.private_fields {
        let key = pf.key.trim().to_uppercase();
        let value = pf.value.trim();
        if !key.is_empty() && !value.is_empty() { push_v3_line(&mut out, format!("{}:{}", key, value)); }
    }
    if let (Some(b64), Some(ty)) = (&c.photo_b64, &c.photo_type) {
        push_v3_line(&mut out, format!("PHOTO;ENCODING=b;TYPE={}:{}", ty.to_uppercase(), b64));
    }
    for e in &c.extras { push_v3_line(&mut out, e.clone()); }
    push_v3_line(&mut out, format!("REV:{}", chrono_now()));
    push_v3_line(&mut out, "END:VCARD".to_string());
    out
}

/// Dotted category path behind a frontend category id: cat:l1, sub:l1.l2,
/// sub2:l1.l2.l3. Returns None for ids that are not category ids.
fn category_id_path(id: &str) -> Option<&str> {
    id.strip_prefix("sub2:")
        .or_else(|| id.strip_prefix("sub:"))
        .or_else(|| id.strip_prefix("cat:"))
}

/// Contacts related to a category id, excluding hidden cards. A category owns
/// every contact whose category path equals it or continues below it, so a
/// parent includes its descendants (matching the member count in the panel).
/// `cat:__uncategorized__` is the virtual category of contacts with no tags.
fn category_related_contacts(db: &HashMap<String, Contact>, category_id: &str) -> Vec<Contact> {
    let uncategorized = category_id == "cat:__uncategorized__";
    let path = if uncategorized { None } else { category_id_path(category_id) };
    let mut out: Vec<Contact> = db
        .values()
        .filter_map(|c| {
            if c.hidden {
                return None;
            }
            if uncategorized {
                return if c.categories.is_empty() { Some(c.clone()) } else { None };
            }
            let p = path?;
            let prefix = format!("{}.", p);
            let related = c.categories.iter().any(|cat| {
                let cat = cat.trim();
                !cat.is_empty() && (cat == p || cat.starts_with(&prefix))
            });
            if related { Some(c.clone()) } else { None }
        })
        .collect();
    out.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.uid.cmp(&b.uid))
    });
    out
}

/// Concatenates vCard 3.0 cards into one file; Android contacts imports every
/// VCARD block in the bundled file.
fn build_vcard_bundle(contacts: &[Contact]) -> String {
    let mut out = String::new();
    for (i, c) in contacts.iter().enumerate() {
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&serialize_vcard_v3(c));
    }
    out
}

/// Filename-safe export name. Keeps Unicode letters and digits, collapses runs
/// of unsafe characters into `_`, and truncates by characters (not bytes).
fn sanitize_export_name(raw: &str, fallback: &str, max: usize) -> String {
    let mut s: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    while s.contains("__") {
        s = s.replace("__", "_");
    }
    let s = s.trim_matches('_').to_string();
    let mut out = if s.is_empty() { fallback.to_string() } else { s };
    if out.chars().count() > max {
        out = out.chars().take(max).collect();
    }
    out
}

/// Pushes one vCard payload to Download and opens the Android import screen.
fn adb_push_vcard_and_import(file_name: &str, content: &str) -> Result<serde_json::Value, String> {
    let tmp = std::env::temp_dir().join(format!("vcfgraph-{}-{}", std::process::id(), file_name));
    if let Err(e) = std::fs::write(&tmp, content.as_bytes()) {
        return Err(format!("write temp vcf failed: {}", e));
    }
    let remote = format!("/sdcard/Download/{}", file_name);
    let push = std::process::Command::new("adb")
        .args(["push", &tmp.to_string_lossy(), &remote])
        .output();
    let _ = std::fs::remove_file(&tmp);
    match push {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(format!("adb push failed: {}", msg));
        }
        Err(e) => return Err(format!("adb failed: {}", e)),
    }

    let mut encoded_name = String::new();
    for b in file_name.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => encoded_name.push(b as char),
            _ => encoded_name.push_str(&format!("%{:02X}", b)),
        }
    }
    let uri = format!(
        "content://com.android.externalstorage.documents/document/primary%3ADownload%2F{}",
        encoded_name
    );
    let import = std::process::Command::new("adb")
        .args([
            "shell",
            "am",
            "start",
            "-a",
            "android.intent.action.VIEW",
            "-t",
            "text/vcard",
            "-d",
            &uri,
            "--grant-read-uri-permission",
        ])
        .output();
    let (import_ok, import_msg) = match import {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            (true, stdout)
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            (false, msg)
        }
        Err(e) => (false, format!("adb failed: {}", e)),
    };
    Ok(serde_json::json!({
        "ok": true,
        "pushed": true,
        "import_started": import_ok,
        "name": file_name,
        "remote_path": remote,
        "import_message": import_msg,
    }))
}

fn chrono_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    // format YYYYMMDDTHHMMSSZ
    // approximate: use secs as fallback string
    format!("{}", secs)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

fn compute_file_hash(root: &Path) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    for entry in walkdir::WalkDir::new(root).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().map(|e| e == "vcf").unwrap_or(false) {
            path.to_string_lossy().hash(&mut hasher);
            if let Ok(meta) = std::fs::metadata(path) {
                meta.len().hash(&mut hasher);
                if let Ok(modified) = meta.modified() {
                    if let Ok(dur) = modified.duration_since(std::time::UNIX_EPOCH) {
                        dur.as_secs().hash(&mut hasher);
                    }
                }
            }
        }
    }
    format!("{:x}", hasher.finish())
}

fn cache_dir_new() -> PathBuf {
    std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir)
        .join("vcfgraph")
}

fn cache_dir_old() -> PathBuf {
    std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
        .unwrap_or_else(std::env::temp_dir)
        .join("kingraph")
}

fn root_hash(root: &Path) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    root.to_string_lossy().hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

fn positions_cache_path(root: &Path) -> PathBuf {
    cache_dir_new().join(format!("positions-{}.json", root_hash(root)))
}

fn positions_cache_path_old(root: &Path) -> PathBuf {
    cache_dir_old().join(format!("positions-{}.json", root_hash(root)))
}

fn load_positions_cache(path: &Path, hash: &str) -> Option<HashMap<String, Position>> {
    let raw = std::fs::read_to_string(path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if val.get("hash")?.as_str()? != hash { return None; }
    let pos_obj = val.get("positions")?;
    let mut map = HashMap::new();
    if let Some(obj) = pos_obj.as_object() {
        for (k, v) in obj {
            if let (Some(x), Some(y)) = (v.get("x")?.as_f64(), v.get("y")?.as_f64()) {
                map.insert(k.clone(), Position { x, y });
            }
        }
    }
    Some(map)
}

fn save_positions_cache(path: &Path, root: &Path, hash: &str, positions: &HashMap<String, Position>) {
    let mut obj = serde_json::Map::new();
    for (k, v) in positions {
        let mut p = serde_json::Map::new();
        p.insert("x".to_string(), serde_json::json!(v.x));
        p.insert("y".to_string(), serde_json::json!(v.y));
        obj.insert(k.clone(), serde_json::Value::Object(p));
    }
    let mut body = serde_json::Map::new();
    body.insert("root".to_string(), serde_json::json!(root.to_string_lossy()));
    body.insert("hash".to_string(), serde_json::json!(hash));
    body.insert("positions".to_string(), serde_json::Value::Object(obj));
    let json = serde_json::to_string(&body).unwrap_or_default();
    // atomic write
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, &json).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

fn attachments_root(base_dir: &Path) -> PathBuf {
    base_dir.join("attachments")
}

fn person_attachments_dir(base_dir: &Path, uid: &str) -> PathBuf {
    attachments_root(base_dir).join(uid)
}

fn is_safe_attachment_owner_id(id: &str) -> bool {
    let id = id.strip_prefix('_').unwrap_or(id);
    let bytes = id.as_bytes();
    if bytes.len() != 36 { return false; }
    for (i, b) in bytes.iter().enumerate() {
        let ok = match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        };
        if !ok { return false; }
    }
    true
}

fn resolve_attachment_owner(state: &State, id: &str) -> Option<(PathBuf, String)> {
    let st = state.lock().unwrap();
    if let Some(c) = st.db.get(id) {
        return Some((st.start.clone(), c.uid.clone()));
    }
    if is_safe_attachment_owner_id(id) {
        return Some((st.start.clone(), id.to_string()));
    }
    None
}

/// Validates a single attachment filename. Rejects path separators, traversal,
/// control chars, and empty names. The returned name is the trimmed original.
fn safe_attachment_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("empty name".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("invalid name".to_string());
    }
    if trimmed.chars().any(|c| c == '/' || c == '\\' || c == '\0' || c == '\n' || c == '\r') {
        return Err("invalid name".to_string());
    }
    if trimmed.contains("..") {
        // conservative: reject any .. component-like sequence
        if Path::new(trimmed).components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            return Err("invalid name".to_string());
        }
    }
    // Only a plain filename, no directories.
    if Path::new(trimmed).components().count() != 1 {
        return Err("invalid name".to_string());
    }
    Ok(trimmed.to_string())
}

/// Resolves an attachment path and ensures it stays inside the person's
/// attachment directory. The file must exist for canonicalization; use
#[derive(Debug)]
struct RecordingSession {
    owner_uid: String,
    child: std::process::Child,
    tmp_path: PathBuf,
    final_path: PathBuf,
    stderr_path: PathBuf,
    started_at: std::time::Instant,
}

static RECORDING: std::sync::Mutex<Option<RecordingSession>> = std::sync::Mutex::new(None);

fn pactl_default_sink() -> Result<String, String> {
    let out = std::process::Command::new("pactl").args(["get-default-sink"]).output()
        .map_err(|e| format!("pactl not available: {}", e))?;
    if !out.status.success() { return Err("failed to get default sink".to_string()); }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { Err("default sink is empty".to_string()) } else { Ok(s) }
}

fn format_local_timestamp(secs: i64) -> String {
    let out = std::process::Command::new("date")
        .args(["+%Y%m%d-%H%M%S", &format!("-d@{}", secs)])
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        _ => format!("{}", secs),
    }
}

fn chrono_like_timestamp() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    format_local_timestamp(now)
}

fn nix_sigint(child: &std::process::Child) -> Result<(), String> {
    let pid = child.id().to_string();
    let status = std::process::Command::new("kill").args(["-INT", &pid]).status()
        .map_err(|e| format!("failed to signal ffmpeg: {}", e))?;
    if status.success() { Ok(()) } else { Err(format!("kill -INT failed: {}", status)) }
}

fn start_audio_recording(dir: &Path, owner_uid: &str) -> Result<serde_json::Value, String> {
    let mut guard = RECORDING.lock().map_err(|_| "recording lock poisoned".to_string())?;
    if let Some(existing) = guard.as_ref() {
        return Err(format!("recording already in progress ({})", existing.owner_uid));
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("folder error: {}", e))?;
    let ts = chrono_like_timestamp();
    let filename = format!("recording-{}.m4a", ts);
    let final_path = dir.join(&filename);
    let tmp_path = dir.join(format!(".{}.tmp.m4a", filename));
    let sink = pactl_default_sink()?;
    let monitor = format!("{}.monitor", sink);
    let stderr_path = dir.join(format!(".{}.ffmpeg.log", filename));
    let stderr_file = std::fs::File::create(&stderr_path).map_err(|e| format!("log file error: {}", e))?;
    let stderr_file2 = stderr_file.try_clone().map_err(|e| format!("log file error: {}", e))?;
    // 2 tracks: 0=mic(default source), 1=speaker(monitor)
    let mut child = std::process::Command::new("ffmpeg")
        .args([
            "-nostdin", "-y",
            "-f", "pulse", "-i", "default",
            "-f", "pulse", "-i", &monitor,
            "-map", "0:a:0", "-map", "1:a:0",
            "-c:a", "aac", "-b:a", "128k",
            "-metadata:s:a:0", "title=Microphone",
            "-metadata:s:a:1", "title=Speaker",
        ])
        .arg(&tmp_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::from(stderr_file))
        .spawn()
        .map_err(|e| format!("failed to start ffmpeg: {}", e))?;
    std::thread::sleep(std::time::Duration::from_millis(300));
    if let Some(status) = child.try_wait().map_err(|e| format!("ffmpeg check failed: {}", e))? {
        let _ = std::fs::remove_file(&tmp_path);
        let log_tail = std::fs::read_to_string(&stderr_path).unwrap_or_default();
        let _ = std::fs::remove_file(&stderr_path);
        let tail = log_tail.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("ffmpeg exited immediately: {} (check mic/speaker sources). {}", status, tail));
    }
    drop(stderr_file2);
    *guard = Some(RecordingSession { owner_uid: owner_uid.to_string(), child, tmp_path, final_path, stderr_path, started_at: std::time::Instant::now() });
    Ok(serde_json::json!({ "ok": true, "ownerId": owner_uid, "file": filename, "mic": "default", "speakerMonitor": monitor }))
}

fn ffprobe_audio_stream_count(path: &Path) -> Option<usize> {
    let out = std::process::Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0"])
        .arg(path)
        .output().ok()?;
    if !out.status.success() { return None; }
    let n = String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.trim().is_empty()).count();
    Some(n)
}

fn stop_audio_recording(owner_uid: &str) -> Result<serde_json::Value, String> {
    let mut guard = RECORDING.lock().map_err(|_| "recording lock poisoned".to_string())?;
    let mut session = guard.take().ok_or_else(|| "no recording in progress".to_string())?;
    if session.owner_uid != owner_uid {
        let other = session.owner_uid.clone();
        *guard = Some(session);
        return Err(format!("recording belongs to another contact ({})", other));
    }
    let _ = nix_sigint(&session.child);
    let status = session.child.wait().map_err(|e| format!("failed to wait for ffmpeg: {}", e))?;
    let elapsed = session.started_at.elapsed().as_secs();
    let log_tail = std::fs::read_to_string(&session.stderr_path).unwrap_or_default();
    let _ = std::fs::remove_file(&session.stderr_path);
    if !session.tmp_path.exists() {
        let tail = log_tail.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        return Err(format!("recording failed (ffmpeg exit: {}). {}", status, tail));
    }
    std::fs::rename(&session.tmp_path, &session.final_path).map_err(|e| format!("save error: {}", e))?;
    let name = session.final_path.file_name().and_then(|s| s.to_str()).unwrap_or("recording.m4a").to_string();
    let audio_streams = ffprobe_audio_stream_count(&session.final_path);
    let warning = match audio_streams {
        Some(n) if n < 2 => Some(format!("recording has {} audio track(s); expected 2 (mic+speaker). Check speaker monitor source.", n)),
        None => Some("could not verify audio tracks (ffprobe missing?)".to_string()),
        _ => None,
    };
    Ok(serde_json::json!({ "ok": true, "file": name, "seconds": elapsed, "audioStreams": audio_streams, "warning": warning }))
}

/// `person_attachments_dir(...).join(safe_name)` for writes after validation.
fn resolve_attachment_path(vault_root: &Path, uid: &str, name: &str) -> Result<PathBuf, String> {
    let safe = safe_attachment_name(name)?;
    let dir = person_attachments_dir(vault_root, uid);
    let dir_canon = std::fs::canonicalize(&dir).map_err(|_| "attachment folder not found".to_string())?;
    let full = dir_canon.join(&safe);
    let canon = std::fs::canonicalize(&full).map_err(|_| "attachment not found".to_string())?;
    if !canon.starts_with(&dir_canon) {
        return Err("invalid path".to_string());
    }
    if !canon.is_file() {
        return Err("not a file".to_string());
    }
    Ok(canon)
}

fn attachment_content_type(name: &str) -> &'static str {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "md" | "markdown" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "wav" => "audio/wav",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

fn file_mtime_secs(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_matches(current: u64, expected: Option<u64>) -> bool {
    match expected {
        None => true,
        Some(want) => want == current,
    }
}

fn log_now() -> String {
    let out = std::process::Command::new("date").arg("+%Y-%m-%d %H:%M:%S").output();
    if let Ok(o) = out {
        if o.status.success() {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if !s.is_empty() {
                return s;
            }
        }
    }
    chrono_now()
}

fn attachment_log_yaml_info(vault_root: &Path, uid: &str) -> serde_json::Value {
    let dir = person_attachments_dir(vault_root, uid);
    let path = dir.join("log.yaml");
    if !path.is_file() {
        return serde_json::json!({ "exists": false, "size": 0, "mtime": 0, "preview": "" });
    }
    let content = std::fs::read_to_string(&path).unwrap_or_default();
    let meta = std::fs::metadata(&path).ok();
    serde_json::json!({
        "exists": true,
        "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
        "mtime": meta.and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0),
        "preview": logyaml::preview(&content),
    })
}

fn attachment_list_for(vault_root: &Path, uid: &str) -> serde_json::Value {
    let dir = person_attachments_dir(vault_root, uid);

    let mut files: Vec<serde_json::Value> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "log.yaml" || name == "log.yaml.bak" || name == "log.yaml.tmp" { continue; }
            if name.starts_with('.') { continue; }
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_file() { continue; }
            let meta = std::fs::metadata(&path).ok();
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mtime = meta.and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs()).unwrap_or(0);
            files.push(serde_json::json!({
                "name": name,
                "size": size,
                "mtime": mtime,
                "type": attachment_content_type(&entry.file_name().to_string_lossy()),
            }));
        }
    }
    files.sort_by(|a, b| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")));

    let rel_dir = Path::new("attachments").join(uid);
    serde_json::json!({
        "uid": uid,
        "dir": rel_dir.to_string_lossy(),
        "log_yaml": attachment_log_yaml_info(vault_root, uid),
        "files": files,
    })
}

/// Moves `attachments/<old_id>` to `attachments/<new_uid>` when the old exists
/// and the new does not. Returns Ok(true) if moved, Ok(false) if nothing to do,
/// Err("conflict") if both exist.
fn move_attachments_dir(vault_root: &Path, old_id: &str, new_uid: &str) -> Result<bool, String> {
    if old_id == new_uid { return Ok(false); }
    let old_dir = person_attachments_dir(vault_root, old_id);
    let new_dir = person_attachments_dir(vault_root, new_uid);
    if !old_dir.exists() { return Ok(false); }
    if new_dir.exists() { return Err("conflict".to_string()); }
    if let Some(parent) = new_dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&old_dir, &new_dir).map_err(|e| e.to_string())?;
    Ok(true)
}

// Place `count` items in concentric rings, returning offsets relative to a center.
// Items on a ring are spaced roughly `spacing` apart; new rings start at `start_radius`.
fn ring_offsets(count: usize, start_radius: f64, spacing: f64) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = Vec::with_capacity(count);
    if count == 0 { return out; }
    let mut placed = 0usize;
    let mut ring = 0usize;
    while placed < count && ring < 1000 {
        let r = start_radius + ring as f64 * spacing;
        let cap = if r <= 1.0 { 1 } else { ((2.0 * std::f64::consts::PI * r / spacing).floor() as usize).max(1) };
        let n = (count - placed).min(cap);
        let phase = ring as f64 * 0.5;
        for k in 0..n {
            let angle = 2.0 * std::f64::consts::PI * (k as f64) / (n as f64) + phase;
            out.push((r * angle.cos(), r * angle.sin()));
        }
        placed += n;
        ring += 1;
    }
    out
}

const PERSON_R: f64 = 22.0;   // renderer draws nodes at size * 2.2 -> radius = size * 1.1
const CAT_R: f64 = 48.4;
const SUB_R: f64 = 37.4;
const SUB2_R: f64 = 28.6;
const NODE_GAP: f64 = 6.0;
const CAT_IDEAL: f64 = 112.0;     // co-occurring categories sit this close
const PERSON_IDEAL: f64 = 78.0;   // person center to its category center
const HIER_W: f64 = 0.35;
const CAT_RESOLUTION: f64 = 0.5;

// Mirrors the frontend's splitCategory(): trim dot-separated parts, drop empties.
fn category_parts(cat: &str) -> Vec<&str> {
    cat.split('.').map(|s| s.trim()).filter(|s| !s.is_empty()).collect()
}

// Mirrors the frontend's category ids: cat:l1, sub:l1.l2, sub2:l1.l2.l3.
fn category_chain(parts: &[&str]) -> Vec<String> {
    let mut out = Vec::with_capacity(3);
    if parts.is_empty() { return out; }
    out.push(format!("cat:{}", parts[0]));
    if parts.len() >= 2 { out.push(format!("sub:{}.{}", parts[0], parts[1])); }
    if parts.len() >= 3 { out.push(format!("sub2:{}.{}.{}", parts[0], parts[1], parts[2])); }
    out
}

// True when this category id or any of its ancestors is hidden.
fn is_category_hidden(id: &str, hidden: &HashSet<String>, parent_of: &HashMap<String, String>) -> bool {
    let mut cur = id.to_string();
    loop {
        if hidden.contains(&cur) { return true; }
        match parent_of.get(&cur) {
            Some(parent) => cur = parent.clone(),
            None => return false,
        }
    }
}

// Mirrors GraphView's node visibility: hidden categories and contacts that
// become invisible because of them are dropped, and hidden tags are stripped
// from each kept contact before the layout is computed.
fn filter_layout_db(db: &HashMap<String, Contact>, hidden: &[String], require_all: bool) -> HashMap<String, Contact> {
    let hidden_set: HashSet<String> = hidden.iter().cloned().collect();
    let mut parent_of: HashMap<String, String> = HashMap::new();
    for c in db.values() {
        for cat in &c.categories {
            let chain = category_chain(&category_parts(cat));
            for pair in chain.windows(2) {
                parent_of.entry(pair[1].clone()).or_insert_with(|| pair[0].clone());
            }
        }
    }

    let mut out = HashMap::new();
    for (key, c) in db {
        let mut tags: Vec<String> = Vec::new();
        let mut kept_categories: Vec<String> = Vec::new();
        let mut any_hidden = false;
        let mut all_hidden = true;
        for cat in &c.categories {
            let chain = category_chain(&category_parts(cat));
            if chain.is_empty() { continue; }
            let cat_hidden = chain.iter().any(|id| is_category_hidden(id, &hidden_set, &parent_of));
            if let Some(leaf) = chain.last() {
                tags.push(leaf.clone());
                if cat_hidden { any_hidden = true; } else { all_hidden = false; }
            }
            if !cat_hidden { kept_categories.push(cat.clone()); }
        }
        if !tags.is_empty() {
            if require_all && any_hidden { continue; }
            if !require_all && all_hidden { continue; }
        }
        let mut kept = c.clone();
        kept.categories = kept_categories;
        out.insert(key.clone(), kept);
    }
    out
}

fn compute_layout(db: &HashMap<String, Contact>) -> HashMap<String, Position> {
    // Build node list: persons + categories (ids identical to the frontend)
    let mut node_ids: Vec<String> = Vec::new();
    let mut id_to_idx: HashMap<String, usize> = HashMap::new();
    for c in db.values() {
        if !id_to_idx.contains_key(&c.uid) {
            id_to_idx.insert(c.uid.clone(), node_ids.len());
            node_ids.push(c.uid.clone());
        }
        for cat in &c.categories {
            let parts = category_parts(cat);
            if parts.is_empty() { continue; }
            for id in category_chain(&parts) {
                if !id_to_idx.contains_key(&id) {
                    id_to_idx.insert(id.clone(), node_ids.len());
                    node_ids.push(id);
                }
            }
        }
    }

    let n = node_ids.len();
    // Build edges: person -> leaf category (member=true), hierarchy (member=false)
    let mut edges: Vec<(usize, usize, bool)> = Vec::new();
    for c in db.values() {
        let p_idx = id_to_idx[&c.uid];
        for cat in &c.categories {
            let parts = category_parts(cat);
            if parts.is_empty() { continue; }
            let chain = category_chain(&parts);
            if let Some(leaf) = chain.last() {
                if let Some(&c_idx) = id_to_idx.get(leaf) {
                    edges.push((p_idx, c_idx, true));
                }
            }
            for pair in chain.windows(2) {
                if let (Some(&a), Some(&b)) = (id_to_idx.get(&pair[0]), id_to_idx.get(&pair[1])) {
                    edges.push((a, b, false));
                }
            }
        }
    }

    // Detect isolated nodes (degree 0) and lay them out separately
    let mut degree = vec![0usize; n];
    for &(a, b, _) in &edges {
        if a < n { degree[a] += 1; }
        if b < n { degree[b] += 1; }
    }

    let mut connected_indices: Vec<usize> = Vec::new();
    let mut isolated_indices: Vec<usize> = Vec::new();
    for i in 0..n {
        if degree[i] == 0 { isolated_indices.push(i); } else { connected_indices.push(i); }
    }
    // stable order for isolated nodes
    isolated_indices.sort_by(|a, b| node_ids[*a].cmp(&node_ids[*b]));

    let mut result = HashMap::new();

    if !connected_indices.is_empty() {
        let mut old_to_new: HashMap<usize, usize> = HashMap::new();
        for (new_i, &old_i) in connected_indices.iter().enumerate() {
            old_to_new.insert(old_i, new_i);
        }
        let cn = connected_indices.len();

        // Node radii. The renderer treats `size` as a point diameter, so radius = size / 2.
        let radius: Vec<f64> = (0..cn).map(|i| {
            let id = &node_ids[connected_indices[i]];
            if id.starts_with("sub2:") { SUB2_R }
            else if id.starts_with("sub:") { SUB_R }
            else if id.starts_with("cat:") { CAT_R }
            else { PERSON_R }
        }).collect();
        let is_cat: Vec<bool> = (0..cn).map(|i| {
            let id = &node_ids[connected_indices[i]];
            id.starts_with("cat:") || id.starts_with("sub:") || id.starts_with("sub2:")
        }).collect();
        let cat_nodes: Vec<usize> = (0..cn).filter(|&i| is_cat[i]).collect();
        let mut cat_local: HashMap<usize, usize> = HashMap::new();
        for (li, &ni) in cat_nodes.iter().enumerate() { cat_local.insert(ni, li); }

        // Person -> leaf categories.
        let mut person_cats: Vec<Vec<usize>> = vec![Vec::new(); cn];
        for &(a, b, is_member) in &edges {
            if !is_member { continue; }
            if let (Some(&na), Some(&nb)) = (old_to_new.get(&a), old_to_new.get(&b)) {
                if is_cat[nb] { person_cats[na].push(nb); }
            }
        }
        for v in &mut person_cats { v.sort(); v.dedup(); }

        // Single-category members per category (used for ring radius and cluster size).
        let mut cat_persons: HashMap<usize, Vec<usize>> = HashMap::new();
        for pid in 0..cn {
            if is_cat[pid] { continue; }
            if person_cats[pid].len() == 1 {
                cat_persons.entry(person_cats[pid][0]).or_default().push(pid);
            }
        }
        for persons in cat_persons.values_mut() { persons.sort(); }

        // ---- Category co-membership graph ----
        // Categories sharing persons attract each other; cos weight = shared / sqrt(deg_a*deg_b)
        // keeps hub categories (church, sport, ...) from dominating.
        let mut deg: HashMap<usize, f64> = HashMap::new();
        for cats in &person_cats {
            for &c in cats { *deg.entry(cat_local[&c]).or_insert(0.0) += 1.0; }
        }
        let mut shared: HashMap<(usize, usize), f64> = HashMap::new();
        for cats in &person_cats {
            for i in 0..cats.len() {
                for j in (i + 1)..cats.len() {
                    let a = cat_local[&cats[i]];
                    let b = cat_local[&cats[j]];
                    let key = if a < b { (a, b) } else { (b, a) };
                    *shared.entry(key).or_insert(0.0) += 1.0;
                }
            }
        }
        // (a, b, weight, is_hierarchy)
        let mut cat_edges: Vec<(usize, usize, f64, bool)> = Vec::with_capacity(shared.len());
        for (&(a, b), &n_shared) in &shared {
            let da = deg.get(&a).copied().unwrap_or(1.0).max(1.0);
            let db = deg.get(&b).copied().unwrap_or(1.0).max(1.0);
            // Overlap coefficient: a rare category tightly links to a hub that shares its people.
            cat_edges.push((a, b, n_shared / da.min(db), false));
        }
        for &(a, b, is_member) in &edges {
            if is_member { continue; }
            if let (Some(&na), Some(&nb)) = (old_to_new.get(&a), old_to_new.get(&b)) {
                if let (Some(&la), Some(&lb)) = (cat_local.get(&na), cat_local.get(&nb)) {
                    cat_edges.push((la, lb, HIER_W, true));
                }
            }
        }
        let leiden_edges: Vec<(usize, usize, f64)> =
            cat_edges.iter().map(|&(a, b, w, _)| (a, b, w)).collect();

        // ---- Cluster categories, not persons ----
        // Grouping categories by co-membership is what keeps every person next to its own
        // categories; clustering the full bipartite graph cuts member edges instead.
        let cat_resolution: f64 = std::env::var("VCF_CAT_RESOLUTION")
            .ok().and_then(|v| v.parse().ok()).unwrap_or(CAT_RESOLUTION);
        // Never let one merged cluster swallow the graph, but keep clusters big enough that
        // each person's categories usually land inside a single one.
        let cluster_cap: usize = std::env::var("VCF_CLUSTER_CAP")
            .ok().and_then(|v| v.parse().ok())
            .unwrap_or_else(|| (cat_nodes.len() / 10).max(40));
        let mut cat_communities: Vec<usize> = if cat_nodes.is_empty() {
            Vec::new()
        } else {
            community::leiden(cat_nodes.len(), &leiden_edges, cat_resolution)
        };

        // ---- Merge clusters that split a person's categories ----
        // Leiden optimizes modularity, which can put two categories of the same person in
        // different clusters. Merge greedily by "cross pairs that become co-located", with a
        // size cap so hub categories do not collapse the whole graph into one blob.
        if !cat_nodes.is_empty() {
            let mut sizes: HashMap<usize, usize> = HashMap::new();
            for &c in &cat_communities { *sizes.entry(c).or_insert(0) += 1; }
            let cap = cluster_cap;
            for _ in 0..cat_nodes.len() {
                let mut gain: HashMap<(usize, usize), f64> = HashMap::new();
                for cats in &person_cats {
                    if cats.len() < 2 { continue; }
                    let mut counts: HashMap<usize, usize> = HashMap::new();
                    for &c in cats {
                        if let Some(&li) = cat_local.get(&c) {
                            *counts.entry(cat_communities[li]).or_insert(0) += 1;
                        }
                    }
                    let items: Vec<(usize, usize)> = counts.into_iter().collect();
                    for i in 0..items.len() {
                        for j in (i + 1)..items.len() {
                            let (a, ca) = items[i];
                            let (b, cb) = items[j];
                            let key = if a < b { (a, b) } else { (b, a) };
                            *gain.entry(key).or_insert(0.0) += (ca * cb) as f64;
                        }
                    }
                }
                // Deterministic order: highest gain first, then lowest cluster ids.
                let mut ranked: Vec<((usize, usize), f64)> = gain.into_iter().collect();
                ranked.sort_by(|x, y| {
                    y.1.partial_cmp(&x.1)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then(x.0.cmp(&y.0))
                });
                let mut best: Option<((usize, usize), f64)> = None;
                for (key, g) in ranked {
                    let (a, b) = key;
                    let sa = sizes.get(&a).copied().unwrap_or(0);
                    let sb = sizes.get(&b).copied().unwrap_or(0);
                    if sa + sb > cap { continue; }
                    best = Some((key, g));
                    break;
                }
                let Some(((a, b), g)) = best else { break };
                if g < 1.0 { break; }
                for c in cat_communities.iter_mut() { if *c == b { *c = a; } }
                let sb = sizes.get(&b).copied().unwrap_or(0);
                *sizes.entry(a).or_insert(0) += sb;
                sizes.insert(b, 0);
            }
        }

        let mut comm_cat_idx: HashMap<usize, Vec<usize>> = HashMap::new();
        for (li, &cid) in cat_communities.iter().enumerate() {
            comm_cat_idx.entry(cid).or_default().push(li);
        }
        let mut comm_list: Vec<(usize, Vec<usize>)> = comm_cat_idx.into_iter().collect();
        comm_list.sort_by(|a, b| b.1.len().cmp(&a.1.len()));

        // Springs per community, re-indexed to local positions inside the community.
        let mut local_of: HashMap<usize, usize> = HashMap::new();
        for (_cid, locals) in &comm_list {
            for (k, &li) in locals.iter().enumerate() { local_of.insert(li, k); }
        }
        let mut comm_edges: HashMap<usize, Vec<(usize, usize, f64, bool)>> = HashMap::new();
        for &(a, b, w, hier) in &cat_edges {
            if cat_communities[a] == cat_communities[b] {
                comm_edges.entry(cat_communities[a]).or_default()
                    .push((local_of[&a], local_of[&b], w, hier));
            }
        }

        // ---- Local layout of each category cluster ----
        let mut cat_local_pos: Vec<Position> = vec![Position { x: 0.0, y: 0.0 }; cat_nodes.len()];
        let mut comm_radius: HashMap<usize, f64> = HashMap::new();
        for (cid, locals) in &comm_list {
            let k = locals.len();
            let offsets = ring_offsets(k, 0.0, CAT_IDEAL);
            for (li, (ox, oy)) in locals.iter().zip(offsets) {
                cat_local_pos[*li] = Position { x: ox, y: oy };
            }
            let springs = comm_edges.get(cid).cloned().unwrap_or_default();
            for _ in 0..90 {
                for i in 0..k {
                    for j in (i + 1)..k {
                        let ra = radius[cat_nodes[locals[i]]];
                        let rb = radius[cat_nodes[locals[j]]];
                        let min_d = ra + rb + 10.0;
                        let target = min_d * 1.05;
                        let ax = cat_local_pos[locals[i]].x;
                        let ay = cat_local_pos[locals[i]].y;
                        let bx = cat_local_pos[locals[j]].x;
                        let by = cat_local_pos[locals[j]].y;
                        let mut dx = ax - bx;
                        let mut dy = ay - by;
                        let mut dist = (dx * dx + dy * dy).sqrt();
                        if dist < 0.001 { dx = 1.0; dy = 0.0; dist = 1.0; }
                        let push = if dist < min_d {
                            (min_d - dist) * 0.5
                        } else if dist < target {
                            (target - dist) * 0.010
                        } else { 0.0 };
                        if push > 0.0 {
                            let ux = dx / dist;
                            let uy = dy / dist;
                            cat_local_pos[locals[i]].x += ux * push;
                            cat_local_pos[locals[i]].y += uy * push;
                            cat_local_pos[locals[j]].x -= ux * push;
                            cat_local_pos[locals[j]].y -= uy * push;
                        }
                    }
                }
                for &(i, j, w, hier) in &springs {
                    let ra = radius[cat_nodes[locals[i]]];
                    let rb = radius[cat_nodes[locals[j]]];
                    let ideal = if hier { ra + rb + 26.0 } else { CAT_IDEAL.max(ra + rb + 30.0) };
                    let strength = if hier { 0.16 } else { 0.04 + 0.16 * w.min(1.0) };
                    let ax = cat_local_pos[locals[i]].x;
                    let ay = cat_local_pos[locals[i]].y;
                    let bx = cat_local_pos[locals[j]].x;
                    let by = cat_local_pos[locals[j]].y;
                    let mut dx = bx - ax;
                    let mut dy = by - ay;
                    let mut dist = (dx * dx + dy * dy).sqrt();
                    if dist < 0.001 { dx = 1.0; dy = 0.0; dist = 1.0; }
                    if dist > ideal {
                        let step = ((dist - ideal) * strength).min(8.0);
                        let ux = dx / dist;
                        let uy = dy / dist;
                        cat_local_pos[locals[i]].x += ux * step * 0.5;
                        cat_local_pos[locals[i]].y += uy * step * 0.5;
                        cat_local_pos[locals[j]].x -= ux * step * 0.5;
                        cat_local_pos[locals[j]].y -= uy * step * 0.5;
                    }
                }
            }
            // Bounding radius, including rings of single-category members.
            let mut maxr = 0.0f64;
            let mut max_cat_r = CAT_R;
            for &li in locals {
                let p = &cat_local_pos[li];
                maxr = maxr.max((p.x * p.x + p.y * p.y).sqrt());
                max_cat_r = max_cat_r.max(radius[cat_nodes[li]]);
            }
            let mut r = maxr + max_cat_r + 8.0;
            for &li in locals {
                if let Some(mems) = cat_persons.get(&cat_nodes[li]) {
                    let m = mems.len() as f64;
                    r = r.max(PERSON_IDEAL + (2.0 * PERSON_R + NODE_GAP) * m.sqrt() + CAT_R + 8.0);
                }
            }
            comm_radius.insert(*cid, r);
        }

        // ---- Shelf-pack clusters, keeping related clusters adjacent ----
        let mut affinity: HashMap<(usize, usize), f64> = HashMap::new();
        for &(a, b, w, _hier) in &cat_edges {
            let ca = cat_communities[a];
            let cb = cat_communities[b];
            if ca == cb { continue; }
            let key = if ca < cb { (ca, cb) } else { (cb, ca) };
            *affinity.entry(key).or_insert(0.0) += w;
        }
        let mut remaining: Vec<(usize, f64)> = comm_radius.iter().map(|(&c, &r)| (c, r)).collect();
        remaining.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        let mut order: Vec<(usize, f64)> = Vec::with_capacity(remaining.len());
        if let Some(first) = remaining.first().cloned() {
            remaining.remove(0);
            order.push(first);
            while !remaining.is_empty() {
                let placed_ids: Vec<usize> = order.iter().map(|(c, _)| *c).collect();
                let last = order.last().map(|(c, _)| *c).unwrap();
                let mut best_i = 0usize;
                let mut best_score = -1.0f64;
                let mut best_last = -1.0f64;
                let mut best_r = -1.0f64;
                for (i, (cid, r)) in remaining.iter().enumerate() {
                    let mut score = 0.0f64;
                    for &p in &placed_ids {
                        let key = if *cid < p { (*cid, p) } else { (p, *cid) };
                        score += affinity.get(&key).copied().unwrap_or(0.0);
                    }
                    let last_key = if *cid < last { (*cid, last) } else { (last, *cid) };
                    let last_score = affinity.get(&last_key).copied().unwrap_or(0.0);
                    if score > best_score
                        || (score == best_score && last_score > best_last)
                        || (score == best_score && last_score == best_last && *r > best_r)
                        || (score == best_score && last_score == best_last && *r == best_r && *cid < remaining[best_i].0)
                    {
                        best_score = score;
                        best_last = last_score;
                        best_r = *r;
                        best_i = i;
                    }
                }
                order.push(remaining.remove(best_i));
            }
        }
        let cluster_gap = 90.0;
        let total_area: f64 = order.iter().map(|(_, r)| (2.0 * r + cluster_gap).powi(2)).sum();
        let row_w = (total_area.sqrt() * 1.15).max(800.0);
        let mut centers: HashMap<usize, (f64, f64)> = HashMap::new();
        let mut cx = 0.0f64;
        let mut cy = 0.0f64;
        let mut row_h = 0.0f64;
        for (cid, r) in &order {
            let w = 2.0 * r + cluster_gap;
            if cx > 0.0 && cx + w > row_w { cx = 0.0; cy += row_h; row_h = 0.0; }
            centers.insert(*cid, (cx + r + cluster_gap * 0.5, cy + r + cluster_gap * 0.5));
            cx += w;
            row_h = row_h.max(w);
        }
        let mut minx = f64::INFINITY; let mut maxx = f64::NEG_INFINITY;
        let mut miny = f64::INFINITY; let mut maxy = f64::NEG_INFINITY;
        for (cid, r) in &order {
            let (ccx, ccy) = centers[cid];
            minx = minx.min(ccx - r); maxx = maxx.max(ccx + r);
            miny = miny.min(ccy - r); maxy = maxy.max(ccy + r);
        }
        let shift_x = if minx.is_finite() { -(minx + maxx) / 2.0 } else { 0.0 };
        let shift_y = if miny.is_finite() { -(miny + maxy) / 2.0 } else { 0.0 };
        for (_, (ccx, ccy)) in centers.iter_mut() { *ccx += shift_x; *ccy += shift_y; }

        let mut placed: Vec<Option<Position>> = vec![None; cn];
        for (cid, locals) in &comm_list {
            let (ccx, ccy) = centers[cid];
            for &li in locals {
                let p = &cat_local_pos[li];
                placed[cat_nodes[li]] = Some(Position { x: ccx + p.x, y: ccy + p.y });
            }
        }

        // ---- Persons: attach each to its rarest category, oriented toward the rest ----
        // Anchoring on the rarest category avoids piling every person onto hub categories;
        // rings around the anchor keep persons distributed instead of collapsing to centroids.
        let mut anchor_persons: HashMap<usize, Vec<usize>> = HashMap::new();
        for pid in 0..cn {
            if is_cat[pid] || person_cats[pid].is_empty() { continue; }
            let anchor = *person_cats[pid].iter().min_by(|a, b| {
                let da = deg.get(cat_local.get(*a).unwrap()).copied().unwrap_or(0.0);
                let db = deg.get(cat_local.get(*b).unwrap()).copied().unwrap_or(0.0);
                da.partial_cmp(&db)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.cmp(b))
            }).unwrap();
            anchor_persons.entry(anchor).or_default().push(pid);
        }
        for (anchor, mut persons) in anchor_persons {
            persons.sort();
            let Some(ap) = placed[anchor].clone() else { continue };
            let offsets = ring_offsets(
                persons.len(),
                PERSON_IDEAL,
                2.0 * PERSON_R + NODE_GAP,
            );
            // Point the ring toward the average direction of everyone's other categories.
            let mut bx = 0.0;
            let mut by = 0.0;
            for &pid in &persons {
                for &c in &person_cats[pid] {
                    if c == anchor { continue; }
                    if let Some(p) = &placed[c] { bx += p.x - ap.x; by += p.y - ap.y; }
                }
            }
            let phase = if bx.abs() + by.abs() > 0.001 { by.atan2(bx) } else { 0.0 };
            let (cs, sn) = (phase.cos(), phase.sin());
            for (pid, (ox, oy)) in persons.iter().zip(offsets) {
                placed[*pid] = Some(Position {
                    x: ap.x + ox * cs - oy * sn,
                    y: ap.y + ox * sn + oy * cs,
                });
            }
        }

        // Fallback for anything still unplaced.
        for i in 0..cn {
            if placed[i].is_none() {
                let c = if is_cat[i] { cat_local.get(&i).copied() } else { None };
                let p = c.and_then(|li| Some(cat_local_pos[li].clone()))
                    .unwrap_or(Position { x: 0.0, y: 0.0 });
                placed[i] = Some(p);
            }
        }

        // ---- Global relaxation ----
        // Persons hug their own categories, categories move toward the persons that use them,
        // co-occurring categories attract, and everything repels before it overlaps.
        let mut cat_anchor: Vec<Option<(f64, f64)>> = vec![None; cn];
        for (cid, locals) in &comm_list {
            let (ccx, ccy) = centers[cid];
            for &li in locals { cat_anchor[cat_nodes[li]] = Some((ccx, ccy)); }
        }
        let cat_edge_nodes: Vec<(usize, usize, f64, bool)> = cat_edges.iter()
            .map(|&(a, b, w, hier)| (cat_nodes[a], cat_nodes[b], w, hier))
            .collect();

        let cell = 64.0f64;
        for _ in 0..70 {
            let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
            for i in 0..cn {
                if let Some(p) = &placed[i] {
                    grid.entry(((p.x / cell).floor() as i64, (p.y / cell).floor() as i64))
                        .or_default().push(i);
                }
            }
            for a in 0..cn {
                let Some(pa) = placed[a].clone() else { continue };
                let gx = (pa.x / cell).floor() as i64;
                let gy = (pa.y / cell).floor() as i64;
                for ox in -1..=1 {
                    for oy in -1..=1 {
                        let Some(bucket) = grid.get(&(gx + ox, gy + oy)) else { continue };
                        for &b in bucket {
                            if b <= a { continue; }
                            let Some(pb) = placed[b].clone() else { continue };
                            let mut dx = pa.x - pb.x;
                            let mut dy = pa.y - pb.y;
                            let mut dist = (dx * dx + dy * dy).sqrt();
                            let min_d = radius[a] + radius[b] + NODE_GAP;
                            if dist < min_d {
                                if dist < 0.001 { dx = 1.0; dy = 0.0; dist = 1.0; }
                                let push = (min_d - dist) / dist * 0.5;
                                if let Some(p) = placed[a].as_mut() { p.x += dx * push; p.y += dy * push; }
                                if let Some(p) = placed[b].as_mut() { p.x -= dx * push; p.y -= dy * push; }
                            }
                        }
                    }
                }
            }

            // Person <-> its own categories (both move; categories move less).
            for pid in 0..cn {
                if is_cat[pid] { continue; }
                for &c in &person_cats[pid] {
                    let (Some(pp), Some(pc)) = (placed[pid].clone(), placed[c].clone()) else { continue };
                    let dx = pc.x - pp.x;
                    let dy = pc.y - pp.y;
                    let dist = (dx * dx + dy * dy).sqrt();
                    if dist > PERSON_IDEAL && dist > 0.001 {
                        let over = dist - PERSON_IDEAL;
                        let ps = (over * 0.16).min(16.0);
                        let cs = (over * 0.10).min(10.0);
                        if let Some(p) = placed[pid].as_mut() { p.x += dx / dist * ps; p.y += dy / dist * ps; }
                        if let Some(p) = placed[c].as_mut() { p.x -= dx / dist * cs; p.y -= dy / dist * cs; }
                    }
                }
            }

            // Categories sharing persons attract.
            for &(a, b, w, hier) in &cat_edge_nodes {
                let (Some(pa), Some(pb)) = (placed[a].clone(), placed[b].clone()) else { continue };
                let ideal = if hier { radius[a] + radius[b] + 34.0 } else { CAT_IDEAL };
                let dx = pb.x - pa.x;
                let dy = pb.y - pa.y;
                let dist = (dx * dx + dy * dy).sqrt();
                if dist > ideal && dist > 0.001 {
                    let strength = if hier { 0.06 } else { 0.01 + 0.04 * w.min(1.0) };
                    let step = ((dist - ideal) * strength).min(6.0);
                    if let Some(p) = placed[a].as_mut() { p.x += dx / dist * step * 0.5; p.y += dy / dist * step * 0.5; }
                    if let Some(p) = placed[b].as_mut() { p.x -= dx / dist * step * 0.5; p.y -= dy / dist * step * 0.5; }
                }
            }

            // Weak anchor keeps separate clusters from fully collapsing into each other.
            for i in 0..cn {
                if !is_cat[i] { continue; }
                let Some((ax, ay)) = cat_anchor[i] else { continue };
                let Some(p) = placed[i].clone() else { continue };
                if let Some(q) = placed[i].as_mut() { q.x += (ax - p.x) * 0.0008; q.y += (ay - p.y) * 0.0008; }
            }
        }

        // Final pure-repulsion passes: the springs above can leave slight overlaps.
        for _ in 0..30 {
            let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
            for i in 0..cn {
                if let Some(p) = &placed[i] {
                    grid.entry(((p.x / cell).floor() as i64, (p.y / cell).floor() as i64))
                        .or_default().push(i);
                }
            }
            for a in 0..cn {
                let Some(pa) = placed[a].clone() else { continue };
                let gx = (pa.x / cell).floor() as i64;
                let gy = (pa.y / cell).floor() as i64;
                for ox in -1..=1 {
                    for oy in -1..=1 {
                        let Some(bucket) = grid.get(&(gx + ox, gy + oy)) else { continue };
                        for &b in bucket {
                            if b <= a { continue; }
                            let Some(pb) = placed[b].clone() else { continue };
                            let mut dx = pa.x - pb.x;
                            let mut dy = pa.y - pb.y;
                            let mut dist = (dx * dx + dy * dy).sqrt();
                            let min_d = radius[a] + radius[b] + NODE_GAP;
                            if dist < min_d {
                                if dist < 0.001 { dx = 1.0; dy = 0.0; dist = 1.0; }
                                let push = (min_d - dist) / dist * 0.5;
                                if let Some(p) = placed[a].as_mut() { p.x += dx * push; p.y += dy * push; }
                                if let Some(p) = placed[b].as_mut() { p.x -= dx * push; p.y -= dy * push; }
                            }
                        }
                    }
                }
            }
        }

        eprintln!(
            "[layout] nodes={} categories={} cat_clusters={} largest_cluster={}",
            cn,
            cat_nodes.len(),
            comm_list.len(),
            comm_list.first().map(|c| c.1.len()).unwrap_or(0)
        );

        for i in 0..cn {
            let old_i = connected_indices[i];
            let p = placed[i].clone().unwrap_or(Position { x: 0.0, y: 0.0 });
            result.insert(node_ids[old_i].clone(), p);
        }
    }

    if !isolated_indices.is_empty() {
        // Place isolated (degree 0) nodes in a compact grid, far away near west-south (bottom-left)
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for p in result.values() {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
            min_y = min_y.min(p.y);
            max_y = max_y.max(p.y);
        }
        if !min_x.is_finite() {
            min_x = 0.0; max_x = 0.0; min_y = 0.0; max_y = 0.0;
        }
        let gap = 30.0;
        let cols = ((isolated_indices.len() as f64).sqrt().ceil() as usize).max(1);
        let grid_w = (cols as f64 - 1.0).max(0.0) * gap;
        let margin = 250.0;
        let main_w = (max_x - min_x).max(0.0);
        let start_x = min_x + (main_w - grid_w) / 2.0;
        let start_y = max_y + margin;
        for (k, &old_i) in isolated_indices.iter().enumerate() {
            let col = (k % cols) as f64;
            let row = (k / cols) as f64;
            result.insert(node_ids[old_i].clone(), Position {
                x: start_x + col * gap,
                y: start_y + row * gap,
            });
        }
    }

    result
}

fn build_graph(db: &HashMap<String, Contact>) -> GraphData {
    let mut nodes: Vec<GraphNode> = Vec::new();
    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut cat_set: std::collections::HashSet<String> = std::collections::HashSet::new();

    for c in db.values() {
        nodes.push(GraphNode {
            id: c.uid.clone(),
            node_type: "person".to_string(),
            label: if !c.nickname.is_empty() {
                format!("{} ({})", c.name, c.nickname)
            } else {
                c.name.clone()
            },
            photo_url: if c.photo_b64.is_some() {
                photo_url_for(&c.uid, c.photo_b64.as_ref())
            } else { None },
            org: if c.org.is_empty() { None } else { Some(c.org.clone()) },
            title: if c.title.is_empty() { None } else { Some(c.title.clone()) },
        });
        for cat in &c.categories {
            cat_set.insert(cat.clone());
            edges.push(GraphEdge {
                source: c.uid.clone(),
                target: format!("cat:{}", cat),
            });
        }
    }
    for cat in &cat_set {
        nodes.push(GraphNode {
            id: format!("cat:{}", cat),
            node_type: "category".to_string(),
            label: cat.clone(),
            photo_url: None,
            org: None,
            title: None,
        });
    }
    GraphData { nodes, edges }
}

fn to_compact(c: &Contact) -> CompactContact {
    CompactContact {
        id: c.id.clone(),
        uid: c.uid.clone(),
        has_uid: c.has_uid,
        name: c.name.clone(),
        first_name: c.first_name.clone(),
        last_name: c.last_name.clone(),
        nickname: c.nickname.clone(),
        org: c.org.clone(),
        title: c.title.clone(),
        categories: c.categories.clone(),
        photo_url: photo_url_for(&c.uid, c.photo_b64.as_ref()),
        bday: c.bday.clone(),
        anniversary: c.anniversary.clone(),
        note: c.note.clone(),
        phones: c.phones.clone(),
        emails: c.emails.clone(),
        addresses: c.addresses.clone(),
        private_fields: c.private_fields.clone(),
        hidden: c.hidden,
    }
}

fn parse_query_param(query: &Option<String>, key: &str) -> Option<String> {
    let q = query.as_deref()?;
    for part in q.split('&') {
        let mut kv = part.splitn(2, '=');
        let k = kv.next().unwrap_or("");
        let v = kv.next().unwrap_or("");
        if k == key { return Some(urldecode(v)); }
    }
    None
}

fn json_response<T: Serialize>(status: StatusCode, body: &T) -> Response<Body> {
    let json = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    Response::builder()
        .status(status)
        .header("Content-Type", "application/json")
        .header("Access-Control-Allow-Origin", "*")
        .body(Body::from(json))
        .unwrap()
}

fn text_response(status: StatusCode, body: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain")
        .header("Access-Control-Allow-Origin", "*")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn not_found() -> Response<Body> {
    Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap()
}

#[derive(Clone, Debug, Serialize)]
struct FolderEntry {
    path: String,
    label: String,
    depth: usize,
    contacts: Option<usize>,
    kind: String,
}

/// A root is selectable when it is the start folder, its parent, or anything
/// beneath either. `Path::starts_with` is component-wise, so `/home/dc/AI2`
/// does not match `/home/dc/AI`.
fn is_allowed_root(candidate: &Path, start: &Path) -> bool {
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let c = canon(candidate);
    let s = canon(start);
    if c == s || c.starts_with(&s) { return true; }
    match s.parent() {
        Some(parent) => c.starts_with(parent),
        None => true,
    }
}

/// Counts `.vcf` files per directory, attributing each file to its directory
/// and every ancestor up to `base`.
fn count_tree(base: &Path) -> HashMap<PathBuf, usize> {
    let mut counts: HashMap<PathBuf, usize> = HashMap::new();
    for entry in WalkDir::new(base).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if !p.extension().map(|e| e == "vcf").unwrap_or(false) { continue; }
        let mut dir = p.parent();
        while let Some(d) = dir {
            *counts.entry(d.to_path_buf()).or_insert(0) += 1;
            if d == base { break; }
            dir = d.parent();
        }
    }
    counts
}

fn folder_listing(start: &Path, root: &Path) -> serde_json::Value {
    let root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let start = std::fs::canonicalize(start).unwrap_or_else(|_| start.to_path_buf());
    let label_of = |p: &Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| p.to_string_lossy().into_owned())
    };

    let mut counts = count_tree(&root);
    // The start folder is normally an ancestor of the root; its own count is
    // only knowable by walking it when it is not inside the root.
    if start != root && !counts.contains_key(&start) {
        for (k, v) in count_tree(&start) {
            counts.entry(k).or_insert(v);
        }
    }

    let mut entries: Vec<FolderEntry> = Vec::new();
    entries.push(FolderEntry {
        path: root.to_string_lossy().into_owned(),
        label: label_of(&root),
        depth: 0,
        contacts: Some(counts.get(&root).copied().unwrap_or(0)),
        kind: "root".into(),
    });

    if start != root {
        entries.push(FolderEntry {
            path: start.to_string_lossy().into_owned(),
            label: label_of(&start),
            depth: start.strip_prefix(&root).map(|p| p.components().count()).unwrap_or(0),
            contacts: counts.get(&start).copied(),
            kind: "start".into(),
        });
    }

    if let Some(parent) = root.parent() {
        if parent != root && parent != start && is_allowed_root(parent, &start) {
            entries.push(FolderEntry {
                path: parent.to_string_lossy().into_owned(),
                label: label_of(parent),
                depth: 0,
                contacts: counts.get(parent).copied(),
                kind: "parent".into(),
            });
        }
    }

    let mut seen: std::collections::BTreeSet<PathBuf> = std::collections::BTreeSet::new();
    for entry in WalkDir::new(&start).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if !p.is_dir() { continue; }
        let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if canon == start { continue; }
        if !seen.insert(canon.clone()) { continue; }
        let contacts = counts.get(&canon).copied();
        let depth = canon.strip_prefix(&start).map(|r| r.components().count()).unwrap_or(0);
        entries.push(FolderEntry {
            path: canon.to_string_lossy().into_owned(),
            label: label_of(&canon),
            depth,
            contacts,
            kind: "child".into(),
        });
    }

    entries[1..].sort_by(|a, b| {
        let ak = (a.kind != "start", a.kind != "parent", a.path.as_str());
        let bk = (b.kind != "start", b.kind != "parent", b.path.as_str());
        ak.cmp(&bk)
    });
    entries.dedup_by(|a, b| a.path == b.path);

    serde_json::json!({
        "start": start.to_string_lossy(),
        "root": root.to_string_lossy(),
        "parent": root.parent().map(|p| p.to_string_lossy().into_owned()),
        "entries": entries,
    })
}

fn resolve_dist_dir(cli: &CliArgs) -> Option<PathBuf> {
    let raw = cli.dist.clone()
        .or_else(|| std::env::var("VCFGRAPH_DIST").ok())
        .or_else(|| std::env::var("KINGRAPH_DIST").ok())?;
    let p = PathBuf::from(raw);
    let p = if p.is_absolute() { p } else { std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(p) };
    std::fs::canonicalize(&p).ok().filter(|p| p.is_dir())
}

#[tokio::main]
async fn main() {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    let cli = match parse_cli_args() {
        Ok(v) => v,
        Err(msg) => { eprintln!("{}", msg); std::process::exit(2); }
    };
    let start = match choose_start_root(
        cli.dir.clone(),
        std::env::var("VCFGRAPH_DIR").ok().or_else(|| std::env::var("KINGRAPH_DIR").ok()),
        load_saved_root(),
        &home,
    ) {
        Ok(p) => p,
        Err(msg) => { eprintln!("{}", msg); std::process::exit(2); }
    };
    let _ = save_saved_root(&start);
    let dist_dir = resolve_dist_dir(&cli);
    if let Some(d) = &dist_dir {
        println!("Serving dist: {}", d.display());
    }
    println!("Vault start: {}", start.display());

    let state: State = Arc::new(Mutex::new(AppState {
        start: start.clone(),
        root: start.clone(),
        db: load_all(&start, &start),
        dist_dir,
        last_heartbeat: None,
    }));
    let state_clone = state.clone();

    let requested_port = cli.port.unwrap_or(8090);
    let host = cli.host.clone().unwrap_or_else(|| "127.0.0.1".to_string());
    let host_ip: std::net::IpAddr = host.parse().unwrap_or_else(|_| {
        eprintln!("invalid --host: {}", host);
        std::process::exit(2);
    });
    let mut bind_addr = SocketAddr::from((host_ip, requested_port));
    let builder = match Server::try_bind(&bind_addr) {
        Ok(b) => b,
        Err(_) if (cli.port.is_none() || cli.port == Some(8090)) && host_ip.is_loopback() => {
            bind_addr = SocketAddr::from((host_ip, 0));
            Server::try_bind(&bind_addr).unwrap_or_else(|e| { eprintln!("bind error: {}", e); std::process::exit(1); })
        }
        Err(e) => { eprintln!("bind error: {}", e); std::process::exit(1); }
    };
    let addr = builder.local_addr();
    println!("VCF backend listening on http://{} (root: {})", addr, start.display());
    start_hfp_uplink_monitor();
    start_heartbeat_monitor(state.clone());

    if cli.open {
        let open_host = if addr.ip().is_unspecified() { "127.0.0.1".to_string() } else { addr.ip().to_string() };
        let url = format!("http://{}:{}/", open_host, addr.port());
        let browsers = [
            "chromium",
            "chromium-browser",
            "google-chrome-stable",
            "google-chrome",
            "/snap/bin/chromium",
        ];
        let extra_args: Vec<String> = if let Some(args) = &cli.browser_args {
            args.split_whitespace().map(|s| s.to_string()).collect()
        } else {
            vec!["--ignore-gpu-blocklist".to_string()]
        };
        let mut opened = false;
        for b in browsers {
            let mut cmd = std::process::Command::new(b);
            cmd.arg(format!("--app={}", url));
            for a in &extra_args { cmd.arg(a); }
            if cmd.spawn().is_ok() {
                opened = true;
                break;
            }
        }
        if !opened {
            let _ = std::process::Command::new("xdg-open").arg(&url).spawn();
        }
    }

    let make_svc = make_service_fn(move |_conn| {
        let state = state_clone.clone();
        async move {
            Ok::<_, hyper::Error>(service_fn(move |req| {
                let state = state.clone();
                handle(req, state)
            }))
        }
    });

    let server = builder.serve(make_svc);
    if let Err(e) = server.await {
        eprintln!("server error: {}", e);
    }
}

fn pactl_json(args: &[&str]) -> Option<serde_json::Value> {
    let out = std::process::Command::new("pactl").args(args).output().ok()?;
    if !out.status.success() { return None; }
    serde_json::from_slice(&out.stdout).ok()
}

fn json_str(v: &serde_json::Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn pactl_default(name: &str) -> Option<String> {
    let out = std::process::Command::new("pactl").args([name]).output().ok()?;
    if !out.status.success() { return None; }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn parse_bluez_output_node(pw_link_i: &str) -> Option<String> {
    for line in pw_link_i.lines() {
        let token = line.split_whitespace().next().unwrap_or("");
        let node = token.split(':').next().unwrap_or(token);
        let node = node.trim();
        if node.starts_with("bluez_output.") && !node.is_empty() {
            return Some(node.to_string());
        }
    }
    None
}

fn active_bluez_output_node() -> Option<String> {
    let out = std::process::Command::new("pw-link").args(["-i"]).output().ok()?;
    if !out.status.success() { return None; }
    parse_bluez_output_node(&String::from_utf8_lossy(&out.stdout))
}

fn select_mic_source(default_source: &str, sources: &[String]) -> Option<String> {
    let def = default_source.trim();
    if !def.is_empty() && !def.starts_with("bluez_") && !def.contains(".monitor") {
        return Some(def.to_string());
    }
    sources.iter().find(|s| {
        let n = s.trim();
        !n.is_empty() && !n.starts_with("bluez_") && !n.contains(".monitor")
    }).cloned()
}

fn pw_link_lines(args: &[&str]) -> Vec<String> {
    std::process::Command::new("pw-link")
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default()
}

fn bluez_output_input_ports(node: &str) -> Vec<String> {
    let prefix = format!("{}:", node);
    pw_link_lines(&["-i"]).into_iter().filter(|l| l.starts_with(&prefix)).collect()
}

fn mic_capture_ports(mic_node: &str) -> Vec<String> {
    let prefix = format!("{}:", mic_node);
    let mut ports: Vec<String> = pw_link_lines(&["-o"]).into_iter().filter(|l| l.starts_with(&prefix) && l.contains("capture")).collect();
    if ports.is_empty() {
        ports = pw_link_lines(&["-o"]).into_iter().filter(|l| l.starts_with(&prefix)).collect();
    }
    ports
}

fn port_links(port: &str) -> Vec<String> {
    pw_link_lines(&["-l", port])
}

fn ensure_pw_link(out_port: &str, in_port: &str) -> Result<bool, String> {
    let links = port_links(in_port);
    if links.iter().any(|l| l.contains(out_port)) {
        return Ok(false);
    }
    let out = std::process::Command::new("pw-link")
        .args([out_port, in_port])
        .output()
        .map_err(|e| format!("pw-link failed: {}", e))?;
    if out.status.success() {
        return Ok(true);
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if stderr.to_lowercase().contains("already") {
        return Ok(false);
    }
    Err(if stderr.is_empty() { "pw-link failed".to_string() } else { stderr })
}

fn hfp_mic_target() -> Option<String> {
    let default_source = pactl_default("get-default-source").unwrap_or_default();
    let source_names: Vec<String> = pactl_json(&["-f", "json", "list", "sources"])
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .map(|s| json_str(&s, "name"))
        .filter(|n| !n.trim().is_empty())
        .collect();
    select_mic_source(&default_source, &source_names)
}

fn hfp_uplink_link_once(last: &mut Option<(String, String)>) {
    let Some(bt_node) = active_bluez_output_node() else {
        if last.take().is_some() {
            eprintln!("hfp-uplink: call ended, links cleared by node removal");
        }
        return;
    };
    let Some(mic) = hfp_mic_target() else {
        eprintln!("hfp-uplink: no suitable microphone source");
        return;
    };

    let in_ports = bluez_output_input_ports(&bt_node);
    let out_ports = mic_capture_ports(&mic);
    if in_ports.is_empty() || out_ports.is_empty() {
        eprintln!("hfp-uplink: missing ports bt={:?} mic={:?}", in_ports, out_ports);
        return;
    }

    let mut changed = false;
    for (i, in_port) in in_ports.iter().enumerate() {
        let out_port = if out_ports.len() == 1 { &out_ports[0] } else { out_ports.get(i).unwrap_or(&out_ports[0]) };
        match ensure_pw_link(out_port, in_port) {
            Ok(true) => changed = true,
            Ok(false) => {}
            Err(e) => eprintln!("hfp-uplink: link {} -> {} failed: {}", out_port, in_port, e),
        }
    }

    let state_now = Some((bt_node.clone(), mic.clone()));
    if changed || last.as_ref() != state_now.as_ref() {
        eprintln!("hfp-uplink: mic {} -> {}", mic, bt_node);
    }
    *last = state_now;
}

fn start_heartbeat_monitor(state: State) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let should_exit = {
                let st = state.lock().unwrap();
                match st.last_heartbeat {
                    Some(t) => t.elapsed() > std::time::Duration::from_secs(20),
                    None => false,
                }
            };
            if should_exit {
                eprintln!("No frontend heartbeat for 20s, shutting down.");
                std::process::exit(0);
            }
        }
    });
}

fn start_hfp_uplink_monitor() {
    std::thread::spawn(|| {
        let mut last: Option<(String, String)> = None;
        loop {
            hfp_uplink_link_once(&mut last);
            std::thread::sleep(std::time::Duration::from_millis(1000));
        }
    });
}

fn adb_shell(args: &[&str]) -> Result<std::process::Output, std::io::Error> {
    let mut cmd = std::process::Command::new("adb");
    cmd.arg("shell");
    for a in args { cmd.arg(a); }
    cmd.output()
}

fn parse_call_state(dumpsys: &str) -> Option<i32> {
    let mut states: Vec<i32> = Vec::new();
    for line in dumpsys.lines() {
        if let Some(pos) = line.find("mCallState=") {
            let rest = &line[pos + "mCallState=".len()..];
            let num: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect();
            if let Ok(n) = num.parse::<i32>() { states.push(n); }
        }
    }
    if states.is_empty() { return None; }
    // Prefer Ringing(1) or Offhook(2) over Idle(0)
    if states.iter().any(|s| *s == 1) { return Some(1); }
    if states.iter().any(|s| *s == 2) { return Some(2); }
    states.into_iter().next()
}

fn sanitize_phone_for_filename(phone: &str) -> String {
    let mut out = String::with_capacity(phone.len());
    for (i, ch) in phone.chars().enumerate() {
        if ch == '+' && i == 0 { out.push(ch); }
        else if ch.is_ascii_digit() { out.push(ch); }
    }
    out
}

fn parse_incoming_number(dumpsys: &str) -> Option<String> {
    for line in dumpsys.lines() {
        if let Some(pos) = line.find("mCallIncomingNumber=") {
            let rest = &line[pos + "mCallIncomingNumber=".len()..];
            let raw: String = rest.chars().take_while(|c| !c.is_whitespace() && *c != ',').collect();
            let raw = raw.trim();
            if raw.is_empty() || raw == "null" || raw == "-1" { continue; }
            let sanitized = sanitize_phone_for_filename(raw);
            if !sanitized.is_empty() { return Some(sanitized); }
        }
    }
    None
}

fn dumpsys_telephony_registry() -> Result<String, String> {
    let out = adb_shell(&["dumpsys", "telephony.registry"]).map_err(|e| format!("adb failed: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!("adb dumpsys failed: {}", msg));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn normalize_phone_for_match(s: &str) -> String {
    let mut digits: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    // ignore common country code prefixes for matching
    for prefix in ["0086", "86"] {
        if digits.len() > prefix.len() + 4 && digits.starts_with(prefix) {
            digits = digits[prefix.len()..].to_string();
            break;
        }
    }
    digits
}

fn phone_matches(contact_phones: &[Phone], row_number: &str) -> bool {
    let row = normalize_phone_for_match(row_number);
    if row.is_empty() { return false; }
    for p in contact_phones {
        let c = normalize_phone_for_match(&p.value);
        if c.is_empty() { continue; }
        if c == row { return true; }
        // suffix match (handles missing/extra country code)
        let min_len = c.len().min(row.len());
        if min_len >= 7 && (c.ends_with(&row[row.len().saturating_sub(min_len)..]) || row.ends_with(&c[c.len().saturating_sub(min_len)..])) {
            // stricter: require the shorter to be suffix of longer when >=7
            let (shorter, longer) = if c.len() <= row.len() { (&c, &row) } else { (&row, &c) };
            if longer.ends_with(shorter) { return true; }
        }
    }
    false
}

fn call_entries_for_rows(
    rows: &[std::collections::HashMap<String, String>],
    phones: &[Phone],
    now_ms: i64,
) -> Vec<logyaml::ReviewEntry> {
    let week_ago_ms = now_ms - 7 * 24 * 60 * 60 * 1000;
    let mut out = Vec::new();
    for row in rows {
        let number = row.get("number").cloned().unwrap_or_default();
        if !phone_matches(phones, &number) { continue; }
        let date_ms = row.get("date").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        if date_ms < week_ago_ms || date_ms > now_ms + 5 * 60 * 1000 { continue; }
        let (date_prefix, hms) = format_call_timestamp(date_ms);
        let call_type = row.get("type").map(|v| call_type_name(v)).unwrap_or("UNKNOWN");
        let number = row.get("number").cloned().unwrap_or_default();
        let duration = row.get("duration").cloned().unwrap_or_else(|| "0".to_string());
        let name = row.get("name").cloned().unwrap_or_default();
        let mut detail = format!("call_log type={} number={} duration={}s time={}", call_type, number, duration, hms);
        if !name.is_empty() && name != "NULL" {
            detail.push_str(&format!(" name={}", name));
        }
        let date = date_prefix.split(" (").next().unwrap_or(&date_prefix).trim().to_string();
        out.push(call_review_entry(detail, &date, &hms));
    }
    out
}

fn parse_call_log_rows(text: &str) -> Vec<std::collections::HashMap<String, String>> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("Row:") { continue; }
        // format: Row: 0 _id=1, number=..., date=...
        let rest = line.splitn(2, ' ').nth(1).unwrap_or("");
        let rest = rest.splitn(2, ' ').nth(1).unwrap_or(rest); // skip row index
        let mut map = std::collections::HashMap::new();
        for part in rest.split(", ") {
            if let Some((k, v)) = part.split_once('=') {
                map.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
        if !map.is_empty() { out.push(map); }
    }
    out
}

fn format_call_timestamp(ms: i64) -> (String, String) {
    let secs = ms / 1000;
    // Use system date for local time + ISO week. Timestamp is numeric (safe).
    let out = std::process::Command::new("date")
        .args(["-d", &format!("@{}", secs), "+%Y-%m-%d|W%V-%u|%H:%M:%S"])
        .output();
    if let Ok(o) = out {
        if o.status.success() {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            let mut parts = s.splitn(3, '|');
            let ymd = parts.next().unwrap_or("").to_string();
            let week = parts.next().unwrap_or("W??-?").to_string();
            let hms = parts.next().unwrap_or("00:00:00").to_string();
            if !ymd.is_empty() {
                return (format!("{} ({})", ymd, week), hms);
            }
        }
    }
    ("1970-01-01 (W01-4)".to_string(), "00:00:00".to_string())
}

fn call_review_entry(task: String, date: &str, hms: &str) -> logyaml::ReviewEntry {
    logyaml::new_entry(format!("{} {}", date.trim(), hms.trim()), task, "call")
}

fn call_type_name(t: &str) -> &str {
    match t.trim() {
        "1" => "INCOMING",
        "2" => "OUTGOING",
        "3" => "MISSED",
        "4" => "VOICEMAIL",
        "5" => "REJECTED",
        "6" => "BLOCKED",
        "7" => "ANSWERED_EXTERNALLY",
        _ => "UNKNOWN",
    }
}

async fn handle(req: Request<Body>, state: State) -> Result<Response<Body>, hyper::Error> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = req.uri().query().map(|q| q.to_string());

    // CORS preflight
    if method == Method::OPTIONS {
        let resp = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .body(Body::empty())
            .unwrap();
        return Ok(resp);
    }

    // GET /api/health
    if method == Method::GET && path == "/api/health" {
        return Ok(text_response(StatusCode::OK, "ok"));
    }

    // POST /api/heartbeat
    if (method == Method::POST || method == Method::GET) && path == "/api/heartbeat" {
        let mut st = state.lock().unwrap();
        st.last_heartbeat = Some(std::time::Instant::now());
        return Ok(text_response(StatusCode::OK, "ok"));
    }

    // GET /api/folders  (start folder, parent, and selectable subfolders)
    if method == Method::GET && path == "/api/folders" {
        let st = state.lock().unwrap();
        return Ok(json_response(StatusCode::OK, &folder_listing(&st.start, &st.root)));
    }

    // POST /api/adb/call  { "phone": "...", "contactId": "..." }
    if method == Method::POST && path == "/api/adb/call" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        struct CallRequest {
            phone: String,
            #[serde(default, rename = "contactId")]
            contact_id: String,
            #[serde(default)]
            uid: String,
        }
        let payload: CallRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let raw = payload.phone.trim();
        let mut phone = String::with_capacity(raw.len());
        for (i, ch) in raw.chars().enumerate() {
            if ch == '+' && i == 0 {
                phone.push(ch);
            } else if ch.is_ascii_digit() {
                phone.push(ch);
            }
        }
        if phone.is_empty() || phone == "+" || !phone.chars().skip(if phone.starts_with('+') { 1 } else { 0 }).all(|c| c.is_ascii_digit()) {
            return Ok(text_response(StatusCode::BAD_REQUEST, "invalid phone number"));
        }
        let tel = format!("tel:{}", phone);
        let output = std::process::Command::new("adb")
            .args(["shell", "am", "start", "-a", "android.intent.action.CALL", "-d", &tel])
            .output();
        match output {
            Ok(out) if out.status.success() => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "phone": phone })));
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb call failed: {}", msg)));
            }
            Err(e) => {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb failed: {}", e)));
            }
        }
    }

    // POST /api/adb/answer
    if method == Method::POST && path == "/api/adb/answer" {
        let _ = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let output = std::process::Command::new("adb")
            .args(["shell", "input", "keyevent", "KEYCODE_CALL"])
            .output();
        match output {
            Ok(out) if out.status.success() => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true })));
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb answer failed: {}", msg)));
            }
            Err(e) => {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb failed: {}", e)));
            }
        }
    }

    // POST /api/adb/smart-call  { "phone": "...", "contactId": "..." }
    if method == Method::POST && path == "/api/adb/smart-call" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        struct SmartCallRequest {
            phone: String,
            #[serde(default, rename = "contactId")]
            contact_id: String,
        }
        let payload: SmartCallRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };

        let raw = payload.phone.trim();
        let mut phone = String::with_capacity(raw.len());
        for (i, ch) in raw.chars().enumerate() {
            if ch == '+' && i == 0 { phone.push(ch); }
            else if ch.is_ascii_digit() { phone.push(ch); }
        }
        if phone.is_empty() || phone == "+" || !phone.chars().skip(if phone.starts_with('+') { 1 } else { 0 }).all(|c| c.is_ascii_digit()) {
            return Ok(text_response(StatusCode::BAD_REQUEST, "invalid phone number"));
        }
        let contact_id = payload.contact_id.trim().to_string();

        let dumpsys = match dumpsys_telephony_registry() {
            Ok(v) => v,
            Err(e) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &e)),
        };
        let call_state = parse_call_state(&dumpsys).unwrap_or(0);

        let mut action = "call".to_string();
        let mut rec_phone = phone.clone();
        let mut rec_uid = contact_id.clone();
        let mut incoming_number: Option<String> = None;
        let mut adb_ok = true;
        let mut adb_msg: Option<String> = None;

        if call_state == 0 {
            // Idle: place outgoing call to this person's number.
            let tel = format!("tel:{}", phone);
            let output = std::process::Command::new("adb")
                .args(["shell", "am", "start", "-a", "android.intent.action.CALL", "-d", &tel])
                .output();
            match output {
                Ok(out) if out.status.success() => {}
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let msg = if !stderr.is_empty() { stderr } else { stdout };
                    adb_ok = false;
                    adb_msg = Some(format!("adb call failed: {}", msg));
                }
                Err(e) => { adb_ok = false; adb_msg = Some(format!("adb failed: {}", e)); }
            }
            action = "call".to_string();
            rec_phone = phone.clone();
            rec_uid = contact_id.clone();
        } else if call_state == 1 {
            // Ringing: answer incoming call.
            let incoming = parse_incoming_number(&dumpsys);
            let output = std::process::Command::new("adb")
                .args(["shell", "input", "keyevent", "KEYCODE_CALL"])
                .output();
            match output {
                Ok(out) if out.status.success() => {}
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let msg = if !stderr.is_empty() { stderr } else { stdout };
                    adb_ok = false;
                    adb_msg = Some(format!("adb answer failed: {}", msg));
                }
                Err(e) => { adb_ok = false; adb_msg = Some(format!("adb failed: {}", e)); }
            }
            action = "answer".to_string();
            rec_phone = incoming.clone().unwrap_or_default();
            rec_uid = "".to_string(); // incoming answered -> attachments root
            incoming_number = incoming;
        } else {
            // Offhook: do nothing to adb call, start new recording for selected person.
            action = "call".to_string();
            rec_phone = phone.clone();
            rec_uid = contact_id.clone();
        }

        if !adb_ok {
            return Ok(json_response(StatusCode::OK, &serde_json::json!({
                "ok": false,
                "action": action,
                "callState": call_state,
                "phone": phone,
                "incomingNumber": incoming_number,
                "error": adb_msg,
            })));
        }

        return Ok(json_response(StatusCode::OK, &serde_json::json!({
            "ok": true,
            "action": action,
            "callState": call_state,
            "phone": phone,
            "incomingNumber": incoming_number,
        })));
    }

    // POST /api/adb/end-call
    if method == Method::POST && path == "/api/adb/end-call" {
        let output = std::process::Command::new("adb")
            .args(["shell", "input", "keyevent", "KEYCODE_ENDCALL"])
            .output();
        match output {
            Ok(out) if out.status.success() => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true })));
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb end-call failed: {}", msg) })));
            }
            Err(e) => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb failed: {}", e) })));
            }
        }
    }

    // POST /api/adb/pull-screen-recording  { "contactId": "..." }
    if method == Method::POST && path == "/api/adb/pull-screen-recording" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        struct PullScreenRecordingRequest { #[serde(rename = "contactId")] contact_id: String }
        let payload: PullScreenRecordingRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let (start_dir, uid) = {
            let st = state.lock().unwrap();
            let Some(c) = st.db.get(&payload.contact_id) else {
                return Ok(text_response(StatusCode::NOT_FOUND, "contact not found"));
            };
            if !c.has_uid || c.uid.trim().is_empty() {
                return Ok(text_response(StatusCode::BAD_REQUEST, "contact has no UID"));
            }
            (st.start.clone(), c.uid.clone())
        };

        let remote_dir = "/sdcard/DCIM/Screen recordings/";
        let ls_cmd = format!("ls -1t '{}'", remote_dir.replace('\'', "'\\''"));
        let ls_out = std::process::Command::new("adb")
            .args(["shell", &ls_cmd])
            .output();
        let name = match ls_out {
            Ok(out) if out.status.success() => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                stdout
                    .lines()
                    .map(|l| l.trim().trim_end_matches('\r'))
                    .find(|l| !l.is_empty() && *l != "." && *l != "..")
                    .map(|l| l.to_string())
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb ls failed: {}", msg) })));
            }
            Err(e) => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb failed: {}", e) })));
            }
        };
        let Some(name) = name else {
            return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": "no screen recording found" })));
        };
        let safe_name = match safe_attachment_name(&name) {
            Ok(n) => n,
            Err(e) => return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("invalid remote filename: {}", e) }))),
        };
        let att_dir = person_attachments_dir(&start_dir, &uid);
        if let Err(e) = std::fs::create_dir_all(&att_dir) {
            return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("attachment folder error: {}", e) })));
        }
        let att_dir_canon = match std::fs::canonicalize(&att_dir) {
            Ok(p) => p,
            Err(e) => return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("attachment folder error: {}", e) }))),
        };

        let dest_path = {
            let base = PathBuf::from(&safe_name);
            let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or(&safe_name).to_string();
            let ext = base.extension().and_then(|s| s.to_str()).map(|s| format!(".{}", s)).unwrap_or_default();
            let mut candidate = att_dir_canon.join(&safe_name);
            let mut i = 1usize;
            while candidate.exists() {
                candidate = att_dir_canon.join(format!("{}-{}{}", stem, i, ext));
                i += 1;
                if i > 1000 { break; }
            }
            candidate
        };
        let remote_path = format!("{}{}", remote_dir, name.trim_end_matches('\r'));
        let pull_out = std::process::Command::new("adb")
            .args(["pull", &remote_path, &dest_path.to_string_lossy()])
            .output();
        match pull_out {
            Ok(out) if out.status.success() => {
                let saved_name = dest_path.file_name().and_then(|s| s.to_str()).unwrap_or(&safe_name).to_string();
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "name": saved_name, "path": dest_path.to_string_lossy() })));
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb pull failed: {}", msg) })));
            }
            Err(e) => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb failed: {}", e) })));
            }
        }
    }

    // POST /api/adb/sms  { "phone": "+8613...", "message": "..." }
    if method == Method::POST && path == "/api/adb/sms" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        struct SmsRequest { phone: String, message: String }
        let payload: SmsRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let raw = payload.phone.trim();
        let mut phone = String::with_capacity(raw.len());
        for (i, ch) in raw.chars().enumerate() {
            if ch == '+' && i == 0 { phone.push(ch); }
            else if ch.is_ascii_digit() { phone.push(ch); }
        }
        if phone.is_empty() || phone == "+" || !phone.chars().skip(if phone.starts_with('+') { 1 } else { 0 }).all(|c| c.is_ascii_digit()) {
            return Ok(text_response(StatusCode::BAD_REQUEST, "invalid phone number"));
        }
        let message = payload.message.trim().to_string();
        if message.is_empty() {
            return Ok(text_response(StatusCode::BAD_REQUEST, "message required"));
        }
        // Escape single quotes for the device shell single-quoted string: ' -> '\''
        let escaped_msg = message.replace('\'', "'\\''");
        let shell_cmd = format!(
            "am start -a android.intent.action.SENDTO -d sms:{} --es sms_body '{}'",
            phone, escaped_msg
        );
        let output = std::process::Command::new("adb")
            .args(["shell", &shell_cmd])
            .output();
        match output {
            Ok(out) if out.status.success() => {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "phone": phone })));
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let msg = if !stderr.is_empty() { stderr } else { stdout };
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb sms failed: {}", msg)));
            }
            Err(e) => {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("adb failed: {}", e)));
            }
        }
    }

    // POST /api/root  { "path": "/abs/folder" }
    if method == Method::POST && path == "/api/root" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        struct RootRequest { path: String }
        let payload: RootRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
        let requested = expand_tilde(payload.path.trim(), &home);
        let candidate = match std::fs::canonicalize(&requested) {
            Ok(p) => p,
            Err(_) => return Ok(text_response(StatusCode::NOT_FOUND, "folder not found")),
        };
        if !candidate.is_dir() {
            return Ok(text_response(StatusCode::BAD_REQUEST, "not a directory"));
        }
        let start = state.lock().unwrap().start.clone();
        if !is_allowed_root(&candidate, &start) {
            return Ok(text_response(StatusCode::FORBIDDEN, "folder outside the vault"));
        }
        let fresh = load_all(&candidate, &start);
        let count = fresh.len();
        {
            let mut st = state.lock().unwrap();
            st.root = candidate.clone();
            st.db = fresh;
        }
        let _ = save_saved_root(&candidate);
        return Ok(json_response(
            StatusCode::OK,
            &serde_json::json!({ "root": candidate.to_string_lossy(), "contacts": count }),
        ));
    }

    // POST /api/layout?recompute=1 — one-off layout from currently enabled
    // categories only. Never reads or writes the default positions cache.
    if method == Method::POST && path == "/api/layout" {
        if !query.as_deref().unwrap_or("").contains("recompute=1") {
            return Ok(text_response(StatusCode::BAD_REQUEST, "recompute=1 required"));
        }
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct LayoutRequest {
            #[serde(default)]
            hidden_categories: Vec<String>,
            #[serde(default)]
            require_all_categories_visible: bool,
        }
        let payload: LayoutRequest = match serde_json::from_str(&body_str) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let filtered = {
            let st = state.lock().unwrap();
            filter_layout_db(&st.db, &payload.hidden_categories, payload.require_all_categories_visible)
        };
        let positions = compute_layout(&filtered);
        return Ok(json_response(StatusCode::OK, &positions));
    }

    // GET /api/layout (optional ?recompute=1 to force recompute)
    if method == Method::GET && path == "/api/layout" {
        let recompute = query.as_deref().unwrap_or("").contains("recompute=1");
        let root = state.lock().unwrap().root.clone();
        let cache = positions_cache_path(&root);
        let cache_old = positions_cache_path_old(&root);
        let hash = compute_file_hash(&root);
        let positions = if !recompute {
            if let Some(cached) = load_positions_cache(&cache, &hash) {
                cached
            } else if let Some(cached) = load_positions_cache(&cache_old, &hash) {
                save_positions_cache(&cache, &root, &hash, &cached);
                cached
            } else {
                let st = state.lock().unwrap();
                let pos = compute_layout(&st.db);
                drop(st);
                save_positions_cache(&cache, &root, &hash, &pos);
                pos
            }
        } else {
            let st = state.lock().unwrap();
            let pos = compute_layout(&st.db);
            drop(st);
            save_positions_cache(&cache, &root, &hash, &pos);
            pos
        };
        return Ok(json_response(StatusCode::OK, &positions));
    }

    // GET /api/graph
    if method == Method::GET && path == "/api/graph" {
        let st = state.lock().unwrap();
        let g = build_graph(&st.db);
        return Ok(json_response(StatusCode::OK, &g));
    }

    // GET /api/contacts?compact=1&offset=0&limit=1000
    if method == Method::GET && path == "/api/contacts" {
        let compact = parse_query_param(&query, "compact").as_deref() == Some("1");
        let include_hidden = parse_query_param(&query, "includeHidden").as_deref() == Some("1");
        let offset = parse_query_param(&query, "offset").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
        let limit = parse_query_param(&query, "limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(usize::MAX);
        let st = state.lock().unwrap();
        if compact {
            let mut list: Vec<CompactContact> = st.db.values().filter(|c| include_hidden || !c.hidden).map(to_compact).collect();
            list.sort_by(|a, b| a.name.cmp(&b.name));
            let end = (offset + limit).min(list.len());
            let slice = if offset < list.len() { list[offset..end].to_vec() } else { Vec::new() };
            return Ok(json_response(StatusCode::OK, &slice));
        } else {
            let mut list: Vec<Contact> = st.db.values().filter(|c| include_hidden || !c.hidden).cloned().collect();
            list.sort_by(|a, b| a.name.cmp(&b.name));
            let end = (offset + limit).min(list.len());
            let slice = if offset < list.len() { list[offset..end].to_vec() } else { Vec::new() };
            return Ok(json_response(StatusCode::OK, &slice));
        }
    }

    // GET /api/reload  (re-scan the folder)
    if method == Method::GET && path == "/api/reload" {
        let (root, start) = { let st = state.lock().unwrap(); (st.root.clone(), st.start.clone()) };
        let fresh = load_all(&root, &start);
        {
            let mut st = state.lock().unwrap();
            st.db = fresh;
        }
        let st = state.lock().unwrap();
        let list: Vec<&Contact> = st.db.values().collect();
        return Ok(json_response(StatusCode::OK, &list));
    }

    // GET /api/contacts/:uid  (exact, no subpath)
    if method == Method::GET && path.starts_with("/api/contacts/") {
        let rest = &path["/api/contacts/".len()..];
        if !rest.contains('/') {
            let uid = urldecode(rest);
            let st = state.lock().unwrap();
            if let Some(c) = st.db.get(&uid) {
                return Ok(json_response(StatusCode::OK, c));
            }
            return Ok(not_found());
        }
    }

    // GET /api/photo/:uid
    if method == Method::GET && path.starts_with("/api/photo/") {
        let uid = urldecode(&path["/api/photo/".len()..]);
        let st = state.lock().unwrap();
        if let Some(c) = st.db.get(&uid) {
            if let Some(b64) = &c.photo_b64 {
                use base64::Engine;
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                    let ct = match c.photo_type.as_deref() {
                        Some("png") => "image/png",
                        Some("gif") => "image/gif",
                        _ => "image/jpeg",
                    };
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", ct)
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Body::from(bytes))
                        .unwrap();
                    return Ok(resp);
                }
            }
        }
        return Ok(not_found());
    }

    // GET /api/search?q=
    if method == Method::GET && path == "/api/search" {
        let q_raw = query.as_deref().unwrap_or("");
        let q_raw = q_raw.strip_prefix("q=").unwrap_or(q_raw);
        let q = q_raw.to_lowercase();
        let include_hidden = parse_query_param(&query, "includeHidden").as_deref() == Some("1");
        let q_terms: Vec<String> = q.split_whitespace().filter(|t| !t.is_empty()).map(|t| t.to_string()).collect();
        let norm_phone = |s: &str| s.chars().filter(|c| c.is_ascii_digit() || *c == '+').collect::<String>();
        let q_phone = norm_phone(&q);
        let st = state.lock().unwrap();
        let results: Vec<&Contact> = st.db.values().filter(|c| {
            if !include_hidden && c.hidden { return false; }
            if q.is_empty() { return true; }
            let base_match = c.name.to_lowercase().contains(&q)
                || c.nickname.to_lowercase().contains(&q)
                || c.uid.to_lowercase().contains(&q)
                || c.id.to_lowercase().contains(&q)
                || c.emails.iter().any(|e| e.value.to_lowercase().contains(&q))
                || c.phones.iter().any(|p| {
                    p.value.to_lowercase().contains(&q)
                        || (!q_phone.is_empty() && norm_phone(&p.value).contains(&q_phone))
                })
                || c.addresses.iter().any(|a| a.value.to_lowercase().contains(&q))
                || c.private_fields.iter().any(|f| f.key.to_lowercase().contains(&q) || f.value.to_lowercase().contains(&q))
                || c.note.to_lowercase().contains(&q)
                || c.title.to_lowercase().contains(&q)
                || c.org.to_lowercase().contains(&q)
                || c.categories.iter().any(|cat| cat.to_lowercase().contains(&q));
            if base_match { return true; }
            // Combined phonetic name search: terms across X-PHONETIC-LAST-NAME + X-PHONETIC-FIRST-NAME, either order
            let mut p_last = String::new();
            let mut p_first = String::new();
            for f in &c.private_fields {
                let k = f.key.to_uppercase();
                if k == "X-PHONETIC-LAST-NAME" { p_last = f.value.to_lowercase(); }
                if k == "X-PHONETIC-FIRST-NAME" { p_first = f.value.to_lowercase(); }
            }
            if !p_last.is_empty() || !p_first.is_empty() {
                let phonetic_hay = format!("{} {} {} {}", p_last, p_first, p_first, p_last);
                if !q_terms.is_empty() && q_terms.iter().all(|t| phonetic_hay.contains(t)) { return true; }
            }
            false
        }).collect();
        return Ok(json_response(StatusCode::OK, &results));
    }

    // POST /api/contacts/:id/uid -- create a UID for a card that has none
    if method == Method::POST
        && path.starts_with("/api/contacts/")
        && path.ends_with("/uid")
        && path.len() > "/api/contacts/".len() + 4
    {
        let rest = &path["/api/contacts/".len()..path.len() - 4];
        let id = urldecode(rest.trim_end_matches('/'));
        let mut st = state.lock().unwrap();
        let Some(existing) = st.db.get(&id).cloned() else {
            return Ok(not_found());
        };
        // Idempotent: a card that already has a real UID is returned unchanged.
        if existing.has_uid && !existing.uid.is_empty() {
            return Ok(json_response(StatusCode::OK, &existing));
        }
        let mut new_uid = generate_uuid_v4();
        let mut guard = 0;
        while st.db.contains_key(&new_uid) && guard < 8 {
            new_uid = generate_uuid_v4();
            guard += 1;
        }
        let raw = match fs::read_to_string(&existing.file_path) {
            Ok(r) => r,
            Err(e) => {
                return Ok(text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("read error: {}", e),
                ))
            }
        };
        if let Err(e) = fs::write(&existing.file_path, set_uid_line(&raw, &new_uid)) {
            return Ok(text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("write error: {}", e),
            ));
        }
        let Some(updated) = parse_vcard(&PathBuf::from(&existing.file_path)) else {
            return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error"));
        };
        let base = st.start.clone();
        let old_id = id.clone();
        st.db.remove(&id);
        st.db.insert(updated.uid.clone(), updated.clone());
        let mut v = serde_json::to_value(&updated).unwrap_or_else(|_| serde_json::json!({}));
        match move_attachments_dir(&base, &old_id, &updated.uid) {
            Ok(_) => {}
            Err(e) if e == "conflict" => {
                v["attachment_move_conflict"] = serde_json::json!(
                    format!("Attachment folder exists for both {} and {}; kept old folder in place", old_id, updated.uid)
                );
            }
            Err(e) => {
                v["attachment_move_conflict"] = serde_json::json!(format!("Attachment move failed: {}", e));
            }
        }
        return Ok(json_response(StatusCode::OK, &v));
    }

    // POST /api/contacts/:id/photo -- replace the photo, editing only the PHOTO line
    if method == Method::POST
        && path.starts_with("/api/contacts/")
        && path.ends_with("/photo")
        && path.len() > "/api/contacts/".len() + 6
    {
        let rest = &path["/api/contacts/".len()..path.len() - 6];
        let id = urldecode(rest.trim_end_matches('/'));
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let upload: PhotoUpload = match serde_json::from_slice(&body_bytes) {
            Ok(u) => u,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let mut b64 = upload.b64.trim().to_string();
        if let Some(idx) = b64.find("base64,") {
            b64 = b64[idx + 7..].to_string();
        }
        b64.retain(|c| !c.is_whitespace());
        if b64.is_empty() {
            return Ok(text_response(StatusCode::BAD_REQUEST, "empty photo"));
        }
        use base64::Engine;
        let bytes = match base64::engine::general_purpose::STANDARD.decode(&b64) {
            Ok(b) => b,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad base64")),
        };
        if bytes.len() > 2_000_000 {
            return Ok(text_response(StatusCode::PAYLOAD_TOO_LARGE, "photo too large"));
        }
        let ty = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "jpeg"
        } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
            "png"
        } else {
            return Ok(text_response(StatusCode::BAD_REQUEST, "not a jpeg/png"));
        };
        let mut st = state.lock().unwrap();
        let Some(existing) = st.db.get(&id).cloned() else {
            return Ok(not_found());
        };
        let raw = match fs::read_to_string(&existing.file_path) {
            Ok(r) => r,
            Err(e) => {
                return Ok(text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("read error: {}", e),
                ))
            }
        };
        let line = format!("PHOTO;ENCODING=b;TYPE={}:{}", ty.to_uppercase(), b64);
        if let Err(e) = fs::write(&existing.file_path, rewrite_photo(&raw, Some(line))) {
            return Ok(text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("write error: {}", e),
            ));
        }
        let Some(updated) = parse_vcard(&PathBuf::from(&existing.file_path)) else {
            return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error"));
        };
        st.db.remove(&id);
        st.db.insert(updated.uid.clone(), updated.clone());
        return Ok(json_response(StatusCode::OK, &updated));
    }

    // DELETE /api/contacts/:id/photo -- remove the PHOTO line only
    if method == Method::DELETE
        && path.starts_with("/api/contacts/")
        && path.ends_with("/photo")
        && path.len() > "/api/contacts/".len() + 6
    {
        let rest = &path["/api/contacts/".len()..path.len() - 6];
        let id = urldecode(rest.trim_end_matches('/'));
        let mut st = state.lock().unwrap();
        let Some(existing) = st.db.get(&id).cloned() else {
            return Ok(not_found());
        };
        let raw = match fs::read_to_string(&existing.file_path) {
            Ok(r) => r,
            Err(e) => {
                return Ok(text_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("read error: {}", e),
                ))
            }
        };
        if let Err(e) = fs::write(&existing.file_path, rewrite_photo(&raw, None)) {
            return Ok(text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("write error: {}", e),
            ));
        }
        let Some(updated) = parse_vcard(&PathBuf::from(&existing.file_path)) else {
            return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error"));
        };
        st.db.remove(&id);
        st.db.insert(updated.uid.clone(), updated.clone());
        return Ok(json_response(StatusCode::OK, &updated));
    }

    // POST /api/categories/export-android  { "categoryId": "cat:family" }
    if method == Method::POST && path == "/api/categories/export-android" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CategoryExportRequest { category_id: String }
        let payload: CategoryExportRequest = match serde_json::from_slice(&body_bytes) {
            Ok(v) => v,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        let contacts = {
            let st = state.lock().unwrap();
            category_related_contacts(&st.db, &payload.category_id)
        };
        if contacts.is_empty() {
            return Ok(json_response(StatusCode::OK, &serde_json::json!({
                "ok": false,
                "error": "no visible contacts in this category"
            })));
        }
        let path_name = if payload.category_id == "cat:__uncategorized__" {
            "uncategorized"
        } else {
            category_id_path(&payload.category_id).unwrap_or("category")
        };
        let file_name = format!(
            "{}-{}.vcf",
            sanitize_export_name(path_name, "category", 60),
            contacts.len()
        );
        let mut body = match adb_push_vcard_and_import(&file_name, &build_vcard_bundle(&contacts)) {
            Ok(v) => v,
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        };
        if body.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            body["count"] = serde_json::json!(contacts.len());
        }
        return Ok(json_response(StatusCode::OK, &body));
    }

    // ---- Attachments (convention: <root>/attachments/<uid>/; log.yaml is the structured review log) ----
    if path.starts_with("/api/contacts/") {
        let rest = &path["/api/contacts/".len()..];
        // POST /api/contacts/:id/move  { "dir": "/abs/path" }
        if method == Method::POST && rest.ends_with("/move") && rest.len() > "/move".len() {
            let id = urldecode(rest[..rest.len() - "/move".len()].trim_end_matches('/'));
            let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
            #[derive(Deserialize)]
            struct MoveBody { dir: String }
            let body: MoveBody = match serde_json::from_slice(&body_bytes) {
                Ok(b) => b,
                Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
            };
            let target_dir_raw = body.dir.trim();
            if target_dir_raw.is_empty() { return Ok(text_response(StatusCode::BAD_REQUEST, "dir required")); }
            let target_dir = std::fs::canonicalize(PathBuf::from(target_dir_raw))
                .unwrap_or_else(|_| PathBuf::from(target_dir_raw));

            let (start, existing) = {
                let st = state.lock().unwrap();
                let Some(c) = st.db.get(&id) else { return Ok(not_found()); };
                (st.start.clone(), c.clone())
            };
            let start_canon = std::fs::canonicalize(&start).unwrap_or_else(|_| start.clone());
            if !target_dir.starts_with(&start_canon) {
                return Ok(text_response(StatusCode::FORBIDDEN, "target folder outside vault"));
            }
            let attachments_root = start_canon.join("attachments");
            if target_dir == attachments_root || target_dir.starts_with(attachments_root.join("")) {
                return Ok(text_response(StatusCode::BAD_REQUEST, "cannot move VCF into attachments folder"));
            }
            if !target_dir.is_dir() {
                return Ok(text_response(StatusCode::BAD_REQUEST, "target is not a directory"));
            }

            let old_path = PathBuf::from(&existing.file_path);
            let file_name = old_path.file_name().map(|n| n.to_os_string()).unwrap_or_else(|| std::ffi::OsString::from(format!("{}.vcf", existing.uid)));
            let new_path = target_dir.join(&file_name);
            if new_path == old_path {
                return Ok(json_response(StatusCode::OK, &existing));
            }
            if new_path.exists() {
                return Ok(text_response(StatusCode::CONFLICT, "target vcf file already exists"));
            }

            if let Err(e) = std::fs::rename(&old_path, &new_path) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("move failed: {}", e)));
            }

            let Some(updated) = parse_vcard(&new_path) else {
                let _ = std::fs::rename(&new_path, &old_path);
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error after move"));
            };
            let mut st = state.lock().unwrap();
            st.db.remove(&id);
            st.db.insert(updated.uid.clone(), updated.clone());
            return Ok(json_response(StatusCode::OK, &updated));
        }

        // GET/PUT /api/contacts/:id/source
        if let Some(id_part) = rest.strip_suffix("/source") {
            let id = urldecode(id_part.trim_end_matches('/'));
            if method == Method::GET {
                let (file_path, uid) = {
                    let st = state.lock().unwrap();
                    let Some(c) = st.db.get(&id) else { return Ok(not_found()); };
                    (c.file_path.clone(), c.uid.clone())
                };
                let source = match fs::read_to_string(&file_path) {
                    Ok(s) => s,
                    Err(e) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("read error: {}", e))),
                };
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "id": uid, "uid": uid, "file_path": file_path, "source": source })));
            }
            if method == Method::PUT {
                let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
                #[derive(Deserialize)]
                struct SourceBody { source: String }
                let body: SourceBody = match serde_json::from_slice(&body_bytes) {
                    Ok(b) => b,
                    Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
                };
                let source = body.source;
                if source.trim().is_empty() {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "empty vcf source"));
                }
                let upper = source.to_uppercase();
                if !upper.contains("BEGIN:VCARD") || !upper.contains("END:VCARD") {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "invalid vcf format: missing BEGIN:VCARD/END:VCARD"));
                }
                let (existing, base) = {
                    let st = state.lock().unwrap();
                    let Some(c) = st.db.get(&id).cloned() else { return Ok(not_found()); };
                    (c, st.start.clone())
                };
                let old_path = PathBuf::from(&existing.file_path);
                let Some(parsed) = parse_vcard_str(&source, &old_path) else {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "invalid vcf format"));
                };
                let new_uid = parsed.uid.trim().to_string();
                if new_uid.is_empty() {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "invalid vcf: missing UID"));
                }
                if !is_valid_vcard_date(&parsed.bday) || !is_valid_vcard_date(&parsed.anniversary) {
                    return Ok(text_response(StatusCode::BAD_REQUEST, "invalid vcf date format"));
                }
                let mut st = state.lock().unwrap();
                // re-check existing under lock
                let Some(existing2) = st.db.get(&id).cloned() else { return Ok(not_found()); };
                let old_path = PathBuf::from(&existing2.file_path);
                let uid_changed = new_uid != id;
                let new_path = if uid_changed {
                    old_path.parent().unwrap_or(base.as_path()).join(format!("{}.vcf", new_uid))
                } else {
                    old_path.clone()
                };
                if uid_changed {
                    if let Err(e) = safe_attachment_name(&new_uid) {
                        return Ok(text_response(StatusCode::BAD_REQUEST, &format!("invalid uid: {}", e)));
                    }
                    if st.db.contains_key(&new_uid) {
                        return Ok(text_response(StatusCode::CONFLICT, "uid already exists"));
                    }
                    if new_path.exists() {
                        return Ok(text_response(StatusCode::CONFLICT, "vcf file already exists for new uid"));
                    }
                    let new_att = person_attachments_dir(&base, &new_uid);
                    if new_att.exists() {
                        return Ok(text_response(StatusCode::CONFLICT, "attachment folder already exists for new uid"));
                    }
                }
                if let Some(parent) = new_path.parent() { let _ = std::fs::create_dir_all(parent); }
                let tmp = new_path.with_extension("vcf.tmp");
                if let Err(e) = fs::write(&tmp, source.as_bytes()) {
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
                }
                if let Err(e) = fs::rename(&tmp, &new_path) {
                    let _ = fs::remove_file(&tmp);
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
                }
                if uid_changed {
                    if let Err(e) = move_attachments_dir(&base, &id, &new_uid) {
                        let _ = fs::remove_file(&new_path);
                        return Ok(text_response(StatusCode::CONFLICT, &format!("attachment move failed: {}", e)));
                    }
                    if old_path != new_path {
                        if let Err(e) = fs::remove_file(&old_path) {
                            let _ = fs::remove_file(&new_path);
                            let _ = move_attachments_dir(&base, &new_uid, &id);
                            return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("old vcf remove failed: {}", e)));
                        }
                    }
                    st.db.remove(&id);
                }
                let Some(updated) = parse_vcard(&new_path) else {
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "saved but reparse failed"));
                };
                st.db.remove(&id);
                st.db.insert(updated.uid.clone(), updated.clone());
                return Ok(json_response(StatusCode::OK, &updated));
            }
            return Ok(text_response(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"));
        }

        // POST /api/contacts/:id/call-log-import
        if method == Method::POST && rest.ends_with("/call-log-import") && rest.len() > "/call-log-import".len() {
            let id = urldecode(rest[..rest.len() - "/call-log-import".len()].trim_end_matches('/'));
            let (base, contact) = {
                let st = state.lock().unwrap();
                let Some(c) = st.db.get(&id).cloned() else { return Ok(not_found()); };
                (st.start.clone(), c)
            };
            let uid = contact.uid.trim().to_string();
            if uid.is_empty() || !contact.has_uid {
                return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": "Contact has no UID" })));
            }
            if contact.phones.is_empty() {
                return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": "Contact has no phone numbers" })));
            }

            let output = std::process::Command::new("adb")
                .args(["shell", "content", "query", "--uri", "content://call_log/calls"])
                .output();
            let output = match output {
                Ok(o) => o,
                Err(e) => return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb failed: {}", e) }))),
            };
            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).to_string();
            if !output.status.success() {
                let msg = if stderr.trim().is_empty() { stdout.trim().to_string() } else { stderr.trim().to_string() };
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": false, "error": format!("adb call log query failed: {}", msg) })));
            }

            let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64;
            let rows = parse_call_log_rows(&stdout);

            let entries = call_entries_for_rows(&rows, &contact.phones, now_ms);
            let matched_count = entries.len();
            if entries.is_empty() {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "imported": 0, "matched": 0, "scanned": rows.len(), "message": "No matching calls in last 7 days" })));
            }

            let dir = person_attachments_dir(&base, &uid);
            if let Err(e) = std::fs::create_dir_all(&dir) {
                return Ok(json_response(StatusCode::INTERNAL_SERVER_ERROR, &serde_json::json!({ "ok": false, "error": format!("folder error: {}", e) })));
            }
            let yaml_path = dir.join("log.yaml");
            let existing_yaml = std::fs::read_to_string(&yaml_path).unwrap_or_default();
            let outcome = match logyaml::append_entries(&existing_yaml, &entries) {
                Ok(o) => o,
                Err(e) => return Ok(json_response(StatusCode::INTERNAL_SERVER_ERROR, &serde_json::json!({ "ok": false, "error": format!("log.yaml: {}", e.error) }))),
            };
            if outcome.added == 0 {
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "imported": 0, "matched": matched_count, "scanned": rows.len(), "message": "No new calls (all duplicates)" })));
            }
            if let Err(e) = logyaml::write_log_yaml(&yaml_path, &outcome.content) {
                return Ok(json_response(StatusCode::INTERNAL_SERVER_ERROR, &serde_json::json!({ "ok": false, "error": format!("log.yaml write error: {}", e) })));
            }

            return Ok(json_response(StatusCode::OK, &serde_json::json!({
                "ok": true,
                "imported": outcome.added,
                "reviews_added": outcome.added,
                "matched": matched_count,
                "scanned": rows.len(),
                "message": format!("Imported {} call log review(s)", outcome.added)
            })));
        }

        // POST /api/contacts/:id/export-android
        if method == Method::POST && rest.ends_with("/export-android") && rest.len() > "/export-android".len() {
            let id = urldecode(rest[..rest.len() - "/export-android".len()].trim_end_matches('/'));
            let contact = {
                let st = state.lock().unwrap();
                let Some(c) = st.db.get(&id).cloned() else { return Ok(not_found()); };
                c
            };
            let file_name = format!(
                "{}-{}.vcf",
                sanitize_export_name(&contact.name, "contact", 60),
                sanitize_export_name(&contact.uid, "no-uid", 64)
            );
            let body = match adb_push_vcard_and_import(&file_name, &serialize_vcard_v3(&contact)) {
                Ok(v) => v,
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            };
            return Ok(json_response(StatusCode::OK, &body));
        }

        // POST /api/contacts/:id/hide-vcf
        if method == Method::POST && rest.ends_with("/hide-vcf") && rest.len() > "/hide-vcf".len() {
            let id = urldecode(rest[..rest.len() - "/hide-vcf".len()].trim_end_matches('/'));
            let (start, existing) = {
                let st = state.lock().unwrap();
                let Some(c) = st.db.get(&id) else { return Ok(not_found()); };
                (st.start.clone(), c.clone())
            };
            let old_path = PathBuf::from(&existing.file_path);
            if !old_path.is_file() {
                return Ok(text_response(StatusCode::NOT_FOUND, "vcf file not found"));
            }
            let start_canon = std::fs::canonicalize(&start).unwrap_or_else(|_| start.clone());
            let old_canon = std::fs::canonicalize(&old_path).unwrap_or_else(|_| old_path.clone());
            if !old_canon.starts_with(&start_canon) {
                return Ok(text_response(StatusCode::FORBIDDEN, "vcf outside vault"));
            }
            let file_name = old_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if file_name.is_empty() {
                return Ok(text_response(StatusCode::BAD_REQUEST, "invalid vcf filename"));
            }
            let hidden_name = if file_name.starts_with('.') { file_name.clone() } else { format!(".{}", file_name) };
            let hidden_path = old_path.with_file_name(&hidden_name);
            if hidden_path.exists() {
                return Ok(text_response(StatusCode::CONFLICT, "hidden vcf already exists"));
            }
            if let Err(e) = std::fs::rename(&old_path, &hidden_path) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("hide failed: {}", e)));
            }
            let Some(updated) = parse_vcard(&hidden_path) else {
                let _ = std::fs::rename(&hidden_path, &old_path);
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error after hide"));
            };
            let mut st = state.lock().unwrap();
            st.db.remove(&id);
            st.db.remove(&existing.uid);
            st.db.insert(updated.uid.clone(), updated.clone());
            return Ok(json_response(StatusCode::OK, &updated));
        }

        // POST /api/contacts/:id/unhide-vcf
        if method == Method::POST && rest.ends_with("/unhide-vcf") && rest.len() > "/unhide-vcf".len() {
            let id = urldecode(rest[..rest.len() - "/unhide-vcf".len()].trim_end_matches('/'));
            let (start, existing) = {
                let st = state.lock().unwrap();
                let Some(c) = st.db.get(&id) else { return Ok(not_found()); };
                (st.start.clone(), c.clone())
            };
            let old_path = PathBuf::from(&existing.file_path);
            if !old_path.is_file() {
                return Ok(text_response(StatusCode::NOT_FOUND, "vcf file not found"));
            }
            let start_canon = std::fs::canonicalize(&start).unwrap_or_else(|_| start.clone());
            let old_canon = std::fs::canonicalize(&old_path).unwrap_or_else(|_| old_path.clone());
            if !old_canon.starts_with(&start_canon) {
                return Ok(text_response(StatusCode::FORBIDDEN, "vcf outside vault"));
            }
            let file_name = old_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let unhidden_name = file_name.strip_prefix('.').unwrap_or(&file_name).to_string();
            if unhidden_name.is_empty() || unhidden_name == "vcf" {
                return Ok(text_response(StatusCode::BAD_REQUEST, "invalid hidden vcf filename"));
            }
            let unhidden_path = old_path.with_file_name(&unhidden_name);
            if unhidden_path.exists() {
                return Ok(text_response(StatusCode::CONFLICT, "unhidden vcf already exists"));
            }
            if let Err(e) = std::fs::rename(&old_path, &unhidden_path) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("unhide failed: {}", e)));
            }
            let Some(updated) = parse_vcard(&unhidden_path) else {
                let _ = std::fs::rename(&unhidden_path, &old_path);
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, "reparse error after unhide"));
            };
            let mut st = state.lock().unwrap();
            st.db.remove(&id);
            st.db.remove(&existing.uid);
            st.db.insert(updated.uid.clone(), updated.clone());
            return Ok(json_response(StatusCode::OK, &updated));
        }

        // GET/PUT /api/contacts/:id/log-yaml and POST /api/contacts/:id/reviews
        if rest.ends_with("/log-yaml") && rest.len() > "/log-yaml".len() {
            let id = urldecode(rest[..rest.len() - "/log-yaml".len()].trim_end_matches('/'));
            let Some((root, contact_uid)) = resolve_attachment_owner(&state, &id) else { return Ok(not_found()); };
            let dir = person_attachments_dir(&root, &contact_uid);
            let path = dir.join("log.yaml");
            if method == Method::GET {
                let content = std::fs::read_to_string(&path).unwrap_or_default();
                return Ok(json_response(StatusCode::OK, &serde_json::json!({
                    "exists": path.is_file(),
                    "content": content,
                    "mtime": file_mtime_secs(&path),
                })));
            }
            if method == Method::PUT {
                #[derive(Deserialize)]
                struct YamlBody { content: String, mtime: Option<u64> }
                let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
                let body: YamlBody = match serde_json::from_slice(&body_bytes) {
                    Ok(b) => b,
                    Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
                };
                let parsed = match logyaml::validate(&body.content) {
                    Ok(p) => p,
                    Err(e) => return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": e.error, "path": e.path }))),
                };
                let current = file_mtime_secs(&path);
                if !mtime_matches(current, body.mtime) {
                    return Ok(json_response(StatusCode::CONFLICT, &serde_json::json!({ "ok": false, "error": "file changed", "mtime": current })));
                }
                if let Err(e) = logyaml::write_log_yaml(&path, &body.content) {
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
                }
                return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "warnings": parsed.warnings })));
            }
        }

        if method == Method::POST && rest.ends_with("/reviews") && rest.len() > "/reviews".len() {
            let id = urldecode(rest[..rest.len() - "/reviews".len()].trim_end_matches('/'));
            let Some((root, contact_uid)) = resolve_attachment_owner(&state, &id) else { return Ok(not_found()); };
            let dir = person_attachments_dir(&root, &contact_uid);
            let path = dir.join("log.yaml");
            #[derive(Deserialize)]
            struct ReviewIn { time: Option<String>, task: String, kind: Option<String> }
            #[derive(Deserialize)]
            struct ReviewsBody { entries: Vec<ReviewIn> }
            let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
            let body: ReviewsBody = match serde_json::from_slice(&body_bytes) {
                Ok(b) => b,
                Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
            };
            let existing = std::fs::read_to_string(&path).unwrap_or_default();
            let mut entries: Vec<logyaml::ReviewEntry> = Vec::new();
            for (i, e) in body.entries.iter().enumerate() {
                let task = e.task.clone();
                if task.trim().is_empty() {
                    return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": format!("reviews[{}].task is required", i), "path": format!("reviews[{}].task", i) })));
                }
                let kind = e.kind.clone().unwrap_or_else(|| "manual".to_string());
                if !matches!(kind.as_str(), "call" | "note" | "manual") {
                    return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": format!("reviews[{}].kind: kind must be one of call, note, manual", i), "path": format!("reviews[{}].kind", i) })));
                }
                let time = e.time.clone().filter(|t| !t.trim().is_empty()).unwrap_or_else(log_now);
                entries.push(logyaml::new_entry(time, task, &kind));
            }
            let outcome = match logyaml::append_entries(&existing, &entries) {
                Ok(o) => o,
                Err(e) => return Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": e.error, "path": e.path }))),
            };
            if outcome.added > 0 {
                if let Err(e) = logyaml::write_log_yaml(&path, &outcome.content) {
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
                }
            }
            return Ok(json_response(StatusCode::OK, &serde_json::json!({
                "ok": true, "added": outcome.added, "skipped": outcome.skipped, "content": outcome.content,
            })));
        }

        // POST /api/contacts/:id/recording/start|stop
        if (rest.ends_with("/recording/start") || rest.ends_with("/recording/stop")) && method == Method::POST {
            let is_start = rest.ends_with("/recording/start");
            let suffix = if is_start { "/recording/start" } else { "/recording/stop" };
            let id = urldecode(rest[..rest.len() - suffix.len()].trim_end_matches('/'));
            let Some((root, contact_uid)) = resolve_attachment_owner(&state, &id) else { return Ok(not_found()); };
            let dir = person_attachments_dir(&root, &contact_uid);
            let result = if is_start {
                start_audio_recording(&dir, &contact_uid)
            } else {
                stop_audio_recording(&contact_uid)
            };
            return match result {
                Ok(v) => Ok(json_response(StatusCode::OK, &v)),
                Err(e) => Ok(json_response(StatusCode::BAD_REQUEST, &serde_json::json!({ "ok": false, "error": e }))),
            };
        }

        // /api/contacts/:id/attachments...
        if let Some(after) = rest.strip_suffix("/attachments/open-folder").filter(|s| !s.is_empty()) {
            if method == Method::POST {
                let id = urldecode(after.trim_end_matches('/'));
                let Some((root, contact_uid)) = resolve_attachment_owner(&state, &id) else { return Ok(not_found()); };
                let dir = person_attachments_dir(&root, &contact_uid);
                if let Err(e) = std::fs::create_dir_all(&dir) {
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("folder error: {}", e)));
                }
                let dir_canon = match std::fs::canonicalize(&dir) {
                    Ok(p) => p,
                    Err(e) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("folder error: {}", e))),
                };
                let status = std::process::Command::new("xdg-open").arg(&dir_canon).status();
                match status {
                    Ok(s) if s.success() => return Ok(json_response(StatusCode::OK, &serde_json::json!({ "ok": true, "path": dir_canon.to_string_lossy() }))),
                    Ok(s) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("xdg-open exited with {}", s))),
                    Err(e) => return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("xdg-open failed: {}", e))),
                }
            }
        }

        // GET /api/contacts/:id/attachments  (list) or /attachments/<name> (serve)
        if let Some(after) = rest.find("/attachments").map(|i| &rest[i + "/attachments".len()..]) {
            let before = &rest[..rest.find("/attachments").unwrap()];
            let id = urldecode(before.trim_end_matches('/'));
            let Some((root, contact_uid)) = resolve_attachment_owner(&state, &id) else { return Ok(not_found()); };
            if after.is_empty() || after == "/" {
                if method == Method::GET {
                    return Ok(json_response(StatusCode::OK, &attachment_list_for(&root, &contact_uid)));
                }
            } else if let Some(name_raw) = after.strip_prefix('/') {
                if method == Method::GET {
                    let name = urldecode(name_raw);
                    let path = match resolve_attachment_path(&root, &contact_uid, &name) {
                        Ok(p) => p,
                        Err(e) => {
                            let status = if e == "attachment not found" || e == "attachment folder not found" { StatusCode::NOT_FOUND } else { StatusCode::BAD_REQUEST };
                            return Ok(text_response(status, &e));
                        }
                    };
                    let bytes = match std::fs::read(&path) {
                        Ok(b) => b,
                        Err(_) => return Ok(text_response(StatusCode::NOT_FOUND, "attachment not found")),
                    };
                    let ct = attachment_content_type(&name);
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", ct)
                        .header("X-Content-Type-Options", "nosniff")
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Body::from(bytes))
                        .unwrap();
                    return Ok(resp);
                }
            }
        }
    }

    // PUT /api/contacts/:uid
    // POST /api/contacts  (create a card; the server assigns the UUID and file)
    if method == Method::POST && path == "/api/contacts" {
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        let payload: NewContact = match serde_json::from_str(&body_str) {
            Ok(c) => c,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        if payload.name.trim().is_empty() && payload.first_name.trim().is_empty() && payload.last_name.trim().is_empty() {
            return Ok(text_response(StatusCode::BAD_REQUEST, "name required"));
        }
        let root = state.lock().unwrap().root.clone();
        let mut st = state.lock().unwrap();
        let mut uid = generate_uuid_v4();
        let mut guard = 0;
        while st.db.contains_key(&uid) && guard < 8 {
            uid = generate_uuid_v4();
            guard += 1;
        }
        let file_path = root.join(format!("{}.vcf", uid));
        if file_path.exists() {
            return Ok(text_response(StatusCode::CONFLICT, "uid collision"));
        }
        let contact = match new_contact_from(uid, file_path.clone(), &payload) {
            Some(c) => c,
            None => return Ok(text_response(StatusCode::BAD_REQUEST, "name required")),
        };
        if let Err(e) = fs::write(&file_path, serialize_vcard(&contact)) {
            return Ok(text_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("write error: {}", e),
            ));
        }
        st.db.insert(contact.uid.clone(), contact.clone());
        return Ok(json_response(StatusCode::CREATED, &contact));
    }

    if method == Method::PUT && path.starts_with("/api/contacts/") {
        let rest = &path["/api/contacts/".len()..];
        if rest.contains('/') {
            return Ok(not_found());
        }
        let uid = urldecode(rest);
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        let updated: Contact = match serde_json::from_str(&body_str) {
            Ok(c) => c,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        if !is_valid_vcard_date(&updated.bday) {
            return Ok(text_response(StatusCode::BAD_REQUEST, "invalid bday format"));
        }
        if !is_valid_vcard_date(&updated.anniversary) {
            return Ok(text_response(StatusCode::BAD_REQUEST, "invalid anniversary format"));
        }
        let mut updated = updated;
        let requested_uid = updated.uid.trim().to_string();
        let uid_changed = !requested_uid.is_empty() && requested_uid != uid;

        if uid_changed {
            // Validate new UID is a safe single path component.
            let (base, scan_root) = { let st = state.lock().unwrap(); (st.start.clone(), st.root.clone()) };
            if let Err(e) = safe_attachment_name(&requested_uid) {
                return Ok(text_response(StatusCode::BAD_REQUEST, &format!("invalid uid: {}", e)));
            }

            let mut st = state.lock().unwrap();
            if st.db.contains_key(&requested_uid) {
                return Ok(text_response(StatusCode::CONFLICT, "uid already exists"));
            }
            let existing = match st.db.get(&uid) {
                Some(c) => c.clone(),
                None => return Ok(not_found()),
            };
            let old_path = PathBuf::from(&existing.file_path);
            let new_path = old_path
                .parent()
                .unwrap_or(scan_root.as_path())
                .join(format!("{}.vcf", requested_uid));
            if new_path.exists() {
                return Ok(text_response(StatusCode::CONFLICT, "vcf file already exists for new uid"));
            }
            let new_att = person_attachments_dir(&base, &requested_uid);
            if new_att.exists() {
                return Ok(text_response(StatusCode::CONFLICT, "attachment folder already exists for new uid"));
            }

            updated.uid = requested_uid.clone();
            updated.id = requested_uid.clone();
            updated.has_uid = true;
            updated.file_path = new_path.to_string_lossy().to_string();
            let content = serialize_vcard(&updated);
            if let Err(e) = fs::write(&new_path, content) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
            }
            if let Err(e) = move_attachments_dir(&base, &uid, &requested_uid) {
                let _ = fs::remove_file(&new_path);
                return Ok(text_response(StatusCode::CONFLICT, &format!("attachment move failed: {}", e)));
            }
            if old_path != new_path {
                if let Err(e) = fs::remove_file(&old_path) {
                    let _ = fs::remove_file(&new_path);
                    let _ = move_attachments_dir(&base, &requested_uid, &uid);
                    return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("old vcf remove failed: {}", e)));
                }
            }
            st.db.remove(&uid);
            st.db.insert(requested_uid, updated.clone());
            return Ok(json_response(StatusCode::OK, &updated));
        }

        // ensure uid matches
        updated.uid = uid.clone();
        updated.id = uid.clone();
        // write file
        {
            let mut st = state.lock().unwrap();
            if let Some(existing) = st.db.get(&uid) {
                updated.file_path = existing.file_path.clone();
            }
            let content = serialize_vcard(&updated);
            if let Err(e) = fs::write(&updated.file_path, content) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
            }
            // serialize_vcard always writes a UID line, so the card has one now.
            updated.has_uid = !updated.uid.is_empty();
            st.db.insert(uid.clone(), updated.clone());
        }
        return Ok(json_response(StatusCode::OK, &updated));
    }

    // Static frontend
    if method == Method::GET || method == Method::HEAD {
        if !path.starts_with("/api/") {
            let dist_dir = state.lock().unwrap().dist_dir.clone();
            if let Some(dist) = dist_dir {
                if let Some(resp) = serve_dist_file(&dist, &path, method == Method::HEAD) {
                    return Ok(resp);
                }
            } else {
                if let Some(resp) = serve_embedded_file(&path, method == Method::HEAD) {
                    return Ok(resp);
                }
                // fallback to exe.parent()/dist
                if let Ok(exe) = std::env::current_exe() {
                    if let Some(parent) = exe.parent() {
                        let p = parent.join("dist");
                        if p.is_dir() {
                            if let Some(resp) = serve_dist_file(&p, &path, method == Method::HEAD) {
                                return Ok(resp);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(not_found())
}

fn static_content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn serve_embedded_file(req_path: &str, head: bool) -> Option<Response<Body>> {
    let decoded = urldecode(req_path);
    let clean = decoded.trim_start_matches('/');
    let rel = if clean.is_empty() { "index.html" } else { clean };
    if rel.contains("..") || rel.contains('\\') || rel.contains('\0') {
        return Some(text_response(StatusCode::BAD_REQUEST, "bad path"));
    }
    let (name, asset) = if let Some(a) = DistAssets::get(rel) {
        (rel.to_string(), a)
    } else {
        let looks_like_asset = rel.contains('.');
        if looks_like_asset {
            return Some(text_response(StatusCode::NOT_FOUND, "not found"));
        }
        ("index.html".to_string(), DistAssets::get("index.html")?)
    };
    let ct = static_content_type(Path::new(&name));
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", ct)
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "*");
    if ct.starts_with("text/html") {
        builder = builder.header("Cache-Control", "no-cache");
    } else {
        builder = builder.header("Cache-Control", "public, max-age=3600");
    }
    let body = if head { Body::empty() } else { Body::from(asset.data.into_owned()) };
    Some(builder.body(body).unwrap())
}

fn serve_dist_file(dist: &Path, req_path: &str, head: bool) -> Option<Response<Body>> {
    let decoded = urldecode(req_path);
    let clean = decoded.trim_start_matches('/');
    let rel = if clean.is_empty() { "index.html".to_string() } else { clean.to_string() };
    // prevent traversal
    if rel.contains("..") || rel.contains('\\') || rel.contains('\0') {
        return Some(text_response(StatusCode::BAD_REQUEST, "bad path"));
    }
    let mut target = dist.join(&rel);
    let dist_canon = std::fs::canonicalize(dist).ok()?;
    let target_canon = std::fs::canonicalize(&target).ok();
    let mut use_index = false;
    match target_canon {
        Some(p) if p.starts_with(&dist_canon) && p.is_file() => { target = p; }
        _ => {
            // SPA fallback for non-asset routes
            let looks_like_asset = rel.contains('.') ;
            if looks_like_asset {
                return Some(text_response(StatusCode::NOT_FOUND, "not found"));
            }
            target = dist_canon.join("index.html");
            use_index = true;
        }
    }
    if use_index && !target.is_file() { return None; }
    let bytes = std::fs::read(&target).ok()?;
    let ct = static_content_type(&target);
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", ct)
        .header("X-Content-Type-Options", "nosniff")
        .header("Access-Control-Allow-Origin", "*");
    if ct.starts_with("text/html") {
        builder = builder.header("Cache-Control", "no-cache");
    } else {
        builder = builder.header("Cache-Control", "public, max-age=3600");
    }
    let body = if head { Body::empty() } else { Body::from(bytes) };
    Some(builder.body(body).unwrap())
}

fn urldecode(s: &str) -> String {
    // simple percent-decode
    let mut out = String::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i+1..i+3], 16) {
                out.push(v as char);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(' ');
        } else {
            out.push(bytes[i] as char);
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod uid_tests {
    use super::*;

    #[test]
    fn inserts_uid_after_version() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nFN:X\nEND:VCARD\n";
        let out = set_uid_line(raw, "abc");
        assert!(out.contains("\nUID:abc\n"));
        assert!(out.find("UID:abc").unwrap() > out.find("VERSION").unwrap());
        assert!(out.contains("FN:X"));
    }

    #[test]
    fn replaces_existing_uid_and_preserves_crlf() {
        let raw = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:old\r\nFN:X\r\nEND:VCARD\r\n";
        let out = set_uid_line(raw, "new");
        assert!(out.contains("UID:new\r\n"));
        assert!(!out.contains("UID:old"));
        assert!(out.ends_with("\r\n"));
    }

    #[test]
    fn keeps_unrelated_lines_untouched() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nUID:old\nN:Doe;John;;;\nDEPT:R&D\nEND:VCARD\n";
        let out = set_uid_line(raw, "new");
        assert!(out.contains("N:Doe;John;;;"));
        assert!(out.contains("DEPT:R&D"));
    }

    #[test]
    fn replaces_folded_uid() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nUID:abc\n def\nFN:X\nEND:VCARD\n";
        let out = set_uid_line(raw, "new");
        assert!(out.contains("\nUID:new\n"));
        assert!(!out.contains(" def"));
        assert!(out.contains("FN:X"));
    }

    #[test]
    fn uuid_v4_shape() {
        let u = generate_uuid_v4();
        assert_eq!(u.len(), 36);
        assert_eq!(&u[14..15], "4");
        assert!(matches!(&u[19..20], "8" | "9" | "a" | "b"));
        assert_eq!(u.matches('-').count(), 4);
    }
}

#[cfg(test)]
mod photo_tests {
    use super::*;

    #[test]
    fn inserts_photo_before_end() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nFN:X\nEND:VCARD\n";
        let out = rewrite_photo(raw, Some("PHOTO;TYPE=JPEG:abc".into()));
        let photo = out.find("PHOTO;TYPE=JPEG:abc").unwrap();
        assert!(photo < out.find("END:VCARD").unwrap());
        assert!(out.contains("FN:X"));
    }

    #[test]
    fn replaces_photo_and_drops_folded_tail() {
        let raw = "BEGIN:VCARD\nVERSION:4.0\nPHOTO;ENCODING=b:\n AAA\n BBB\nFN:X\nEND:VCARD\n";
        let out = rewrite_photo(raw, Some("PHOTO;ENCODING=b;TYPE=JPEG:new".into()));
        assert!(out.contains("PHOTO;ENCODING=b;TYPE=JPEG:new"));
        assert!(!out.contains(" AAA"));
        assert!(!out.contains(" BBB"));
        assert_eq!(out.matches("PHOTO").count(), 1);
        assert!(out.contains("FN:X"));
    }

    #[test]
    fn removes_photo_and_keeps_line_endings() {
        let raw = "BEGIN:VCARD\r\nVERSION:4.0\r\nPHOTO:x\r\nN:Doe;John;;;\r\nEND:VCARD\r\n";
        let out = rewrite_photo(raw, None);
        assert!(!out.contains("PHOTO"));
        assert!(out.contains("N:Doe;John;;;"));
        assert!(out.ends_with("END:VCARD\r\n"));
    }

    #[test]
    fn remove_is_a_noop_without_photo() {
        let raw = "BEGIN:VCARD\nFN:X\nEND:VCARD\n";
        assert_eq!(rewrite_photo(raw, None), raw);
    }

    #[test]
    fn photo_version_changes_with_content() {
        assert_eq!(photo_version("abc"), photo_version("abc"));
        assert_ne!(photo_version("abc"), photo_version("abd"));
    }

    #[test]
    fn save_round_trip_keeps_n_and_org_department() {
        let dir = std::env::temp_dir().join(format!("vcfgraph-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("roundtrip.vcf");
        std::fs::write(
            &path,
            "BEGIN:VCARD\nVERSION:4.0\nUID:u1\nFN:John Doe\nN:Doe;John;;;\nORG:ACME;R&D\nDEPT:R&D\nNOTE:hi\nEND:VCARD\n",
        )
        .unwrap();
        let c = parse_vcard(&path).expect("parsed");
        assert_eq!(c.n, "Doe;John;;;");
        assert_eq!(c.dept, "R&D");
        let out = serialize_vcard(&c);
        assert!(out.contains("N:Doe;John;;;"));
        assert!(out.contains("ORG:ACME;R&D"));
        assert!(out.contains("DEPT:R&D"));
        assert!(out.contains("NOTE:hi"));
        std::fs::remove_file(&path).ok();
        std::fs::remove_dir(&dir).ok();
    }
}

#[cfg(test)]
mod create_tests {
    use super::*;

    fn payload(name: &str, cats: &[&str]) -> NewContact {
        NewContact {
            name: name.into(),
            categories: cats.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn blank_name_is_rejected() {
        let p = payload("   ", &["church"]);
        assert!(new_contact_from("u1".into(), PathBuf::from("/tmp/u1.vcf"), &p).is_none());
    }

    #[test]
    fn trims_fields_and_normalizes_categories() {
        let p = payload("  张伟 ", &["church", " church ", "", "a,b", "church"]);
        let c = new_contact_from("u1".into(), PathBuf::from("/tmp/u1.vcf"), &p).unwrap();
        assert_eq!(c.name, "张伟");
        assert_eq!(c.uid, "u1");
        assert_eq!(c.id, "u1");
        assert!(c.has_uid);
        // commas would split the CATEGORIES line, duplicates and blanks dropped
        assert_eq!(c.categories, vec!["church", "a b"]);
        assert!(c.photo_b64.is_none());
        assert_eq!(c.phones.len(), 0);
    }

    #[test]
    fn serializes_a_valid_minimal_card() {
        let p = payload("Li Lei", &["church"]);
        let c = new_contact_from("u2".into(), PathBuf::from("/tmp/u2.vcf"), &p).unwrap();
        let out = serialize_vcard(&c);
        assert!(out.starts_with("BEGIN:VCARD\nVERSION:4.0\n"));
        assert!(out.contains("UID:u2\n"));
        assert!(out.contains("FN:Li Lei\n"));
        assert!(out.contains("CATEGORIES:church\n"));
        assert!(out.contains("REV:"));
        assert!(out.ends_with("END:VCARD\n"));
        assert!(!out.contains("PHOTO"));
        assert_eq!(out.matches("UID:").count(), 1);
    }
}

#[cfg(test)]
mod root_tests {
    use super::*;

    static CONFIG_ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("kg-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn expands_leading_tilde_only() {
        let home = Path::new("/home/dc");
        assert_eq!(expand_tilde("~/Cards", home), PathBuf::from("/home/dc/Cards"));
        assert_eq!(expand_tilde("~", home), PathBuf::from("/home/dc"));
        assert_eq!(expand_tilde("/abs", home), PathBuf::from("/abs"));
        assert_eq!(expand_tilde("rel", home), PathBuf::from("rel"));
    }

    #[test]
    fn cli_wins_over_env_saved_and_default() {
        let home = tmp("home-cli");
        let cli = home.join("cli");
        let env = home.join("env");
        let saved = home.join("saved");
        for d in [&cli, &env, &saved] { std::fs::create_dir_all(d).unwrap(); }
        let got = choose_start_root(
            Some(cli.to_string_lossy().into_owned()),
            Some(env.to_string_lossy().into_owned()),
            Some(saved),
            &home,
        ).unwrap();
        assert_eq!(got, cli.canonicalize().unwrap());
    }

    #[test]
    fn env_wins_over_saved_and_default() {
        let home = tmp("home-env");
        let env = home.join("env");
        let saved = home.join("saved");
        for d in [&env, &saved] { std::fs::create_dir_all(d).unwrap(); }
        let got = choose_start_root(None, Some(env.to_string_lossy().into_owned()), Some(saved), &home).unwrap();
        assert_eq!(got, env.canonicalize().unwrap());
    }

    #[test]
    fn saved_wins_over_default() {
        let home = tmp("home-saved");
        let saved = home.join("saved");
        std::fs::create_dir_all(&saved).unwrap();
        let got = choose_start_root(None, None, Some(saved), &home).unwrap();
        assert_eq!(got, home.join("saved").canonicalize().unwrap());
    }

    #[test]
    fn missing_saved_root_falls_back_to_default() {
        let home = tmp("home-saved-missing");
        let got = choose_start_root(None, None, Some(home.join("gone")), &home).unwrap();
        assert_eq!(got, home.join("Contacts").canonicalize().unwrap());
        assert!(got.is_dir());
    }

    #[test]
    fn missing_explicit_dir_errors() {
        let home = tmp("home-explicit-missing");
        let err = choose_start_root(Some("/definitely/not/here".into()), None, None, &home).unwrap_err();
        assert!(err.contains("not found"), "got: {}", err);
    }

    #[test]
    fn spaced_and_unicode_paths_survive() {
        let home = tmp("home-spaced");
        let dir = home.join("My Cards 家人");
        std::fs::create_dir_all(&dir).unwrap();
        let got = choose_start_root(Some(dir.to_string_lossy().into_owned()), None, None, &home).unwrap();
        assert_eq!(got, dir.canonicalize().unwrap());
    }

    #[test]
    fn saves_and_loads_the_root() {
        let _guard = CONFIG_ENV.lock().unwrap();
        let home = tmp("home-config");
        std::env::set_var("XDG_CONFIG_HOME", home.join("config"));
        save_saved_root(Path::new("/tmp/example")).unwrap();
        assert_eq!(load_saved_root(), Some(PathBuf::from("/tmp/example")));
        std::env::remove_var("XDG_CONFIG_HOME");
    }

    #[test]
    fn cache_path_is_stable_and_per_root() {
        let a = positions_cache_path(Path::new("/home/dc/A"));
        let b = positions_cache_path(Path::new("/home/dc/B"));
        assert_ne!(a, b);
        assert_eq!(a, positions_cache_path(Path::new("/home/dc/A")));
        assert!(a.file_name().unwrap().to_string_lossy().starts_with("positions-"));
    }
}

#[cfg(test)]
mod folder_tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("kg-f-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn allowed_roots_cover_start_parent_and_descendants() {
        let start = Path::new("/home/dc/AI/friends");
        assert!(is_allowed_root(Path::new("/home/dc/AI/friends"), start));
        assert!(is_allowed_root(Path::new("/home/dc/AI"), start));
        assert!(is_allowed_root(Path::new("/home/dc/AI/friends/group"), start));
        assert!(is_allowed_root(Path::new("/home/dc/AI/other"), start));
        assert!(!is_allowed_root(Path::new("/etc"), start));
        assert!(!is_allowed_root(Path::new("/home/dc/AI2"), start));
    }

    #[test]
    fn counts_cards_recursively_and_lists_empty_dirs() {
        let base = tmp("counts");
        let root = base.join("vault");
        for d in ["", "group", "group/backup", "empty"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("a.vcf"), "x").unwrap();
        std::fs::write(root.join("group/b.vcf"), "x").unwrap();
        std::fs::write(root.join("group/backup/c.vcf"), "x").unwrap();

        let listing = folder_listing(&root, &root);
        let entries = listing["entries"].as_array().unwrap();
        let find = |suffix: &str| {
            let want = root.join(suffix).canonicalize().unwrap().to_string_lossy().into_owned();
            entries.iter().find(|e| e["path"] == want).unwrap()
        };
        assert_eq!(find("")["contacts"], 3);
        assert_eq!(find("group")["contacts"], 2);
        assert_eq!(find("group/backup")["contacts"], 1);
        assert!(entries.iter().any(|e| e["label"] == "empty"));
    }

    #[test]
    fn empty_root_lists_itself_with_zero() {
        let base = tmp("empty");
        let listing = folder_listing(&base, &base);
        let entries = listing["entries"].as_array().unwrap();
        // The root, plus the parent navigation entry when it is selectable.
        assert_eq!(entries[0]["kind"], "root");
        assert_eq!(entries[0]["contacts"], 0);
        assert!(entries.len() <= 2);
    }

    #[test]
    fn listing_lists_all_subfolders_under_start() {
        let base = tmp("subtree");
        let vault = base.join("vault");
        let group = vault.join("group");
        std::fs::create_dir_all(&group).unwrap();
        std::fs::create_dir_all(vault.join("other")).unwrap();
        std::fs::write(vault.join("other/a.vcf"), "x").unwrap();
        std::fs::write(group.join("b.vcf"), "x").unwrap();

        let listing = folder_listing(&vault, &group);
        let entries = listing["entries"].as_array().unwrap();
        assert_eq!(entries[0]["contacts"], 1, "the subfolder's own count must not include the start walk twice");
        assert!(entries.iter().any(|e| e["kind"] == "start" && e["contacts"] == 2));
        assert!(entries.iter().any(|e| e["label"] == "other"));
        assert!(entries.iter().any(|e| e["label"] == "group"));
    }

    #[test]
    fn unicode_dir_names_are_listed() {
        let base = tmp("unicode");
        let root = base.join("vault");
        let child = root.join("家人 卡片");
        std::fs::create_dir_all(&child).unwrap();
        std::fs::write(child.join("a.vcf"), "x").unwrap();
        let listing = folder_listing(&root, &root);
        let entries = listing["entries"].as_array().unwrap();
        assert!(entries.iter().any(|e| e["label"] == "家人 卡片"));
    }
}

#[cfg(test)]
mod attachment_tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("kg-att-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn safe_name_rejects_traversal_and_separators() {
        assert!(safe_attachment_name("").is_err());
        assert!(safe_attachment_name(".").is_err());
        assert!(safe_attachment_name("..").is_err());
        assert!(safe_attachment_name("../x").is_err());
        assert!(safe_attachment_name("a/b").is_err());
        assert!(safe_attachment_name("a\\b").is_err());
        assert!(safe_attachment_name("a\0b").is_err());
        assert_eq!(safe_attachment_name(" log.md ").unwrap(), "log.md");
        assert_eq!(safe_attachment_name("lab result.pdf").unwrap(), "lab result.pdf");
    }

    #[test]
    fn resolve_rejects_missing_and_traversal() {
        let root = tmp("resolve");
        let uid = "u1";
        let dir = person_attachments_dir(&root, uid);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ok.txt"), "hi").unwrap();

        let p = resolve_attachment_path(&root, uid, "ok.txt").unwrap();
        assert!(p.ends_with("ok.txt"));

        assert!(resolve_attachment_path(&root, uid, "../ok.txt").is_err());
        assert!(resolve_attachment_path(&root, uid, "missing.txt").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn resolve_rejects_symlink_escape() {
        use std::os::unix::fs::symlink;
        let root = tmp("symlink");
        let uid = "u1";
        let dir = person_attachments_dir(&root, uid);
        std::fs::create_dir_all(&dir).unwrap();
        let outside = root.join("secret.txt");
        std::fs::write(&outside, "secret").unwrap();
        symlink(&outside, dir.join("leak.txt")).unwrap();
        let err = resolve_attachment_path(&root, uid, "leak.txt").unwrap_err();
        assert!(err.contains("invalid") || err.contains("not found") || err.contains("folder"));
    }

    #[test]
    fn list_includes_log_and_files() {
        let root = tmp("list");
        let uid = "u1";
        let dir = person_attachments_dir(&root, uid);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("note.md"), "# hi").unwrap();
        std::fs::write(dir.join("b.pdf"), "pdf").unwrap();
        std::fs::write(dir.join("a.png"), "png").unwrap();
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        std::fs::write(dir.join(".hidden"), "x").unwrap();

        let v = attachment_list_for(&root, uid);
        assert!(v.get("log").is_none());
        assert!(v.get("log_yaml").is_some());
        let files = v["files"].as_array().unwrap();
        let names: Vec<&str> = files.iter().map(|f| f["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["a.png", "b.pdf", "note.md"]);
    }

    #[test]
    fn list_hides_log_yaml_and_previews_it() {
        let root = tmp("logyaml");
        let uid = "u1";
        let dir = person_attachments_dir(&root, uid);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("log.yaml"),
            "reviews:\n  - time: \"2026-12-14 10:30\"\n    task: Call John\n",
        )
        .unwrap();
        std::fs::write(dir.join("log.yaml.bak"), "reviews:\n").unwrap();
        std::fs::write(dir.join("a.png"), "png").unwrap();

        let v = attachment_list_for(&root, uid);
        assert_eq!(v["log_yaml"]["exists"], true);
        assert_eq!(v["log_yaml"]["preview"], "2026-12-14 10:30 · Call John");
        let files = v["files"].as_array().unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0]["name"], "a.png");
    }

    #[test]
    fn mtime_guard() {
        assert!(mtime_matches(10, None));
        assert!(mtime_matches(10, Some(10)));
        assert!(!mtime_matches(10, Some(9)));
    }

    #[test]
    fn log_yaml_absent_reports_not_exists() {
        let root = tmp("logyaml-none");
        let v = attachment_list_for(&root, "u1");
        assert_eq!(v["log_yaml"]["exists"], false);
        assert_eq!(v["log_yaml"]["preview"], "");
    }

    #[test]
    fn move_attachments_moves_when_target_missing() {
        let root = tmp("move");
        let old = person_attachments_dir(&root, "old");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("note.md"), "n").unwrap();
        let moved = move_attachments_dir(&root, "old", "new").unwrap();
        assert!(moved);
        assert!(!old.exists());
        assert!(person_attachments_dir(&root, "new").join("note.md").exists());
    }

    #[test]
    fn move_attachments_conflicts_when_target_exists() {
        let root = tmp("conflict");
        std::fs::create_dir_all(person_attachments_dir(&root, "old")).unwrap();
        std::fs::create_dir_all(person_attachments_dir(&root, "new")).unwrap();
        let err = move_attachments_dir(&root, "old", "new").unwrap_err();
        assert_eq!(err, "conflict");
    }

    #[test]
    fn move_attachments_noop_when_missing() {
        let root = tmp("noop");
        let moved = move_attachments_dir(&root, "old", "new").unwrap();
        assert!(!moved);
    }
}


#[cfg(test)]
mod name_date_tests {
    use super::*;

    #[test]
    fn split_and_compose_name_parts() {
        let (f, l) = name_parts_from_n_and_fn("Doe;John;M.;Dr.;Jr.", "John Doe");
        assert_eq!(f, "John");
        assert_eq!(l, "Doe");
        let n = compose_n(&l, &f, "M.", "Dr.", "Jr.");
        assert_eq!(n, "Doe;John;M.;Dr.;Jr.");
        assert_eq!(compose_fn(&f, &l), "John Doe");
    }

    #[test]
    fn fn_fallback_split() {
        let (f, l) = name_parts_from_n_and_fn("", "Mary Jane Doe");
        assert_eq!(f, "Mary Jane");
        assert_eq!(l, "Doe");
        let (f2, l2) = name_parts_from_n_and_fn("", "Single");
        assert_eq!(f2, "");
        assert_eq!(l2, "Single");
    }

    #[test]
    fn valid_vcard_dates() {
        for v in ["", "2024-05-20", "2024-05-20T10:30:00", "--05-20", "--0520", "text=circa 2000"] {
            assert!(is_valid_vcard_date(v), "should accept {v}");
        }
        for v in ["20-05-2024", "yesterday", "2024/05/20", "text="] {
            assert!(!is_valid_vcard_date(v), "should reject {v}");
        }
    }
}

#[cfg(test)]
mod uid_change_tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(name: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let p = std::env::temp_dir().join(format!("kg-uid-{name}-{n}"));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(p.join("attachments")).unwrap();
        p
    }

    #[test]
    fn uuid_is_safe_attachment_name() {
        assert!(safe_attachment_name("550e8400-e29b-41d4-a716-446655440000").is_ok());
        assert!(safe_attachment_name("../bad").is_err());
        assert!(safe_attachment_name("").is_err());
    }

    #[test]
    fn same_dir_rename_and_attachment_move() {
        let root = tmp("rename");
        let dir = root.join("sub");
        fs::create_dir_all(&dir).unwrap();
        let old_uid = "old-uid";
        let new_uid = "new-uid";
        let old_vcf = dir.join(format!("{old_uid}.vcf"));
        let new_vcf = dir.join(format!("{new_uid}.vcf"));
        fs::write(&old_vcf, "BEGIN:VCARD\nUID:old-uid\nEND:VCARD\n").unwrap();
        let old_att = person_attachments_dir(&root, old_uid);
        fs::create_dir_all(&old_att).unwrap();
        fs::write(old_att.join("note.md"), "hi").unwrap();

        assert!(!new_vcf.exists());
        assert!(!person_attachments_dir(&root, new_uid).exists());

        fs::write(&new_vcf, "BEGIN:VCARD\nUID:new-uid\nEND:VCARD\n").unwrap();
        move_attachments_dir(&root, old_uid, new_uid).unwrap();
        fs::remove_file(&old_vcf).unwrap();

        assert!(!old_vcf.exists());
        assert!(new_vcf.exists());
        assert!(!old_att.exists());
        assert_eq!(fs::read_to_string(person_attachments_dir(&root, new_uid).join("note.md")).unwrap(), "hi");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn collision_detected_by_exists() {
        let root = tmp("collision");
        let dir = root.join("sub");
        fs::create_dir_all(&dir).unwrap();
        let new_uid = "new-uid";
        let new_vcf = dir.join(format!("{new_uid}.vcf"));
        fs::write(&new_vcf, "x").unwrap();
        assert!(new_vcf.exists());
        let new_att = person_attachments_dir(&root, new_uid);
        fs::create_dir_all(&new_att).unwrap();
        assert!(new_att.exists());
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod call_recording_tests {
    use super::*;

    fn row(number: &str, date: &str, rtype: &str, name: &str) -> std::collections::HashMap<String, String> {
        let mut m = std::collections::HashMap::new();
        m.insert("number".to_string(), number.to_string());
        m.insert("date".to_string(), date.to_string());
        m.insert("type".to_string(), rtype.to_string());
        m.insert("name".to_string(), name.to_string());
        m
    }

    #[test]
    fn call_entries_for_rows_filters_by_phone_and_window() {
        let now = 1797223200000_i64;
        let phones = vec![Phone { r#type: "mobile".to_string(), value: "+15550001111".to_string() }];
        let old = format!("{}", now - 8 * 24 * 60 * 60 * 1000);
        let rows = vec![
            row("+15550001111", &format!("{}", now - 60000), "1", "John"), // incoming
            row("+15550001111", &format!("{}", now - 60000), "2", "John"), // outgoing same minute, different call
            row("0000000000", &format!("{}", now - 60000), "3", "Nobody"),
            row("+15550001111", &old, "1", "Old"),
        ];
        let entries = call_entries_for_rows(&rows, &phones, now);
        assert_eq!(entries.len(), 2);
        assert!(entries[0].task.starts_with("call_log type=INCOMING "));
        assert!(entries[1].task.starts_with("call_log type=OUTGOING "));
        let mut once = logyaml::append_entries("", &entries).unwrap();
        assert_eq!(once.added, 2);
        let outcome = logyaml::append_entries(&once.content, &entries).unwrap();
        assert_eq!((outcome.added, outcome.skipped), (0, 2));
    }

    #[test]
    fn call_row_becomes_review_entry() {
        let task = "call_log type=INCOMING number=15550001111 duration=0s time=10:30:15 name=John".to_string();
        let e = call_review_entry(task.clone(), "2026-12-14", "10:30:15");
        assert_eq!(e.time, "2026-12-14 10:30:15");
        assert_eq!(e.task, task);
        assert_eq!(e.kind, "call");
    }

    #[test]
    fn call_row_without_name_uses_type_only() {
        let task = "call_log type=MISSED number=15550001111 duration=0s time=10:30:15".to_string();
        let e = call_review_entry(task.clone(), "2026-12-14", "10:30:15");
        assert_eq!(e.task, task);
    }

    #[test]
    fn parse_bluez_output_node_finds_bt_node() {
        let input = "alsa_output.pci:playback_FL\nbluez_output.aa_bb_cc_dd_ee_ff.1:playback_FL\n";
        assert_eq!(parse_bluez_output_node(input).as_deref(), Some("bluez_output.aa_bb_cc_dd_ee_ff.1"));
    }

    #[test]
    fn parse_bluez_output_node_missing_returns_none() {
        let input = "alsa_output.pci:playback_FL\nalsa_input.pci:capture_FL\n";
        assert_eq!(parse_bluez_output_node(input), None);
    }

    #[test]
    fn select_mic_source_falls_back_from_bluez_default() {
        let sources = vec![
            "bluez_input.aa.0".to_string(),
            "alsa_input.pci.analog-stereo".to_string(),
            "alsa_output.pci.monitor".to_string(),
        ];
        let pick = select_mic_source("bluez_input.aa.0", &sources);
        assert_eq!(pick.as_deref(), Some("alsa_input.pci.analog-stereo"));
    }

    #[test]
    fn select_mic_source_keeps_non_bluez_default() {
        let sources = vec!["alsa_input.pci.analog-stereo".to_string()];
        let pick = select_mic_source("alsa_input.pci.analog-stereo", &sources);
        assert_eq!(pick.as_deref(), Some("alsa_input.pci.analog-stereo"));
    }

}

#[cfg(test)]
mod filtered_layout_tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    fn test_contact(uid: &str, categories: &[&str]) -> Contact {
        Contact {
            id: uid.to_string(),
            uid: uid.to_string(),
            has_uid: true,
            file_path: String::new(),
            n: String::new(),
            name: uid.to_string(),
            first_name: String::new(),
            last_name: String::new(),
            org: String::new(),
            dept: String::new(),
            title: String::new(),
            role: String::new(),
            nickname: String::new(),
            note: String::new(),
            url: String::new(),
            bday: String::new(),
            anniversary: String::new(),
            photo: String::new(),
            phones: vec![],
            emails: vec![],
            addresses: vec![],
            categories: categories.iter().map(|s| s.to_string()).collect(),
            related: vec![],
            private_fields: vec![],
            extras: vec![],
            photo_b64: None,
            photo_type: None,
            hidden: false,
        }
    }

    fn db_from(contacts: Vec<Contact>) -> HashMap<String, Contact> {
        contacts.into_iter().map(|c| (c.uid.clone(), c)).collect()
    }

    fn hidden_set(values: &[&str]) -> HashSet<String> {
        values.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parent_hidden_hides_descendant() {
        let mut parent_of = HashMap::new();
        parent_of.insert("sub:family.immediate".to_string(), "cat:family".to_string());
        assert!(is_category_hidden(
            "sub:family.immediate",
            &hidden_set(&["cat:family"]),
            &parent_of
        ));
    }

    #[test]
    fn person_with_one_visible_tag_keeps_only_visible_category() {
        let db = db_from(vec![test_contact("a", &["family.immediate", "work"])]);
        let out = filter_layout_db(&db, &["sub:family.immediate".to_string()], false);
        assert_eq!(out.len(), 1);
        assert_eq!(out["a"].categories, vec!["work".to_string()]);
    }

    #[test]
    fn person_with_all_tags_hidden_is_excluded() {
        let db = db_from(vec![test_contact(
            "a",
            &["family.immediate", "family.extended"]
        )]);
        let out = filter_layout_db(&db, &["cat:family".to_string()], false);
        assert!(out.is_empty());
    }

    #[test]
    fn require_all_excludes_person_with_any_hidden_tag() {
        let db = db_from(vec![test_contact("a", &["family.immediate", "work"])]);
        let out = filter_layout_db(&db, &["sub:family.immediate".to_string()], true);
        assert!(out.is_empty());
    }

    #[test]
    fn uncategorized_contact_always_kept() {
        let db = db_from(vec![test_contact("a", &[])]);
        let out = filter_layout_db(&db, &["cat:family".to_string()], false);
        assert_eq!(out.len(), 1);
        assert!(out["a"].categories.is_empty());
    }
}

#[cfg(test)]
mod uid_scan_tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(name: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let p = std::env::temp_dir().join(format!("kg-uid-scan-{name}-{n}"));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(p.join("attachments")).unwrap();
        p
    }

    #[test]
    fn duplicate_log_lists_every_path() {
        let mut paths = BTreeMap::new();
        paths.insert(
            "uid-1".to_string(),
            vec![
                "/cards/c.vcf".to_string(),
                "/cards/a.vcf".to_string(),
                "/cards/b.vcf".to_string(),
            ],
        );
        paths.insert("uid-2".to_string(), vec!["/cards/single.vcf".to_string()]);

        assert_eq!(
            duplicate_uid_log_lines(&paths),
            vec![
                "/cards/a.vcf /cards/b.vcf /cards/c.vcf duplicate uid in scan".to_string()
            ]
        );
    }

    #[test]
    fn missing_uid_is_added_and_file_renamed() {
        let root = tmp("add");
        let dir = root.join("cards");
        fs::create_dir_all(&dir).unwrap();
        let old_path = dir.join("john.vcf");
        fs::write(
            &old_path,
            "BEGIN:VCARD\nVERSION:4.0\nFN:John Doe\nN:Doe;John;;;\nEND:VCARD\n",
        )
        .unwrap();
        let contact = parse_vcard(&old_path).unwrap();
        assert!(!contact.has_uid);

        let updated = ensure_uid(&root, contact, &HashMap::new());

        assert!(updated.has_uid);
        assert_ne!(updated.uid, "john");
        assert_eq!(
            updated.file_path,
            dir.join(format!("{}.vcf", updated.uid)).to_string_lossy()
        );
        assert!(!old_path.exists());
        assert!(PathBuf::from(&updated.file_path).exists());
        let raw = fs::read_to_string(&updated.file_path).unwrap();
        assert!(raw.contains(&format!("UID:{}", updated.uid)));
        assert!(raw.contains("FN:John Doe"));
        assert_eq!(parse_vcard(&PathBuf::from(&updated.file_path)).unwrap().uid, updated.uid);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_uid_moves_stem_attachment_folder() {
        let root = tmp("move");
        let dir = root.join("cards");
        fs::create_dir_all(&dir).unwrap();
        let old_path = dir.join("jane.vcf");
        fs::write(&old_path, "BEGIN:VCARD\nVERSION:4.0\nFN:Jane\nEND:VCARD\n").unwrap();
        let old_att = person_attachments_dir(&root, "jane");
        fs::create_dir_all(&old_att).unwrap();
        fs::write(old_att.join("note.md"), "hi").unwrap();
        let contact = parse_vcard(&old_path).unwrap();

        let updated = ensure_uid(&root, contact, &HashMap::new());

        assert!(!old_att.exists());
        assert_eq!(
            fs::read_to_string(person_attachments_dir(&root, &updated.uid).join("note.md")).unwrap(),
            "hi"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn existing_uid_is_untouched() {
        let root = tmp("keep");
        let dir = root.join("cards");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("kept.vcf");
        let raw = "BEGIN:VCARD\nVERSION:4.0\nUID:keep-uid\nFN:Keep\nEND:VCARD\n";
        fs::write(&path, raw).unwrap();
        let contact = parse_vcard(&path).unwrap();

        let updated = ensure_uid(&root, contact, &HashMap::new());

        assert_eq!(updated.uid, "keep-uid");
        assert_eq!(updated.file_path, path.to_string_lossy());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn uuid_filename_is_adopted_without_rename() {
        let root = tmp("adopt");
        let dir = root.join("cards");
        fs::create_dir_all(&dir).unwrap();
        let uid = "550e8400-e29b-41d4-a716-446655440000";
        let path = dir.join(format!("{}.vcf", uid));
        let raw = "BEGIN:VCARD\nVERSION:4.0\nFN:Adopt Me\nEND:VCARD\n";
        fs::write(&path, raw).unwrap();
        let contact = parse_vcard(&path).unwrap();

        let updated = ensure_uid(&root, contact, &HashMap::new());

        assert_eq!(updated.uid, uid);
        assert!(updated.has_uid);
        assert_eq!(updated.file_path, path.to_string_lossy());
        assert!(fs::read_to_string(&path).unwrap().contains(&format!("UID:{}", uid)));
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod category_export_tests {
    use super::*;
    use std::collections::HashSet;

    fn contact(uid: &str, name: &str, categories: &[&str], hidden: bool) -> Contact {
        Contact {
            id: uid.to_string(),
            uid: uid.to_string(),
            has_uid: true,
            file_path: format!("/vault/{}.vcf", uid),
            n: String::new(),
            name: name.to_string(),
            first_name: String::new(),
            last_name: String::new(),
            org: String::new(),
            dept: String::new(),
            title: String::new(),
            role: String::new(),
            nickname: String::new(),
            note: String::new(),
            url: String::new(),
            bday: String::new(),
            anniversary: String::new(),
            photo: String::new(),
            phones: vec![],
            emails: vec![],
            addresses: vec![],
            categories: categories.iter().map(|s| s.to_string()).collect(),
            related: vec![],
            private_fields: vec![],
            extras: vec![],
            photo_b64: None,
            photo_type: None,
            hidden,
        }
    }

    fn db(items: Vec<Contact>) -> HashMap<String, Contact> {
        items.into_iter().map(|c| (c.uid.clone(), c)).collect()
    }

    fn uids(items: &[Contact]) -> HashSet<String> {
        items.iter().map(|c| c.uid.clone()).collect()
    }

    #[test]
    fn parent_includes_itself_and_descendants() {
        let map = db(vec![
            contact("a", "A", &["family"], false),
            contact("b", "B", &["family.immediate"], false),
            contact("c", "C", &["family.immediate.kids"], false),
            contact("d", "D", &["work"], false),
            contact("e", "E", &["family2"], false),
        ]);
        let got = category_related_contacts(&map, "cat:family");
        assert_eq!(uids(&got), HashSet::from(["a".into(), "b".into(), "c".into()]));
    }

    #[test]
    fn subcategory_excludes_siblings() {
        let map = db(vec![
            contact("a", "A", &["family.immediate"], false),
            contact("b", "B", &["family.extended"], false),
            contact("c", "C", &["family.immediate.kids"], false),
        ]);
        let got = category_related_contacts(&map, "sub:family.immediate");
        assert_eq!(uids(&got), HashSet::from(["a".into(), "c".into()]));
    }

    #[test]
    fn uncategorized_selects_only_untagged() {
        let map = db(vec![
            contact("a", "A", &[], false),
            contact("b", "B", &["work"], false),
            contact("c", "C", &[], true),
        ]);
        let got = category_related_contacts(&map, "cat:__uncategorized__");
        assert_eq!(uids(&got), HashSet::from(["a".into()]));
    }

    #[test]
    fn hidden_contacts_are_excluded() {
        let map = db(vec![
            contact("a", "A", &["work"], false),
            contact("b", "B", &["work"], true),
        ]);
        let got = category_related_contacts(&map, "cat:work");
        assert_eq!(uids(&got), HashSet::from(["a".into()]));
    }

    #[test]
    fn bundle_has_one_begin_vcard_per_contact() {
        let contacts = vec![
            contact("a", "A", &["work"], false),
            contact("b", "B", &["work"], false),
        ];
        let bundle = build_vcard_bundle(&contacts);
        assert_eq!(bundle.matches("BEGIN:VCARD").count(), 2);
        assert_eq!(bundle.matches("END:VCARD").count(), 2);
        assert!(bundle.contains("UID:a"));
        assert!(bundle.contains("UID:b"));
    }

    #[test]
    fn sanitize_keeps_unicode_and_truncates_by_chars() {
        let name = sanitize_export_name("家庭/朋友", "category", 60);
        assert_eq!(name, "家庭_朋友");
        let long = "家".repeat(80);
        assert_eq!(sanitize_export_name(&long, "category", 60).chars().count(), 60);
    }
}
