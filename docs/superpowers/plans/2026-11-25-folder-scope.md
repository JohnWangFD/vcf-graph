# Folder Scope Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let KinGraph scan a chosen folder subtree, with a start parameter, a last-used default, and a folder picker in the sidebar.

**Architecture:** The backend keeps `{start, root, db}` in one mutex-guarded `AppState`. `POST /api/root` validates the candidate against the start folder's parent subtree, rescans, swaps the db and persists the choice. The frontend reads the folder list from `GET /api/folders` and reloads contacts and layout after a switch.

**Tech Stack:** Rust (hyper, serde, walkdir), React 19 + Vite, native `<select>`.

**Spec:** `docs/superpowers/specs/2026-11-25-folder-scope-design.md`

## Global Constraints

- Scan is always recursive.
- Startup order: `--dir` > `KINGRAPH_DIR` > saved root > `~/Contacts` (created if missing).
- Allowed roots: `start`, `start.parent()` and anything beneath either. Everything else is `403`.
- Only directories containing at least one `.vcf` at or below them appear in the picker.
- Config: `$XDG_CONFIG_HOME/kingraph/config.json`, else `~/.config/kingraph/config.json`.
- Layout cache: `$XDG_CACHE_HOME/kingraph/positions-<hash-of-root>.json`, else `~/.cache/kingraph/`.
- The port stays `127.0.0.1:8090`; the frontend stays on 5173.
- Existing behaviour that must not change: UID/photo surgical writes, `N:` and `ORG` department preservation, add-contact flow, 4,678 contacts / 336 categories in `/home/dc/AI/friends`.

## Review Focus

- Saved root on an unmounted drive must fall back to the start folder, not start empty or panic (Task 1 test).
- A path outside the allowed set must answer 403 and leave the current root and db untouched (Task 3 test + curl).
- A root with zero cards must still show the folder picker and name that folder in the empty state (Task 3 test, Task 4 UI).
- Folder names with spaces or non-ASCII characters must survive the JSON/URL round-trip (Task 1 and Task 3 tests).
- Two rapid folder switches must end on the last choice, never the first one's contacts (Task 4 `loadIdRef` guard + headless check).

---

### Task 0: Commit the pending work

**Files:** none new.

- [ ] **Step 1: Commit the add-contact feature and rebrand**

```bash
cd /home/dc/AI/vcf-graph
git add README.md backend/Cargo.lock backend/Cargo.toml backend/src/main.rs \
  index.html package.json package-lock.json public src \
  src-tauri/Cargo.toml src-tauri/src/main.rs src-tauri/tauri.conf.json
git commit -m "feat: add contact creation and rebrand to KinGraph"
```

Expected: one commit; `git status --short` no longer lists `src/`, `public/`, `package.json`, `README.md`.

- [ ] **Step 2: Commit the spec and plan**

```bash
git add docs/superpowers
git commit -m "docs: add folder-scope design and plan"
```

---

### Task 1: Root resolution (CLI, env, config, default)

**Files:**
- Modify: `backend/src/main.rs` (imports, new helpers above `load_all`, `main`)
- Test: `backend/src/main.rs` (`mod root_tests`)

**Interfaces:**
- Produces:
  - `fn expand_tilde(input: &str, home: &Path) -> PathBuf`
  - `fn config_file() -> Option<PathBuf>`
  - `fn load_saved_root() -> Option<PathBuf>`
  - `fn save_saved_root(root: &Path) -> std::io::Result<()>`
  - `fn choose_start_root(cli: Option<String>, env_dir: Option<String>, saved: Option<PathBuf>, home: &Path) -> Result<PathBuf, String>`

- [ ] **Step 1: Write the failing tests**

Add to `backend/src/main.rs`:

