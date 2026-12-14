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
- Backend is Rust (hyper + serde). `serde_yaml` upstream is unmaintained; use `saphyr = "0.4"`, which rejects duplicate mapping keys by default and reports `line`/`column` (verified: "duplicated key in mapping at byte 25 line 3 column 5").
- New entries are emitted by hand as double-quoted scalars (one small quoting helper with tests); no serializer dependency.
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
- Review keys: `time` (string, required, non-empty), `task` (string, required, non-empty), `feedback` (optional list of strings), `kind` (optional, one of `call` | `note` | `manual`; absent counts as `manual`), `id` (optional string; app entries use `<YYYYMMDD-HHMMSS>-<8 hex>`).
- `properties` optional list of `{ name, value }`. The app never writes it.
- Unknown review keys, unknown top-level keys, and `version` other than `1` are reported as warnings in the response but do not block the save (a file written by a newer version stays editable).
- Duplicate mapping keys are rejected by the parser itself (`saphyr` default) and surfaced as `line`/`column` errors.
- Unknown/unsupported value shapes are hard errors: non-string `time`/`task`, `feedback` not a sequence of strings, `reviews` that is not a sequence or is `null`-with-content, `properties` that is not a sequence of mappings with `name`/`value` strings.

### Endpoints
- `GET /api/contacts/:id/log-yaml` -> `{ exists, content, mtime }`.
- `PUT /api/contacts/:id/log-yaml` `{ content, mtime }` -> validate verbatim text; on success write `log.yaml.bak` (previous content) then replace `log.yaml` via temp file + rename; return `{ ok: true, warnings: [] }`. On validation failure return `400` with `{ ok: false, error, path }` (e.g. `reviews[2].feedback: invalid type: string, expected a sequence`), file untouched. On `mtime` mismatch return `409` with `{ ok: false, error: "file changed", mtime }`. `mtime` is optional; when omitted the write proceeds (used only by explicit overwrite).
- `POST /api/contacts/:id/reviews` `{ entries: [{ time, task, kind }] }` -> parse, drop entries whose identity already exists, insert remaining entries as text, verify, write; return `{ ok, added, skipped, content }`.

### Concurrency and partial failure (decided)
- The editor sends the `mtime` it loaded. A `409` means the app appended (or the file changed outside) and the UI offers **Reload** (discard draft) or **Overwrite** (re-send without `mtime`). This is the only protection against silently losing a long edit; last-writer-wins is not acceptable for a file both sides write.
- `PUT` returns warnings in `{ ok: true, warnings }`; the UI shows them in a separate, non-blocking line under the editor.
- Note-move order is `POST /reviews` -> `saveLog` (`log.md`) -> `onSave` (contact). If the reviews POST fails, the note save aborts and the line stays in the note. If the markdown write fails after the review was stored, the save aborts and the retry is safe because entry identity is stable.
- Call import writes `log.yaml` **before** `log.md` inside the same handler. If the YAML write fails the handler returns `500` and `log.md` is untouched.
- Attachment owner IDs are whatever `resolve_attachment_owner` already accepts (contact UID or category UUID); `log.yaml` follows `log.md` and adds no new gating.

### Entry identity (decided)
- App-written entries carry `time` with seconds (`YYYY-MM-DD HH:MM:SS`) and `id` = `<YYYYMMDD-HHMMSS>-<8 hex from uuid v4>`.
- Dedupe compares `id` when both sides have one; entries without `id` compare on `(kind or "manual", trimmed time, trimmed task)`. Two calls in the same minute therefore stay distinct, which the minute-resolution triple would have swallowed.


### Insertion algorithm
1. Read `log.yaml`; if absent, start from the template above with an empty `reviews` block.
2. Parse and validate; abort on any hard error.
3. Locate the `reviews:` line. If missing, append a `reviews:` block (before `properties:` when present).
4. Determine item indentation from the first existing `- ` item in the block; default 2 spaces. Insert the serialized entries at the end of the block, matching that indentation.
5. Re-parse the result; require old entries unchanged and new entries present. On mismatch, restore from the in-memory original and return `500` without writing.
6. Write `.bak`, then temp + rename.

### App-generated entries
- Call import (`main.rs:4002`): one entry per imported call, `kind: call`, `time` = call timestamp **with seconds** (`format_call_timestamp` already yields `HH:MM:SS`), `task` = `"INCOMING John"` style label. `log.md` still receives the existing `- [x] ...` line; YAML is written first.
- Note save moving lines to log (`DetailPanel.jsx:453-464`): `kind: note`, `time` = now with seconds, `task` = the moved line. `log.md` receives the same text as today.
- Call-end note append (`DetailPanel.jsx:560-567`): same as note-move.
- All app-written entries are wrapped by the backend; the frontend sends JSON entries, never YAML text.

### UI
- Second panel in the detail view beside the current log block: `Edit log.yaml` textarea, Save, inline error from the `400`/`409` response, non-blocking warnings line.
- Saving with invalid YAML keeps the editor open and the text intact. `409` offers Reload / Overwrite.
- If the app appends entries while the editor holds unsaved changes, the reload is prompted, never automatic.

### Attachments / preview
- Add `log.yaml` to the attachment skip-list (`main.rs:1588`) so it is not listed as a downloadable file.
- The attachments JSON keeps `log` (markdown) as today and gains `log_yaml: { exists, size, mtime, preview }` whose preview is built from the first parsed review, not raw YAML.

### Tests
- Rust `logyaml` unit tests: valid file; missing `time`; empty `task`; `feedback` as a string; `reviews: []` flow style; duplicate key; bad indentation; unknown key (warning, not error); `version: 2` (warning); non-string scalar values.
- Emitter quoting tests: value containing `: `, `#`, quotes, backslashes, leading/trailing spaces, newline, Chinese text.
- Surgical insert: comments and unusual indentation survive, file re-parses, dedupe skips an existing `id`, dedupe by triple when `id` absent.
- Absent file: `POST` creates the template and appends.
- `log.yaml` is not listed by `attachment_list_for` (next to `main.rs:4914`).
- Node test in `tests/` only if frontend logic is extracted into a pure helper.

## Left to builder
- Exact `saphyr` walking code and the shape of the validation error struct (`{ error, path }`).
- Whether the `GET` response also exposes parsed `entries` for the preview, or the preview is computed in Rust from `content`.
- Textarea size, panel placement, and wording of validation/warning messages.
- Backup retention (single `.bak` vs timestamped) if single is not enough in practice.
