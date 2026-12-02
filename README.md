# VcfGraph

An interactive **person ↔ category graph** for a folder of vCards. Point it at a
directory of `.vcf` files and it lays them out as a clustered map: people are
nodes, categories are nodes, and a person is linked to their leaf category.

## Features

- WebGL graph with pan/zoom, hover highlighting, click selection and node dragging
- Category clustering and layout cache keyed by vault contents
- Category names and member counts drawn inside the node circle
- Person photos, downscaled in the browser before upload
- Full card editing: name, phonetic name, org, title, role, email, phone, birthday,
  anniversary, URL, note/todo, private fields, attachments, and category picker
- `+ New` contact row in the sidebar
- Light theme

## Layout

```
src/            React frontend (Vite)
  components/   GraphView (WebGL), Sidebar, DetailPanel, CategoryPicker
  lib/          graph model, API client, image/date/todo helpers
backend/        Rust backend (hyper), reads and writes the vCard folder
src-tauri/      optional Tauri desktop wrapper
```

## Running

Backend (port 8090):

```bash
cd /home/dc/AI/vcf-graph
cargo build --manifest-path backend/Cargo.toml
./backend/target/debug/vcfgraph --dir /path/to/vcards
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
nohup ./backend/target/debug/vcfgraph --dir /path/to/vcards >> /tmp/opencode/vcfgraph.log 2>&1 &
nohup npx vite --port 5173 --strictPort >> /tmp/opencode/vite.log 2>&1 &
```

Stop with `pkill -x vcfgraph` and `pkill -f "node .*vite"`.

## Config / env

- `--dir PATH` / `VCFGRAPH_DIR` (fallback: `KINGRAPH_DIR`) selects the vault root.
- Saved root: `~/.config/vcfgraph/config.json` (fallback read: `~/.config/kingraph/config.json`).
- Layout cache: `~/.cache/vcfgraph/positions-<hash>.json` (fallback read: old `kingraph` cache).
- `VCFGRAPH_DIST` (fallback: `KINGRAPH_DIST`) can point to frontend dist.

## Tests

```bash
cargo test --manifest-path backend/Cargo.toml
```