```rust
#[cfg(test)]
mod root_tests {
    use super::*;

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
        let home = tmp("home-config");
        std::env::set_var("XDG_CONFIG_HOME", home.join("config"));
        save_saved_root(Path::new("/tmp/example")).unwrap();
        assert_eq!(load_saved_root(), Some(PathBuf::from("/tmp/example")));
    }
}
```

Note: the config test mutates a process-wide env var. Keep it the only test that touches `XDG_CONFIG_HOME`; if the suite is later parallelised in a way that breaks it, serialise with a `Mutex<()>` static. Rust runs tests in threads, so use the mutex now:

```rust
static CONFIG_ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());
// inside the test: let _guard = CONFIG_ENV.lock().unwrap();
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test --manifest-path backend/Cargo.toml root_tests`
Expected: compile error — `expand_tilde`, `choose_start_root`, `load_saved_root`, `save_saved_root` not found.

- [ ] **Step 3: Implement the helpers**

In `backend/src/main.rs`, replace `const VCF_DIR: &str = ...` with nothing and add:

```rust
fn expand_tilde(input: &str, home: &Path) -> PathBuf {
    if input == "~" { return home.to_path_buf(); }
    if let Some(rest) = input.strip_prefix("~/") { return home.join(rest); }
    PathBuf::from(input)
}

fn config_file() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("kingraph").join("config.json"))
}

fn load_saved_root() -> Option<PathBuf> {
    let raw = std::fs::read_to_string(config_file()?).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    v.get("root")?.as_str().map(PathBuf::from)
}

fn save_saved_root(root: &Path) -> std::io::Result<()> {
    let Some(path) = config_file() else { return Ok(()) };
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
```

In `main()`, before building the state:

```rust
let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
let cli_dir = match parse_dir_arg() {
    Ok(v) => v,
    Err(msg) => { eprintln!("{}", msg); std::process::exit(2); }
};
let start = match choose_start_root(cli_dir, std::env::var("KINGRAPH_DIR").ok(), load_saved_root(), &home) {
    Ok(p) => p,
    Err(msg) => { eprintln!("{}", msg); std::process::exit(2); }
};
let _ = save_saved_root(&start);
```

and `fn parse_dir_arg() -> Result<Option<String>, String>` supporting `--dir PATH`, `--dir=PATH`, one bare positional, `-h`/`--help` (print usage and exit 0), and rejecting unknown flags with a usage message. Keep `load_all(&start)` until Task 2.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cargo test --manifest-path backend/Cargo.toml`
Expected: all previous tests plus the new `root_tests` pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/main.rs
git commit -m "feat(backend): resolve vault root from CLI, env, config or ~/Contacts"
```

---

### Task 2: Root-aware state, scan, hash and cache

**Files:**
- Modify: `backend/src/main.rs` (`Db` alias, `load_all`, `compute_file_hash`, `POSITIONS_CACHE`, cache read/write, `main`, `handle`)
- Test: `backend/src/main.rs` (`mod root_tests`)

**Interfaces:**
- Consumes: `choose_start_root` (Task 1).
- Produces:
  - `struct AppState { start: PathBuf, root: PathBuf, db: HashMap<String, Contact> }`
  - `type State = Arc<Mutex<AppState>>`
  - `fn load_all(root: &Path) -> HashMap<String, Contact>`
  - `fn compute_file_hash(root: &Path) -> String`
  - `fn positions_cache_path(root: &Path) -> PathBuf`
  - `fn load_positions_cache(path: &Path, hash: &str) -> Option<HashMap<String, Position>>`
  - `fn save_positions_cache(path: &Path, hash: &str, positions: &HashMap<String, Position>)`

- [ ] **Step 1: Write the failing test**

```rust
#[test]
fn cache_path_is_stable_and_per_root() {
    let a = positions_cache_path(Path::new("/home/dc/A"));
    let b = positions_cache_path(Path::new("/home/dc/B"));
    assert_ne!(a, b);
    assert_eq!(a, positions_cache_path(Path::new("/home/dc/A")));
    assert!(a.file_name().unwrap().to_string_lossy().starts_with("positions-"));
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cargo test --manifest-path backend/Cargo.toml cache_path_is_stable_and_per_root`
Expected: compile error — `positions_cache_path` not found.

