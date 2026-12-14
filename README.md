# VcfGraph

An interactive **person ↔ category graph** for a folder of vCards. Point it at a
directory of `.vcf` files and it lays them out as a clustered map: people are
nodes, categories are nodes, and a person is linked to their leaf category.

![VcfGraph overview](docs/images/vcfgraph-overview.jpg)

## Features

- WebGL graph with pan/zoom, hover highlighting, click selection and node dragging
- Category clustering and layout cache keyed by vault contents
- Category names and member counts drawn inside the node circle
- Person photos, downscaled in the browser before upload
- Full card editing: name, phonetic name, org, title, role, email, phone, birthday,
  anniversary, URL, note/todo, private fields, attachments, and category picker
- `+ New` contact row in the sidebar
- Light theme

## Structured reviews (`log.yaml`)

Each contact's `attachments/<uid>/` can hold a `log.yaml`:

```yaml
version: 1
reviews:
  - time: "2026-12-14 10:30"
    task: "task name"
    feedback:
      - what happened
properties:
  - name: ""
    value: ""
```

The detail panel edits it as text via the `Edit log` dialog. The app appends
entries (imported calls, note lines moved to the log) by splicing them into
your file without reformatting it, so comments and layout survive.
Invalid YAML is rejected on save with the failing path, and the previous version
is kept as `log.yaml.bak`. Saving a stale editor gets a `409` and offers
Reload / Overwrite instead of silently replacing someone else's edit.

A legacy `log.md` is no longer used: it is left untouched on disk and shown
like any other attachment file.

## Layout

```
src/            React frontend (Vite)
  components/   GraphView (WebGL), Sidebar, DetailPanel, CategoryPicker
  lib/          graph model, API client, image/date/todo helpers
backend/        Rust backend (hyper), reads and writes the vCard folder
public/         static assets (favicon)
docs/           screenshot and design notes
```

## Build and run

The frontend is embedded into the Rust binary at compile time, so **build the
frontend before the backend**. `dist/` is generated and gitignored; a fresh
checkout does not contain it, which is why running `cargo build` first fails with
`RustEmbed folder '../dist' does not exist`.

From the repository root:

```bash
npm install          # first time only
npm run build:bin    # builds dist/, then the release binary
./backend/target/release/vcfgraph --dir /path/to/vcards --open
```

To install the release binary:

```bash
npm run build:bin
cp backend/target/release/vcfgraph /usr/local/app/bin/vcfgraph
```

To build the two parts manually:

```bash
npm install          # first time only
npm run build        # creates dist/
cargo build --release --manifest-path backend/Cargo.toml
```

The resulting binary serves the embedded frontend on port 8090. Alternatively,
point the backend at a built frontend without embedding it:

```bash
vcfgraph --dir /path/to/vcards --dist ./dist --open
```

### Development (separate frontend and backend)

Frontend (port 5173, proxies `/api` to the backend). Build `dist/` first as above,
then start the backend:

```bash
./backend/target/release/vcfgraph --dir /path/to/vcards
```

In another terminal:

```bash
npm run dev
```

Then open <http://localhost:5173>.

Detached, with logs:

```bash
nohup ./backend/target/release/vcfgraph --dir /path/to/vcards >> /tmp/vcfgraph.log 2>&1 &
nohup npx vite --port 5173 --strictPort >> /tmp/vite.log 2>&1 &
```

Stop with `pkill -x vcfgraph` and `pkill -f "node .*vite"`.

## Config / env

- `--dir PATH` / `VCFGRAPH_DIR` (fallback: `KINGRAPH_DIR`) selects the vault root.
- `--host HOST` sets the listen address (default: `127.0.0.1`; use `0.0.0.0` for LAN/remote access).
- `--port PORT` sets the listen port (default: `8090`, `0` = auto).
- Saved root: `~/.config/vcfgraph/config.json` (fallback read: `~/.config/kingraph/config.json`).
- Layout cache: `~/.cache/vcfgraph/positions-<hash>.json` (fallback read: old `kingraph` cache).
- `VCFGRAPH_DIST` (fallback: `KINGRAPH_DIST`) can point to frontend dist.

## Remote access

By default vcfgraph listens on `127.0.0.1` (local only). For access from another computer:

```bash
vcfgraph --dir /path/to/vcards --host 0.0.0.0 --port 8090
```

Then open `http://<server-ip>:8090` and allow the port through the firewall if needed:

```bash
sudo ufw allow 8090/tcp
```

Security note: vcfgraph has no authentication. Only expose it on trusted networks, or prefer an SSH tunnel:

```bash
ssh -L 8090:127.0.0.1:8090 user@SERVER_IP
# then open http://127.0.0.1:8090 locally
```

## Tests

```bash
npm run build        # dist/ must exist for rust-embed
cargo test --manifest-path backend/Cargo.toml
```
