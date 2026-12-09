// rust-embed bakes ../dist into the binary at compile time, but Cargo has no
// idea those files changed. Tell Cargo to recompile the crate whenever the
// built frontend changes, so `cargo build` never ships stale assets.
fn main() {
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=../index.html");
}