- [ ] **Step 3: Implement the state and root-aware helpers**

- Replace `type Db = Arc<Mutex<HashMap<String, Contact>>>;` with the struct and alias above.
- `load_all(root: &Path)` walks `root`.
- `compute_file_hash(root: &Path)` walks `root`.
- Add `fn cache_dir() -> PathBuf` (`XDG_CACHE_HOME/kingraph`, else `HOME/.cache/kingraph`, else `std::env::temp_dir().join("kingraph")`) and `positions_cache_path(root)` returning `cache_dir().join(format!("positions-{:x}.json", hash_of(root)))` using the existing `DefaultHasher` pattern.
- `load_positions_cache(path, hash)` / `save_positions_cache(path, hash, positions)` read/write `{root, hash, positions}` at `path`, creating the parent directory, writing to `<path>.tmp` then renaming.
- In `main()`, build `AppState { start: start.clone(), root: start.clone(), db: load_all(&start) }`.
- In `handle`, replace `db: Db` with `state: State`; every `let db = db.lock().unwrap();` becomes `let st = state.lock().unwrap();` and `db.` becomes `st.db.` (use `let mut st` where the body inserts/removes). `compute_layout(&db)` becomes `compute_layout(&st.db)`.
- `/api/layout` uses `st.root` for the hash and `positions_cache_path(&st.root)` for the file.
- `/api/reload` calls `load_all(&st.root)`.
- `POST /api/contacts` writes `st.root.join(format!("{}.vcf", uid))`.

- [ ] **Step 4: Run the tests and build**

Run: `cargo test --manifest-path backend/Cargo.toml && cargo build --manifest-path backend/Cargo.toml`
Expected: all tests pass, no errors (warnings are fine).

- [ ] **Step 5: Smoke-test the running binary**

```bash
pkill -x kingraph-backend; sleep 1
./backend/target/debug/kingraph-backend --dir /home/dc/AI/friends > /tmp/opencode/kg-smoke.log 2>&1 &
sleep 2
curl -s http://127.0.0.1:8090/api/health; echo
curl -s 'http://127.0.0.1:8090/api/contacts?compact=1&limit=100000' | python3 -c "import json,sys; print(len(json.load(sys.stdin)))"
cat ~/.config/kingraph/config.json
```
Expected: `ok`, `4678`, `{"root":"/home/dc/AI/friends"}`.

- [ ] **Step 6: Commit**

```bash
git add backend/src/main.rs
git commit -m "refactor(backend): make scan root, layout hash and cache root-aware"
```

---

### Task 3: `/api/folders` and `POST /api/root`

**Files:**
- Modify: `backend/src/main.rs` (new types + routes, between `/api/health` and `/api/layout`)
- Test: `backend/src/main.rs` (`mod folder_tests`)

**Interfaces:**
- Consumes: `AppState`, `load_all`, `save_saved_root`, `expand_tilde`.
- Produces:
  - `fn is_allowed_root(candidate: &Path, start: &Path) -> bool`
  - `struct FolderEntry { path: String, label: String, depth: usize, contacts: usize, kind: String }`
  - `fn folder_listing(start: &Path, root: &Path) -> serde_json::Value`
  - `GET /api/folders`, `POST /api/root`

- [ ] **Step 1: Write the failing tests**

```rust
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
    fn counts_cards_recursively_and_skips_empty_dirs() {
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
        assert!(entries.iter().all(|e| e["label"] != "empty"));
    }

    #[test]
    fn empty_root_lists_itself_with_zero() {
        let base = tmp("empty");
        let listing = folder_listing(&base, &base);
        let entries = listing["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["kind"], "root");
        assert_eq!(entries[0]["contacts"], 0);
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
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cargo test --manifest-path backend/Cargo.toml folder_tests`
Expected: compile error — `is_allowed_root` / `folder_listing` not found.

