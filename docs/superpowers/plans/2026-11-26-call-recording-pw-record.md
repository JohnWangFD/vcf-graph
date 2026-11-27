# Call Recording pw-record Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace KinGraph call recording with strict BT HFP detection and `pw-record` capture that produces two separate `.m4a` files (caller and mic) per recording.

**Architecture:** Keep existing ADB Call/Answer/End trigger flow and `/api/call/*` endpoints, but change backend recording internals. `start_call_recording` requires an active `bluez_output.<MAC>.<n>` node from `pw-link -i`; if missing it fails without recording. It spawns two `pw-record` processes to temp WAV files, then `stop_call_recording` SIGINTs/waits, encodes each WAV to its own `.m4a`, and cleans temp files.

**Tech Stack:** Rust backend (`backend/src/main.rs`), PipeWire/Pulse CLI (`pw-link`, `pactl`, `pw-record`), ffmpeg encoding, React frontend recording status display.

**Spec:** `docs/superpowers/specs/2026-11-26-call-recording-pw-record-design.md`

## Global Constraints

- Record both sides as **two separate `.m4a` files** (one caller, one mic), not two tracks in one file.
- Strict BT HFP only: if no active `bluez_output.<MAC>.<n>` node is found by `pw-link -i`, report failure and do not start recording.
- Capture with `pw-record`; do **not** use `arecord`/`parec` on a bluez device.
- Caller target: default sink monitor, `pw-record --target "$(pactl get-default-sink).monitor" --rate 48000 --channels 1 <caller.wav>`.
- Mic target: default source; if it starts with `bluez_`, fall back to first source neither `bluez_*` nor `*.monitor`.
- Filenames use `_caller.m4a` and `_mic.m4a` suffixes on the same base.

## Review Focus

- **No active `bluez_output.<MAC>.<n>` node**: start returns failure with clear message; no `pw-record` process spawned, no temp/final files created.
- **Default source is `bluez_*` during HFP**: mic selects first non-`bluez_*`, non-`*.monitor` source; if none, fail clearly before/during start with no orphan process.
- **One capture/encode fails**: stop reports failure clearly; do not claim saved success; clean temp WAVs best-effort; avoid leaving misleading partial state.
- **Unknown-answer recording**: empty uid saves both files in `attachments/` root with `answer_..._caller/mic.m4a` naming.
- **UI compatibility**: Sidebar/DetailPanel still show useful recording status when response contains two files instead of one.

---

## File Structure

- Modify: `backend/src/main.rs` - BT node detection, strict gate, device selection, two-child recording state, start/stop/encode, response shape, tests.
- Modify: `src/components/Sidebar.jsx` - display two-file recording result/status.
- Modify: `src/components/DetailPanel.jsx` - display two-file recording result/status.
- Test: `backend/src/main.rs` inline `#[cfg(test)]` modules.

### Task 1: Detection and selection helpers

**Files:**
- Modify: `backend/src/main.rs`
- Test: `backend/src/main.rs`

**Interfaces:**
- Produces: `fn parse_bluez_output_node(pw_link_i: &str) -> Option<String>`
- Produces: `fn active_bluez_output_node() -> Option<String>` (runs `pw-link -i`)
- Produces: `fn caller_monitor_target(default_sink: &str) -> String`
- Produces: `fn select_mic_source(default_source: &str, sources: &[String]) -> Option<String>`

- [ ] **Step 1: Write failing tests**

