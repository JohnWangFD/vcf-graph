mod layout;

use hyper::service::{make_service_fn, service_fn};
use hyper::{Body, Method, Request, Response, Server, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use walkdir::WalkDir;

const VCF_DIR: &str = "/home/dc/AI/friends";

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
    pub name: String,
    pub nickname: String,
    pub org: String,
    pub title: String,
    pub categories: Vec<String>,
    pub photo_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contact {
    pub id: String,
    pub uid: String,
    pub file_path: String,
    pub name: String,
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
    pub extras: Vec<String>,
    // raw preserved for photo serving
    pub photo_b64: Option<String>,
    pub photo_type: Option<String>,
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

type Db = Arc<Mutex<HashMap<String, Contact>>>;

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

fn parse_vcard(path: &PathBuf) -> Option<Contact> {
    let raw = fs::read_to_string(path).ok()?;
    let lines = unfold_lines(&raw);

    let mut uid = String::new();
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
            "N" => {}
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
            "NOTE" => note = value.replace("\n", "
").trim().to_string(),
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
            _ => {
                extras.push(line.clone());
            }
        }
    }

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

    let photo_url = if photo_b64.is_some() {
        format!("/api/photo/{}", uid)
    } else {
        String::new()
    };

    Some(Contact {
        id: uid.clone(),
        uid,
        file_path: path.to_string_lossy().to_string(),
        name: fn_name,
        org,
        dept,
        title,
        role,
        nickname,
        note,
        url,
        bday,
        anniversary,
        photo: photo_url,
        phones,
        emails,
        addresses,
        categories,
        related,
        extras,
        photo_b64,
        photo_type,
    })
}

fn load_all() -> HashMap<String, Contact> {
    let mut map = HashMap::new();
    for entry in WalkDir::new(VCF_DIR).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.extension().map(|e| e == "vcf").unwrap_or(false) {
            if let Some(c) = parse_vcard(&path.to_path_buf()) {
                map.insert(c.uid.clone(), c);
            }
        }
    }
    map
}