- [ ] **Step 3: Implement the listing and the routes**

`is_allowed_root`: canonicalise both (fall back to the raw path), then
`candidate == start || candidate.starts_with(start) || candidate.starts_with(start.parent().unwrap_or(start))`.
`Path::starts_with` compares whole components, so `/home/dc/AI2` does not match `/home/dc/AI`.

`folder_listing`:
- canonicalise `root`; walk it with `WalkDir`; for each `.vcf`, increment a `HashMap<PathBuf, usize>` for the file's directory and every ancestor up to and including `root`.
- entries: `root` (`kind: "root"`, label = basename), then `start` if `start != root` and inside root (`kind: "start"`), then `start.parent()` if it differs from root and start and `is_allowed_root` (`kind: "parent"`), then every counted directory other than root sorted by path (`kind: "child"`, `depth` = components below root).
- return `serde_json::json!({ "start": ..., "root": ..., "parent": ..., "entries": [...] })`.

Routes, placed before `/api/layout`:

```rust
if method == Method::GET && path == "/api/folders" {
    let st = state.lock().unwrap();
    return Ok(json_response(StatusCode::OK, &folder_listing(&st.start, &st.root)));
}

if method == Method::POST && path == "/api/root" {
    // read body, parse { path: String }
    // expand ~ with $HOME, canonicalise (404 if missing), reject non-dir (400)
    // is_allowed_root(candidate, &st.start) else 403
    // load_all(&candidate) outside the lock
    // swap st.root / st.db, save_saved_root(&candidate)
    // 200 { "root": ..., "contacts": n }
}
```

- [ ] **Step 4: Run the tests**

Run: `cargo test --manifest-path backend/Cargo.toml`
Expected: all pass.

- [ ] **Step 5: Verify against the real vault**

```bash
pkill -x kingraph-backend; sleep 1
./backend/target/debug/kingraph-backend --dir /home/dc/AI/friends > /tmp/opencode/kg-folders.log 2>&1 &
sleep 2
curl -s http://127.0.0.1:8090/api/folders | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['root']); [print(e['kind'], e['depth'], e['contacts'], e['path']) for e in d['entries']]"
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8090/api/root -d '{"path":"/etc"}'
curl -s -X POST http://127.0.0.1:8090/api/root -d '{"path":"/home/dc/AI/friends/group"}' | head -c 200; echo
curl -s 'http://127.0.0.1:8090/api/contacts?compact=1&limit=100000' | python3 -c "import json,sys; print(len(json.load(sys.stdin)))"
curl -s -X POST http://127.0.0.1:8090/api/root -d '{"path":"/home/dc/AI/friends"}' > /dev/null
```
Expected: 13-ish entries including `group` with `2743`; `403` for `/etc`; the switch returns `group` and the contact count drops to 2743 (deduped by UID); the last call restores the full vault.

- [ ] **Step 6: Commit**

```bash
git add backend/src/main.rs
git commit -m "feat(backend): list folders and switch the active root"
```

---

### Task 4: Frontend folder picker

**Files:**
- Modify: `src/lib/api.js`, `src/App.jsx`, `src/components/Sidebar.jsx`, `src/styles.css`
- Test: `/tmp/opencode/folder_picker.mjs` (headless check, not committed)

**Interfaces:**
- Consumes: `GET /api/folders`, `POST /api/root`.
- Produces:
  - `fetchFolders()` → `{ start, root, parent, entries }`
  - `setRoot(path)` → `{ root, contacts }`
  - `<Sidebar folders={...} onSelectFolder={...} />`

- [ ] **Step 1: Add the API calls**

```js
export async function fetchFolders() {
  const r = await fetch(`${BASE}/api/folders`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function setRoot(path) {
  const r = await fetch(`${BASE}/api/root`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path })
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}
```

