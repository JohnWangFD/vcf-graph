# KinGraph

An interactive **person ↔ category graph** for a folder of vCards. Point it at a
directory of `.vcf` files and it lays them out as a clustered map: people are
nodes, categories are nodes, and a person is linked to their leaf category.

Built for large vaults — it has been exercised with ~5,000 contacts and ~340
categories.

## Features

- WebGL graph with pan/zoom, hover highlighting, click selection and node dragging
- Category clustering: people are placed near the centroid of their categories,
  then relaxed
- Category names and member counts drawn inside the node circle, with a stable
  golden-angle colour per category (shared with the sidebar legend)
- Person photos, downscaled in the browser to 400×400 JPEG before upload
- Full card editing: name, nickname, org, title, role, email, phone, birthday,
  URL, note and a searchable category picker
- `+ New` contact row in the sidebar (server assigns a UUID and writes `<uuid>.vcf`)
- UID box that copies the last 12 characters, and on-demand UUID creation for
  cards that lack one
- Light and dark themes

## Layout

```
src/            React frontend (Vite)
  components/   GraphView (WebGL), Sidebar, DetailPanel, CategoryPicker
  lib/          graph model, API client, image conversion
backend/        Rust backend (hyper), reads and writes the vCard folder
src-tauri/      optional Tauri desktop wrapper
```

The backend scans `/home/dc/AI/friends` recursively (`VCF_DIR` in
`backend/src/main.rs`), deduplicating contacts by UID. Layout positions are
cached in `positions.json`, keyed by a hash of every vCard's path, size and
mtime — adding or editing a file invalidates the cache automatically.

## Running

Backend (port 8090):

```bash
cd /home/dc/AI/vcf-graph
cargo build --manifest-path backend/Cargo.toml
./backend/target/debug/kingraph-backend
```

Frontend (port 5173, proxies `/api` to the backend):

```bash
cd /home/dc/AI/vcf-graph
npm install     # first time only
npm run dev
```

Then open <http://localhost:5173>.

Detached, with logs:

```bash
nohup ./backend/target/debug/kingraph-backend >> /tmp/opencode/kingraph-backend.log 2>&1 &
nohup npx vite --port 5173 --strictPort >> /tmp/opencode/vite.log 2>&1 &
```

Stop with `pkill -x kingraph-backend` and `pkill -f "node .*vite"`.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | health check |
| GET | `/api/contacts` | contacts (`?compact=1&offset=&limit=`) |
| GET | `/api/contacts/:uid` | one full card |
| POST | `/api/contacts` | create a card (UUID assigned server-side) |
| PUT | `/api/contacts/:uid` | save a card |
| POST | `/api/contacts/:uid/photo` | replace the photo |
| DELETE | `/api/contacts/:uid/photo` | remove the photo |
| POST | `/api/contacts/:uid/uid` | add a UUID to a card that has none |
| GET | `/api/layout` | cached layout (`?recompute=1` to force) |
| GET | `/api/reload` | re-scan the folder |

Photo and UID writes are surgical: they rewrite a single line and leave the rest
of the file byte-identical.

## Tests

```bash
cargo test --manifest-path backend/Cargo.toml
```
