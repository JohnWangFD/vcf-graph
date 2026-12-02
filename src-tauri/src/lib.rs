use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Manager;

struct BackendChild(Mutex<Option<Child>>);

fn find_free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(8090)
}

fn wait_for_port(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if std::net::TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", port).parse().unwrap(),
            Duration::from_millis(200),
        )
        .is_ok()
        {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn resolve_backend_bin(app: &tauri::AppHandle) -> PathBuf {
    let mut found: Option<PathBuf> = None;
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for c in [
                dir.join("vcfgraph"),
                dir.join("kingraph-backend"),
                dir.join("../lib/vcfgraph/vcfgraph"),
                dir.join("../lib/kingraph/kingraph-backend"),
            ] {
                if c.exists() { found = Some(c); break; }
            }
        }
    }
    if found.is_none() {
        if let Ok(res) = app.path().resource_dir() {
            for c in [res.join("bin/vcfgraph"), res.join("vcfgraph"), res.join("bin/kingraph-backend"), res.join("kingraph-backend")] {
                if c.exists() { found = Some(c); break; }
            }
        }
    }
    if found.is_none() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        for c in [
            manifest.join("../backend/target/debug/vcfgraph"),
            manifest.join("../backend/target/release/vcfgraph"),
            manifest.join("../backend/target/debug/kingraph-backend"),
            manifest.join("../backend/target/release/kingraph-backend"),
        ] {
            if c.exists() { found = Some(c); break; }
        }
    }
    let p = found.unwrap_or_else(|| PathBuf::from("vcfgraph"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(m) = std::fs::metadata(&p) {
            let mut perms = m.permissions();
            if perms.mode() & 0o111 == 0 {
                perms.set_mode(perms.mode() | 0o755);
                let _ = std::fs::set_permissions(&p, perms);
            }
        }
    }
    p
}

fn resolve_dist_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res) = app.path().resource_dir() {
        let d = res.join("dist");
        if d.is_dir() { return Some(d); }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let d = dir.join("../share/vcfgraph/dist");
            if d.is_dir() { return Some(d); }
            let d = dir.join("../share/kingraph/dist");
            if d.is_dir() { return Some(d); }
            let d = dir.join("dist");
            if d.is_dir() { return Some(d); }
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let d = manifest.join("../dist");
    if d.is_dir() { return Some(d); }
    None
}

fn spawn_backend(app: &tauri::AppHandle) -> Result<(Child, u16), String> {
    let preferred = std::env::var("VCFGRAPH_PORT").ok().or_else(|| std::env::var("KINGRAPH_PORT").ok()).and_then(|v| v.parse().ok()).unwrap_or(8090u16);
    let port = if TcpListener::bind(("127.0.0.1", preferred)).is_ok() { preferred } else { find_free_port() };
    let bin = resolve_backend_bin(app);
    let mut cmd = Command::new(&bin);
    cmd.arg("--port").arg(port.to_string());
    if let Some(dist) = resolve_dist_dir(app) {
        cmd.arg("--dist").arg(dist);
    }
    cmd.stdout(std::process::Stdio::inherit());
    cmd.stderr(std::process::Stdio::inherit());
    let child = cmd.spawn().map_err(|e| format!("failed to start backend {:?}: {}", bin, e))?;
    if !wait_for_port(port, Duration::from_secs(15)) {
        return Err(format!("backend did not start on port {}", port));
    }
    Ok((child, port))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(BackendChild(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            let preferred = std::env::var("VCFGRAPH_PORT").ok().or_else(|| std::env::var("KINGRAPH_PORT").ok()).and_then(|v| v.parse().ok()).unwrap_or(8090u16);
            // If dev server/backend already running (tauri dev beforeDevCommand), just navigate.
            let already_running = std::net::TcpStream::connect_timeout(
                &format!("127.0.0.1:{}", preferred).parse().unwrap(),
                Duration::from_millis(300),
            ).is_ok();
            let port = if already_running {
                preferred
            } else {
                let (child, port) = spawn_backend(&handle).map_err(|e| e.to_string())?;
                if let Some(state) = app.try_state::<BackendChild>() {
                    *state.0.lock().unwrap() = Some(child);
                }
                port
            };
            let url = format!("http://127.0.0.1:{}/", port);
            if let Some(win) = app.get_webview_window("main") {
                win.navigate(url.parse().unwrap()).map_err(|e| e.to_string())?;
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                if let Some(state) = window.app_handle().try_state::<BackendChild>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