- [ ] **Step 2: Wire `App.jsx`**

- `const [folders, setFolders] = useState(null)`.
- `load({ rescan = true } = {})`: start `fetchFolders()` alongside `fetchLayout()`; `if (rescan) await reloadContacts()`; set `folders` with the resolved value.
- `const onSelectFolder = async path => { if (!folders || path === folders.root) return; setLoading(true); try { await setRoot(path); await load({ rescan: false }) } catch (e) { setError('Folder switch failed: ' + e.message); await load() } }`.
- `onReload={() => load()}`.
- Empty state: `Put .vcf files in {folders?.root || 'the vault'} and reload.`
- Pass `folders` and `onSelectFolder` to `Sidebar`.

- [ ] **Step 3: Add the Folder section to `Sidebar.jsx`, above Data**

Add `const [folderFilter, setFolderFilter] = useState('')` next to the other state, and compute `shownFolders` as `folders.entries.filter(e => e.kind === 'root' || e.path.toLowerCase().includes(folderFilter.toLowerCase()))`.

```jsx
<section>
  <h2>Folder</h2>
  <select
    className="folder-select"
    value={folders?.root || ''}
    disabled={!folders || loading}
    onChange={e => onSelectFolder(e.target.value)}
  >
    {!folders && <option value="">Loading…</option>}
    {folders && shownFolders.map(e => (
      <option key={e.path} value={e.path}>
        {e.kind === 'root' ? e.path
          : e.kind === 'start' ? `⌂ ${e.label}`
          : e.kind === 'parent' ? `↑ ${e.label}`
          : `${'\u00a0'.repeat(e.depth * 2)}${e.label}`} — {e.contacts.toLocaleString()}
      </option>
    ))}
  </select>
  {folders?.entries.length > 20 && (
    <input className="folder-filter" placeholder="Filter folders…" value={folderFilter} onChange={e => setFolderFilter(e.target.value)} />
  )}
  <p className="hint">{folders ? `${folders.root} · ${(folders.entries.find(e => e.kind === 'root')?.contacts || 0).toLocaleString()} contacts` : 'Reading the vault…'}</p>
</section>
```

`shownFolders` filters `folders.entries` by `folderFilter` (case-insensitive `path` match) but always keeps the `root` entry so the select never shows blank. Put the filter input above the select if you prefer it visible first; keep it hidden below 20 entries as specified.

Replace the old hard-coded hint line under Data with nothing (the new hint above covers it).

- [ ] **Step 4: Style it**

```css
.folder-select { width: 100%; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line); background: var(--panel-2); color: inherit; font-size: 12px; }
.folder-filter { width: 100%; margin-top: 6px; }
```

Use the existing variables from `styles.css`; adjust names if the file uses different ones.

- [ ] **Step 5: Build**

Run: `npm run build`
Expected: builds with no errors.

- [ ] **Step 6: Headless check**

Write `/tmp/opencode/folder_picker.mjs` (same CDP pattern as `brand_check.mjs`) that:
1. loads `http://localhost:5173/`
2. reads `document.querySelector('.folder-select').value` and option count
3. selects `group` via `el.value = path; el.dispatchEvent(new Event('change', { bubbles: true }))`
4. waits for `.stats` to read `2,743 contacts`
5. selects the root path, waits for `4,678 contacts`
6. asserts no console errors

Run: `node /tmp/opencode/folder_picker.mjs`
Expected: root `/home/dc/AI/friends`, options include `group — 2,743`, stats go 2,743 then 4,678, no errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/api.js src/App.jsx src/components/Sidebar.jsx src/styles.css
git commit -m "feat(ui): add folder picker that switches the scanned vault"
```

---

### Task 5: Stable category colours

**Files:**
- Modify: `src/lib/graph.js` (`assignCategoryColors`)

**Interfaces:**
- Produces: `function hash32(s)` and `function categoryHue(name)` (module-local).

- [ ] **Step 1: Write the failing check**

Create `/tmp/opencode/color_stability.mjs`:

```js
import { buildGraph } from '/home/dc/AI/vcf-graph/src/lib/graph.js'