```rust
#[cfg(test)]
mod call_recording_tests {
    use super::*;

    #[test]
    fn parse_bluez_output_node_finds_bt_node() {
        let input = "alsa_output.pci:playback_FL\nbluez_output.aa_bb_cc_dd_ee_ff.1:playback_FL\n";
        assert_eq!(parse_bluez_output_node(input).as_deref(), Some("bluez_output.aa_bb_cc_dd_ee_ff.1"));
    }

    #[test]
    fn parse_bluez_output_node_missing_returns_none() {
        let input = "alsa_output.pci:playback_FL\n";
        assert_eq!(parse_bluez_output_node(input), None);
    }

    #[test]
    fn select_mic_source_falls_back_from_bluez_default() {
        let sources = vec!["bluez_input.aa.0".to_string(), "alsa_input.pci.analog-stereo".to_string(), "alsa_output.pci.monitor".to_string()];
        assert_eq!(select_mic_source("bluez_input.aa.0", &sources).as_deref(), Some("alsa_input.pci.analog-stereo"));
    }

    #[test]
    fn caller_monitor_target_uses_default_sink_monitor() {
        assert_eq!(caller_monitor_target("alsa_output.pci.analog-stereo"), "alsa_output.pci.analog-stereo.monitor");
    }
}
```

- [ ] **Step 2: Run tests to verify red**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Expected: FAIL unresolved helpers.

- [ ] **Step 3: Implement minimal helpers**

```rust
fn parse_bluez_output_node(pw_link_i: &str) -> Option<String> {
    for line in pw_link_i.lines() {
        let token = line.split_whitespace().next().unwrap_or("");
        let node = token.split(':').next().unwrap_or("");
        if node.starts_with("bluez_output.") { return Some(node.to_string()); }
    }
    None
}

fn active_bluez_output_node() -> Option<String> {
    let out = std::process::Command::new("pw-link").args(["-i"]).output().ok()?;
    if !out.status.success() { return None; }
    parse_bluez_output_node(&String::from_utf8_lossy(&out.stdout))
}

fn caller_monitor_target(default_sink: &str) -> String {
    format!("{}.monitor", default_sink.trim())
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
```

