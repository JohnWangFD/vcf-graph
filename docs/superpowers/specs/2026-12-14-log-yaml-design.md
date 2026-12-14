# Structured Review Log: log.yaml

## Intent
- Add a per-contact structured review log stored as **YAML** at `attachments/<uid>/log.yaml`, next to the existing markdown journal `log.md`.
- The file is edited by a human in the app's text editor and also appended to by the app (call import, note lines moved to log). Both writers must coexist without destroying human formatting.
- Approved by user: approach **B** (app inserts text surgically, never re-serializes the whole file), keep `log.md` untouched, new file uses the `.yaml` extension, invalid YAML is rejected on save and never written.

## Goals
- `GET/PUT /api/contacts/:id/log-yaml` for raw text load and validated save.
- `POST /api/contacts/:id/reviews` to append entries produced by the app (call import, note-move), preserving all human text byte-for-byte.
- Validate strictly enough that a bad edit is reported with an error path and the file on disk is left unchanged.
- Keep one previous version of the file as `log.yaml.bak` on every successful write.
- Frontend adds a second editor panel; it never parses YAML itself (no new JS dependency).

## Non-goals
- Migrating, rewriting, or deleting `log.md`; its journal, call-import and note-move content stays exactly as today.
- Converting existing markdown history into structured reviews.
- Full YAML round-trip persistence of comments through app writes (avoided by design: app only inserts).
- Editing the structured log from the graph canvas or any view other than the detail panel.

## Constraints
- Backend is Rust (hyper + serde). `serde_yaml` upstream is unmaintained; use `serde_yaml_ng`.
- Frontend has no YAML library and this design adds none; validation lives in Rust.
- Existing log paths are hardcoded in `backend/src/main.rs` (`attachment_log_info` ~1546, attachment skip-list ~1588, GET/PUT ~4140, call import ~4002) and in `src/components/DetailPanel.jsx` (~792-818, ~453-464, ~560-567).
- Attachments live under the vault root and are created lazily when first needed.

## Approaches
1. **App inserts text surgically (Picked)** - parse the existing file, serialize only the new entry, splice it under `reviews:` at the detected item indentation, re-parse to verify the entry count and that old entries are unchanged, then atomically write. Human comments and layout survive.
2. **App rewrites the whole file (parse -> mutate -> serialize)** - simplest code, but every call import deletes human comments and formatting. Rejected.
3. **Keep structured log in a vCard `X-` property** - no separate file, but vCard text escaping and 75-octet folding corrupt real YAML. Rejected.

## Design (decided)

### File shape
`attachments/<uid>/log.yaml`, UTF-8:

```yaml
version: 1
reviews:
  - time: "2026-12-14 10:30"
    task: "task name"
    kind: manual
    feedback:
      - feedback 1
      - feedback 2
properties:
  - name: ""
    value: ""
```

- `version` optional int, currently `1`.
- `reviews` optional **block-style** sequence. Flow style (`reviews: [...]`) is rejected with a clear message because the insertion point is ambiguous.
- Review keys: `time` (string, required, non-empty), `task` (string, required, non-empty), `feedback` (optional list of strings), `kind` (optional, one of `call` | `note` | `manual`), `id` (optional string, auto-filled `<YYYY-MM-DD>-<short hash>` for app entries).
- `properties` optional list of `{ name, value }`. The app never writes it.
- Unknown review keys are reported as warnings in the response but do not block the save (future-proofing).
- Duplicate mapping keys and duplicate `(kind, time, task)` triples are errors on save (duplicate YAML keys silently overwrite, so this must be explicit).

### Endpoints
- `GET /api/contacts/:id/log-yaml` -> `{ exists, content, mtime }`.
- `PUT /api/contacts/:id/log-yaml` `{ content }` -> validate verbatim text; on success write `log.yaml.bak` (previous content) then replace `log.yaml` via temp file + rename; return `{ ok: true }`. On validation failure return `400` with `{ ok: false, error, path }` (e.g. `reviews[2].feedback: invalid type: string, expected a sequence`), file untouched.
- `POST /api/contacts/:id/reviews` `{ entries: [{ time, task, kind }] }` -> parse, drop entries whose `(kind, time, task)` already exists, insert remaining entries as text, verify, write; return `{ ok, added, skipped, content }`.

### Insertion algorithm
1. Read `log.yaml`; if absent, start from the template above with an empty `reviews` block.
2. Parse and validate; abort on any hard error.
3. Locate the `reviews:` line. If missing, append a `reviews:` block (before `properties:` when present).
4. Determine item indentation from the first existing `- ` item in the block; default 2 spaces. Insert the serialized entries at the end of the block, matching that indentation.
5. Re-parse the result; require old entries unchanged and new entries present. On mismatch, restore from the in-memory original and return `500` without writing.
6. Write `.bak`, then temp + rename.

### App-generated entries
- Call import (`main.rs:4002`): one entry per imported call, `kind: call`, `time` = call timestamp, `task` = `"INCOMING John"` style label. `log.md` still receives the existing `- [x] ...` line.
- Note save moving lines to log (`DetailPanel.jsx:453-464`): `kind: note`, `time` = now, `task` = the moved line. `log.md` receives the same text as today.
- Call-end note append (`DetailPanel.jsx:560-567`): same as note-move.

### UI
- Second panel in the detail view beside the current log block: `Edit log.yaml` textarea, Save, inline error from the `400` response.
- Saving with invalid YAML keeps the editor open and the text intact.
- If the app appends entries while the editor holds unsaved changes, ask before reloading.

### Attachments / preview
- Add `log.yaml` to the attachment skip-list (`main.rs:1588`) so it is not listed as a downloadable file.
- `attachment_log_info` reports the markdown log as today; the YAML preview (if added) is derived from the first parsed review, not raw text.

### Tests
- Rust validator table: valid file, bad indentation, duplicate key, `feedback` as a string, flow-style `reviews`, missing `time`, empty `task`.
- Surgical insert: comments and unusual indentation survive, file re-parses, dedupe skips an existing triple.
- Absent file: `POST` creates the template and appends.
- `log.yaml` is not listed by `attachment_list_for` (next to `main.rs:4914`).
- Node test in `tests/` only if frontend logic is extracted into a pure helper.

## Left to builder
- Exact `serde_yaml_ng` API for duplicate-key detection and error locations.
- Whether to expose `entries` in the `GET` response for preview, or parse client-side from `content` later.
- Textarea size, panel placement, and wording of validation messages.
- Backup retention (single `.bak` vs timestamped) if single is not enough in practice.