const mk = cats => [{ uid: 'u1', name: 'A', categories: cats }]
const wide = buildGraph(mk(['sport.combat.judo', 'church', 'family']))
const narrow = buildGraph(mk(['church']))
const a = wide.nodes.find(n => n.id === 'cat:church').color
const b = narrow.nodes.find(n => n.id === 'cat:church').color
console.log(a === b ? 'STABLE' : `DRIFT ${a} vs ${b}`)
```

Run: `node /tmp/opencode/color_stability.mjs`
Expected before the change: `DRIFT …` (index-based hue moves with the set).

- [ ] **Step 2: Implement the hash-based hue**

```js
function hash32 (s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function categoryHue (name) {
  return hash32(String(name || '')) % 360
}
```

In `assignCategoryColors`, replace `const hue = (i * GOLDEN_ANGLE) % 360` with `const hue = categoryHue(top.name)`. Keep the child and grandchild offsets. Delete `GOLDEN_ANGLE` if nothing else uses it, and update the comment above the function to say the hue comes from the category name so it survives folder switches.

To cut exact collisions, add jitter to the top-level saturation/lightness:

```js
const jitter = hash32(top.name + '\u0000j')
top.color = hslToHex(hue, 54 + (jitter % 3) * 4, 42 + ((jitter >>> 8) % 3) * 3)
```

- [ ] **Step 3: Re-run the check**

Run: `node /tmp/opencode/color_stability.mjs`
Expected: `STABLE`.

- [ ] **Step 4: Build and look at it**

Run: `npm run build`
Expected: builds. Then reload the app in a browser and confirm the legend and circles are still distinguishable (spot-check 10 categories).

- [ ] **Step 5: Commit**

```bash
git add src/lib/graph.js
git commit -m "feat(ui): derive category colours from the category name"
```

---

### Task 6: README and full verification

**Files:**
- Modify: `README.md` (vault path, start parameter, folder picker)

- [ ] **Step 1: Update the README**

Replace the hard-coded vault description with: the default `~/Contacts`, the `--dir` / `KINGRAPH_DIR` override, the last-used config file, and a sentence about the Folder picker and recursive scan. Keep the API table and add `GET /api/folders` and `POST /api/root`.

- [ ] **Step 2: Run the full verification**

```bash
cd /home/dc/AI/vcf-graph
cargo test --manifest-path backend/Cargo.toml
npm run build
pkill -x kingraph-backend; sleep 1
./backend/target/debug/kingraph-backend > /tmp/opencode/kg-final.log 2>&1 &
sleep 2
curl -s http://127.0.0.1:8090/api/health; echo
curl -s http://127.0.0.1:8090/api/folders | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['root'], len(d['entries']))"
node /tmp/opencode/folder_picker.mjs
node /tmp/opencode/color_stability.mjs
```
Expected: tests pass, build passes, `ok`, the saved root, the picker switches to 2,743 and back to 4,678, colours `STABLE`, no console errors.

- [ ] **Step 3: Verify the add-contact and photo paths still work**

```bash
curl -s -X POST http://127.0.0.1:8090/api/contacts -H 'Content-Type: application/json' \
  -d '{"name":"Folder Scope Test"}' | head -c 160; echo
# note the uid, then
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE http://127.0.0.1:8090/api/contacts/<uid>
ls /home/dc/AI/friends/*.vcf | wc -l
```
Expected: `201`, the file appears in the **active root** (`/home/dc/AI/friends`), and after cleanup the vault is back to its previous count. If the active root is `group`, the file must appear there instead.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: document configurable vault root"
```