fn serialize_vcard(c: &Contact) -> String {
    let mut out = String::new();
    out.push_str("BEGIN:VCARD\n");
    out.push_str("VERSION:4.0\n");
    out.push_str(&format!("UID:{}\n", c.uid));
    out.push_str(&format!("FN:{}\n", c.name));
    if !c.nickname.is_empty() { out.push_str(&format!("NICKNAME:{}\n", c.nickname)); }
    if !c.categories.is_empty() {
        out.push_str(&format!("CATEGORIES:{}\n", c.categories.join(",")));
    }
    if !c.org.is_empty() { out.push_str(&format!("ORG:{}\n", c.org)); }
    if !c.dept.is_empty() { /* keep dept in extras? skip */ }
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

fn compute_file_hash() -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    for entry in walkdir::WalkDir::new(VCF_DIR).into_iter().filter_map(|e| e.ok()) {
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

const POSITIONS_CACHE: &str = "/home/dc/AI/vcf-graph/positions.json";

fn load_positions_cache(hash: &str) -> Option<HashMap<String, Position>> {
    let raw = std::fs::read_to_string(POSITIONS_CACHE).ok()?;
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

fn save_positions_cache(hash: &str, positions: &HashMap<String, Position>) {
    let mut obj = serde_json::Map::new();
    for (k, v) in positions {
        let mut p = serde_json::Map::new();
        p.insert("x".to_string(), serde_json::json!(v.x));
        p.insert("y".to_string(), serde_json::json!(v.y));
        obj.insert(k.clone(), serde_json::Value::Object(p));
    }
    let mut root = serde_json::Map::new();
    root.insert("hash".to_string(), serde_json::json!(hash));
    root.insert("positions".to_string(), serde_json::Value::Object(obj));
    let json = serde_json::to_string(&root).unwrap_or_default();
    // atomic write
    let tmp = format!("{}.tmp", POSITIONS_CACHE);
    if std::fs::write(&tmp, &json).is_ok() {
        let _ = std::fs::rename(&tmp, POSITIONS_CACHE);
    }
}

fn compute_layout(db: &HashMap<String, Contact>) -> HashMap<String, Position> {
    // Build node list: persons + categories
    let mut node_ids: Vec<String> = Vec::new();
    let mut id_to_idx: HashMap<String, usize> = HashMap::new();
    for c in db.values() {
        if !id_to_idx.contains_key(&c.uid) {
            id_to_idx.insert(c.uid.clone(), node_ids.len());
            node_ids.push(c.uid.clone());
        }
        for cat in &c.categories {
            // build category hierarchy
            let parts: Vec<&str> = cat.split('.').collect();
            // level 1
            let l1 = format!("cat:{}", parts[0]);
            if !id_to_idx.contains_key(&l1) {
                id_to_idx.insert(l1.clone(), node_ids.len());
                node_ids.push(l1.clone());
            }
            if parts.len() >= 2 {
                let l2 = format!("sub:{}.{}", parts[0], parts[1]);
                if !id_to_idx.contains_key(&l2) {
                    id_to_idx.insert(l2.clone(), node_ids.len());
                    node_ids.push(l2.clone());
                }
            }
            if parts.len() >= 3 {
                let l3 = format!("sub2:{}.{}.{}", parts[0], parts[1], parts[2]);
                if !id_to_idx.contains_key(&l3) {
                    id_to_idx.insert(l3.clone(), node_ids.len());
                    node_ids.push(l3.clone());
                }
            }
        }
    }

    let n = node_ids.len();
    // Build edges: person -> leaf category
    let mut edges: Vec<(usize, usize)> = Vec::new();
    for c in db.values() {
        let p_idx = id_to_idx[&c.uid];
        for cat in &c.categories {
            let parts: Vec<&str> = cat.split('.').collect();
            let leaf = if parts.len() >= 3 {
                format!("sub2:{}.{}.{}", parts[0], parts[1], parts[2])
            } else if parts.len() >= 2 {
                format!("sub:{}.{}", parts[0], parts[1])
            } else {
                format!("cat:{}", parts[0])
            };
            if let Some(&c_idx) = id_to_idx.get(&leaf) {
                edges.push((p_idx, c_idx));
            }
            // also connect category levels
            let l1 = format!("cat:{}", parts[0]);
            if parts.len() >= 2 {
                let l2 = format!("sub:{}.{}", parts[0], parts[1]);
                if let (Some(&a), Some(&b)) = (id_to_idx.get(&l1), id_to_idx.get(&l2)) {
                    edges.push((a, b));
                }
            }
            if parts.len() >= 3 {
                let l2 = format!("sub:{}.{}", parts[0], parts[1]);
                let l3 = format!("sub2:{}.{}.{}", parts[0], parts[1], parts[2]);
                if let (Some(&a), Some(&b)) = (id_to_idx.get(&l2), id_to_idx.get(&l3)) {
                    edges.push((a, b));
                }
            }
        }
    }

    // Detect isolated nodes (degree 0) and lay them out separately
    let mut degree = vec![0usize; n];
    for &(a, b) in &edges {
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
        let mut connected_edges: Vec<(usize, usize)> = Vec::new();
        for &(a, b) in &edges {
            if let (Some(&na), Some(&nb)) = (old_to_new.get(&a), old_to_new.get(&b)) {
                connected_edges.push((na, nb));
            }
        }
        let cn = connected_indices.len();
        let positions = layout::barnes_hut_layout(
            cn,
            &connected_edges,
            140,    // iterations
            4200.0, // repulsion
            0.07,   // attraction
            30.0,   // ideal length
            0.8,    // theta
        );
        for (new_i, &old_i) in connected_indices.iter().enumerate() {
            let p = positions[new_i];
            result.insert(node_ids[old_i].clone(), Position { x: p.x, y: p.y });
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
                Some(format!("/api/photo/{}", c.uid))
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
        name: c.name.clone(),
        nickname: c.nickname.clone(),
        org: c.org.clone(),
        title: c.title.clone(),
        categories: c.categories.clone(),
        photo_url: if c.photo_b64.is_some() { Some(format!("/api/photo/{}", c.uid)) } else { None },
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

#[tokio::main]
async fn main() {
    let db: Db = Arc::new(Mutex::new(load_all()));
    let db_clone = db.clone();

    let addr = SocketAddr::from(([127, 0, 0, 1], 8090));
    println!("VCF backend listening on http://{}", addr);

    let make_svc = make_service_fn(move |_conn| {
        let db = db_clone.clone();
        async move {
            Ok::<_, hyper::Error>(service_fn(move |req| {
                let db = db.clone();
                handle(req, db)
            }))
        }
    });

    let server = Server::bind(&addr).serve(make_svc);
    if let Err(e) = server.await {
        eprintln!("server error: {}", e);
    }
}

async fn handle(req: Request<Body>, db: Db) -> Result<Response<Body>, hyper::Error> {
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

    // GET /api/layout (optional ?recompute=1 to force recompute)
    if method == Method::GET && path == "/api/layout" {
        let recompute = query.as_deref().unwrap_or("").contains("recompute=1");
        let hash = compute_file_hash();
        let positions = if !recompute {
            if let Some(cached) = load_positions_cache(&hash) {
                cached
            } else {
                let db = db.lock().unwrap();
                let pos = compute_layout(&db);
                drop(db);
                save_positions_cache(&hash, &pos);
                pos
            }
        } else {
            let db = db.lock().unwrap();
            let pos = compute_layout(&db);
            drop(db);
            save_positions_cache(&hash, &pos);
            pos
        };
        return Ok(json_response(StatusCode::OK, &positions));
    }

    // GET /api/graph
    if method == Method::GET && path == "/api/graph" {
        let db = db.lock().unwrap();
        let g = build_graph(&db);
        return Ok(json_response(StatusCode::OK, &g));
    }

    // GET /api/contacts?compact=1&offset=0&limit=1000
    if method == Method::GET && path == "/api/contacts" {
        let compact = parse_query_param(&query, "compact").as_deref() == Some("1");
        let offset = parse_query_param(&query, "offset").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
        let limit = parse_query_param(&query, "limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(usize::MAX);
        let db = db.lock().unwrap();
        if compact {
            let mut list: Vec<CompactContact> = db.values().map(to_compact).collect();
            list.sort_by(|a, b| a.name.cmp(&b.name));
            let end = (offset + limit).min(list.len());
            let slice = if offset < list.len() { list[offset..end].to_vec() } else { Vec::new() };
            return Ok(json_response(StatusCode::OK, &slice));
        } else {
            let mut list: Vec<Contact> = db.values().cloned().collect();
            list.sort_by(|a, b| a.name.cmp(&b.name));
            let end = (offset + limit).min(list.len());
            let slice = if offset < list.len() { list[offset..end].to_vec() } else { Vec::new() };
            return Ok(json_response(StatusCode::OK, &slice));
        }
    }

    // GET /api/reload  (re-scan the folder)
    if method == Method::GET && path == "/api/reload" {
        let fresh = load_all();
        {
            let mut db = db.lock().unwrap();
            *db = fresh;
        }
        let db = db.lock().unwrap();
        let list: Vec<&Contact> = db.values().collect();
        return Ok(json_response(StatusCode::OK, &list));
    }

    // GET /api/contacts/:uid
    if method == Method::GET && path.starts_with("/api/contacts/") {
        let uid = urldecode(&path["/api/contacts/".len()..]);
        let db = db.lock().unwrap();
        if let Some(c) = db.get(&uid) {
            return Ok(json_response(StatusCode::OK, c));
        }
        return Ok(not_found());
    }

    // GET /api/photo/:uid
    if method == Method::GET && path.starts_with("/api/photo/") {
        let uid = urldecode(&path["/api/photo/".len()..]);
        let db = db.lock().unwrap();
        if let Some(c) = db.get(&uid) {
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
        let q = query.as_deref().unwrap_or("").to_lowercase();
        let q = q.strip_prefix("q=").unwrap_or(&q).to_lowercase();
        let db = db.lock().unwrap();
        let results: Vec<&Contact> = db.values().filter(|c| {
            if q.is_empty() { return true; }
            c.name.to_lowercase().contains(&q)
                || c.nickname.to_lowercase().contains(&q)
                || c.emails.iter().any(|e| e.value.to_lowercase().contains(&q))
                || c.title.to_lowercase().contains(&q)
                || c.org.to_lowercase().contains(&q)
                || c.categories.iter().any(|cat| cat.to_lowercase().contains(&q))
        }).collect();
        return Ok(json_response(StatusCode::OK, &results));
    }

    // PUT /api/contacts/:uid
    if method == Method::PUT && path.starts_with("/api/contacts/") {
        let uid = urldecode(&path["/api/contacts/".len()..]);
        let body_bytes = hyper::body::to_bytes(req.into_body()).await.unwrap_or_default();
        let body_str = String::from_utf8_lossy(&body_bytes);
        let updated: Contact = match serde_json::from_str(&body_str) {
            Ok(c) => c,
            Err(_) => return Ok(text_response(StatusCode::BAD_REQUEST, "bad json")),
        };
        // ensure uid matches
        let mut updated = updated;
        updated.uid = uid.clone();
        // write file
        {
            let mut db = db.lock().unwrap();
            if let Some(existing) = db.get(&uid) {
                updated.file_path = existing.file_path.clone();
            }
            let content = serialize_vcard(&updated);
            if let Err(e) = fs::write(&updated.file_path, content) {
                return Ok(text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("write error: {}", e)));
            }
            db.insert(uid.clone(), updated.clone());
        }
        return Ok(json_response(StatusCode::OK, &updated));
    }

    Ok(not_found())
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