- [ ] **Step 4: Run tests to verify green**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/main.rs
git commit -m "feat: add BT HFP recording detection helpers"
```

### Task 2: Two-file recording state and strict start

**Files:**
- Modify: `backend/src/main.rs`

**Interfaces:**
- Produces: `ActiveRecording` with two children, two temp WAVs, two final `.m4a` paths.
- Produces: `start_call_recording` strict BT gate and pw-record spawn.

- [ ] **Step 1: Write failing helper test for filename pair if extracted**

```rust
#[test]
fn recording_file_pair_uses_caller_mic_suffixes() {
    let (caller, mic) = recording_file_pair("+86138", "call", "sink.monitor", "mic", "20261126-153000");
    assert!(caller.ends_with("_caller.m4a"));
    assert!(mic.ends_with("_mic.m4a"));
}
```

- [ ] **Step 2: Run targeted test red**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Expected: FAIL for missing helper.

- [ ] **Step 3: Implement state/start**

Change `ActiveRecording`:

```rust
struct ActiveRecording {
    caller_child: std::process::Child,
    mic_child: std::process::Child,
    caller_temp: PathBuf,
    mic_temp: PathBuf,
    caller_final: PathBuf,
    mic_final: PathBuf,
    uid: String,
    started_at: u64,
}
```

Add filename helper:

```rust
fn recording_file_pair(phone: &str, action: &str, sink_name: &str, source_name: &str, ts: &str) -> (String, String) {
    let action = if action == "answer" { "answer" } else { "call" };
    let sink = sanitize_device_name_for_filename(sink_name);
    let source = sanitize_device_name_for_filename(source_name);
    let phone_part = sanitize_phone_for_filename(phone);
    let base = if phone_part.is_empty() {
        format!("{}_{}_{}_{}", action, sink, source, ts)
    } else {
        format!("{}_{}_{}_{}_{}", phone_part, action, sink, source, ts)
    };
    (format!("{}_caller.m4a", base), format!("{}_mic.m4a", base))
}
```

In `start_call_recording`:
- `let Some(bt_node) = active_bluez_output_node() else { return json!({"status":"failed","message":"No active bluez_output.<MAC>.<n> node found; recording not started"}) };`
- Resolve sink/source/targets; fail clearly if no valid mic.
- Build two temp WAV paths and two final paths via `unique_path`.
- Spawn two `pw-record` processes with `-nostdin` equivalent behavior not needed; use `stdin(Stdio::null())`, capture stderr.
- On spawn failure, kill/cleanup any started child and temp files, return failed.
- Store `ActiveRecording`.
- Return `status:"started"`, `files:[caller,mic]`, `file` as joined/primary string for compatibility, `caller`, `mic`, `bt_node`, `action`.

- [ ] **Step 4: Run tests/build**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Run: `cargo check --manifest-path backend/Cargo.toml`
Expected: PASS/compile.

- [ ] **Step 5: Commit**

```bash
git add backend/src/main.rs
git commit -m "feat: start strict BT HFP dual-file recording"
```

### Task 3: Stop, encode, and cleanup

**Files:**
- Modify: `backend/src/main.rs`

**Interfaces:**
- Consumes: two temp WAVs and two final `.m4a` paths.
- Produces: two saved `.m4a` files or clear failure.

- [ ] **Step 1: Add failing test for ffmpeg encode arg helper if extracted**

```rust
#[test]
fn ffmpeg_encode_args_make_single_track_m4a() {
    let args = ffmpeg_encode_args(Path::new("/tmp/in.wav"), Path::new("/tmp/out.m4a"));
    assert!(args.contains(&"-c:a".to_string()));
    assert!(args.contains(&"aac".to_string()));
}
```

- [ ] **Step 2: Run targeted test red**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Expected: FAIL for missing helper.

- [ ] **Step 3: Implement stop/encode**

For each child: SIGINT, wait up to ~5s, kill fallback, wait.
Check temp WAVs exist. For each side, run ffmpeg:

```bash
ffmpeg -nostdin -y -loglevel error -i <temp.wav> -c:a aac -b:a 128k <final.m4a>
```

If either encode fails, return `status:"failed"` with message/stderr context; do not report saved. Clean temp WAVs best-effort. On success return:

```json
{"status":"saved","files":["..._caller.m4a","..._mic.m4a"],"file":"..._caller.m4a, ..._mic.m4a","uid":"..."}
```

- [ ] **Step 4: Run tests/build**

Run: `cargo test --manifest-path backend/Cargo.toml call_recording_tests -- --nocapture`
Run: `cargo check --manifest-path backend/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/main.rs
git commit -m "feat: encode dual call recordings to m4a files"
```

### Task 4: Frontend/API compatibility

**Files:**
- Modify: `src/components/Sidebar.jsx`
- Modify: `src/components/DetailPanel.jsx`
- Modify: `backend/src/main.rs` (only if response shape needs alias)

**Interfaces:**
- Consumes: recording response with `files` and/or `file`.
- Produces: user-visible status showing both saved files.

- [ ] **Step 1: Update UI status formatting**

In both `Sidebar.jsx` and `DetailPanel.jsx`, format recording result:

```js
const recFiles = Array.isArray(rec?.files) ? rec.files : (rec?.file ? [rec.file] : [])
if (rec?.status === 'started') parts.push(`Recording started: ${recFiles.join(', ')}`)
else if (rec?.status === 'saved') parts.push(`Recording saved: ${recFiles.join(', ')}`)
```

Also handle strict BT-missing failure message from backend (already surfaced via `rec?.message`).

- [ ] **Step 2: Run frontend build**

Run: `npm run build`
Expected: PASS.

- [ ] **Step 3: Run backend tests**

Run: `cargo test --manifest-path backend/Cargo.toml`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add backend/src/main.rs src/components/Sidebar.jsx src/components/DetailPanel.jsx
git commit -m "feat: report dual-file call recordings in UI"
```

### Task 5: Verification

**Files:**
- Modify: none expected

- [ ] **Step 1: Run full verification**

Run: `cargo test --manifest-path backend/Cargo.toml`
Expected: PASS.

Run: `npm run build`
Expected: PASS.

- [ ] **Step 2: Smoke-check command presence**

Run: `command -v pw-link pw-record ffmpeg pactl`
Expected: all present.

- [ ] **Step 3: Report honestly**

State: strict BT node gate implemented; no active BT HFP call present so real two-file capture was not end-to-end validated. Build/tests pass.
