# Call Recording: pw-record BT HFP Capture

## Intent
- Change KinGraph call recording to detect active Bluetooth HFP phone calls and record both sides into **two separate `.m4a` files** (caller and mic), one track per file.
- Approved by user: trigger A (keep existing Call/Answer/End recording trigger), strict BT HFP only (no fallback), `_caller/_mic` filename suffix.

## Goals
- Detect active BT HFP call by presence of `bluez_output.<MAC>.<n>` node via `pw-link -i`. If missing, report failure and do not start recording.
- Capture caller audio from default sink monitor: `pw-record --target "$(pactl get-default-sink).monitor" --rate 48000 --channels 1`.
- Capture mic from default source; if default source starts with `bluez_`, fall back to first source neither `bluez_*` nor `*.monitor`.
- Use `pw-record` for capture (do not use `arecord`/`parec` on a bluez device). Produce two final `.m4a` files: `<base>_caller.m4a` and `<base>_mic.m4a`.

## Non-goals
- Auto-start/stop recording by polling `pw-link` outside Call/Answer/End actions.
- Fallback recording when no BT HFP call node is present.
- Real-device Bluetooth/PipeWire integration tests in CI.

## Constraints
- Linux/Ubuntu 26.04, PipeWire 1.6 + pipewire-pulse, WirePlumber; BlueZ card `bluez_card.<MAC>`, `device.form_factor="phone"`.
- Existing recording is triggered by ADB smart call endpoints and stored in contact attachments / root attachments for unknown answer.
- Current implementation uses one `ffmpeg -f pulse` process; this design replaces capture with `pw-record`.

## Approaches
1. **Two `pw-record` temp WAVs + ffmpeg encode to two `.m4a` files (Picked)** - Two `pw-record` processes write temp WAVs; on stop SIGINT/wait, encode each to its own `.m4a` with ffmpeg. Matches spec, simple lifecycle.
2. **Pipe `pw-record` stdout into ffmpeg** - Fragile pipe/process management; rejected.
3. **Keep ffmpeg `-f pulse` capture** - Conflicts with explicit `pw-record` / no bluez parec-arecord requirement; rejected.

## Design (decided)
- **Detection**: helper parses `pw-link -i` output for `bluez_output.<MAC>.<n>` node. If no active node, `start_call_recording` returns failure and does not spawn recorders.
- **Device selection**: caller target = default sink monitor. Mic target = default source unless starts with `bluez_`; then first source where name does not start `bluez_` and does not contain `.monitor`. If no valid mic, fail clearly.
- **ActiveRecording**: store two capture children, two temp WAV paths, two final `.m4a` paths, uid, started_at.
- **Start**: stop existing recording, require active BT node, resolve targets, spawn two `pw-record` WAV captures, save state; return status/files/targets/detection.
- **Stop**: SIGINT both captures, wait up to ~5s each with kill fallback, encode WAVs to final `.m4a` files via ffmpeg, clean temp WAVs, return saved/failed with both filenames.
- **No fallback**: missing `bluez_output.<MAC>.<n>` means recording not started.
- **API/UI**: keep endpoints; recording response includes `files` (caller/mic) and compatibility `file` summary where useful.

## Left to builder
- Exact `pw-link -i` parsing and command error handling.
- ffmpeg encode command details, stderr capture, and partial-failure behavior.
- Rust unit tests for node detection parsing, mic selection, and filename helpers.
- Frontend status display update for two files.
