# Folder Scope — Design

**Date:** 2026-11-25
**Status:** approved

## Intent

KinGraph currently scans one hard-coded directory (`/home/dc/AI/friends`). Make
the vault location a runtime choice: a start parameter, a sensible default, and
a folder picker in the sidebar that rescans just the chosen subtree.

## Behaviour

Startup root, first match wins:

1. `--dir PATH` (or a bare positional path)
2. `KINGRAPH_DIR`
3. last root saved in `~/.config/kingraph/config.json`
4. `~/Contacts`, created if missing

The resolved startup root is written back as "last used", so `--dir` is sticky.
`~` is expanded and the path canonicalised. A missing explicit `--dir` exits
with status 2 and a message; a missing `~/Contacts` is created empty.

The scan is always **recursive**: choosing `group` loads the 2,743 cards in its
subtree, not just the files sitting directly in it. `Reload` rescans the active
root only.

New contacts are written into the active root.

## Allowed roots

The parent folder entry exists so siblings of the start folder can be reached,
so the allowed set is the **subtree of the start folder's parent**:

- `start`
- `start.parent()` and everything beneath it
- anything beneath `start`

Anything else answers `403`. This matters because the server still sends
`Access-Control-Allow-Origin: *`, so any web page can call it; the guard stops
a page from pointing the app at an arbitrary directory.

The picker lists only directories that contain at least one `.vcf` at or below
them, so the 806-directory vault shows 13 entries.

## API

```
GET  /api/folders          -> { start, root, parent, entries: [...] }
POST /api/root { path }    -> { root, contacts }      403 outside allowed set
GET  /api/reload           -> rescan active root (unchanged response)
```

`entries` is ordered: `root`, then `start` if different, then `parent` if
allowed, then children sorted by path. Each entry is
`{ path, label, depth, contacts, kind }` where `kind` is
`root | start | parent | child`, `label` is the basename, `depth` is relative
to the root, and `contacts` is the recursive `.vcf` count.

## UI

A **Folder** section above **Data**:

```
Folder
[ group — 2,743                    ▾ ]
/home/dc/AI/friends · 4,678 contacts
```

Options are indented by depth; the current root is selected. A filter input
appears when there are more than 20 entries. Switching shows the existing
`Loading…` state, then rebuilds the graph and fits the view. The selection is
cleared only if that person is not in the new scope.

The sidebar hint and the empty-state text name the live root.

## Caches and config

- Config: `$XDG_CONFIG_HOME/kingraph/config.json` (else
  `~/.config/kingraph/config.json`), `{"root": "/abs/path"}`, atomic write.
- Layout: `$XDG_CACHE_HOME/kingraph/positions-<hash-of-root>.json` (else
  `~/.cache/kingraph/`), containing `{root, hash, positions}`. Keyed by root
  *and* file hash, so each folder keeps its own layout and switching back is
  instant. The tracked `positions.json` in the repo is no longer read.
- A saved root that no longer exists, or is outside the allowed set, falls back
  to the start folder.

## Category colours

Category colours are currently assigned by sorted index, so the same category
gets a different colour in `group` than in the whole vault. Replace the index
with a hash of the category name: `hue = hash32(name) % 360`, with small
saturation/lightness jitter from the same hash to reduce exact collisions.
Subcategories keep the existing `hue + 10 + j*4` / `hue + 20 + ...` offsets.
Colours become stable across folder switches, at the cost of one reshuffle and
the occasional shared hue.

## Non-goals

Multi-folder selection, filesystem watching, moving the vault files, changing
the vCard format.

## Files

- `backend/src/main.rs` — root state, arg parsing, config, `/api/folders`,
  `POST /api/root`, root-aware scan/hash/cache, new-contact path
- `src/App.jsx` — folder state, switch flow, dynamic empty text
- `src/components/Sidebar.jsx` — folder section
- `src/lib/api.js` — `fetchFolders`, `setRoot`
- `src/lib/graph.js` — stable category hues
- `src/styles.css` — folder select styling
- `README.md` — vault path and start parameter
