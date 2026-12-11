//! NOTICE credits every crate statically linked into the shipping diarization helper: MIT and BSD ask that
//! their notice travel with the binary, and a pointer to `cargo tree` does not travel. NOTICE
//! lists crates by name only: a version there would go stale on every lockfile bump and says
//! nothing about the licence, so a routine bump passes and only a new crate needs a new line.

use std::collections::BTreeSet;
use std::process::Command;

/// The targets the helper builds for. No Intel Mac: ort-sys has no prebuilt ONNX Runtime for
/// `x86_64-apple-darwin`, so the helper does not build there without its own `ORT_LIB_LOCATION`.
const TARGETS: [&str; 5] = [
    "aarch64-apple-darwin",
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
];

/// The name of every crate linked into the binary on some shipping target (build-time
/// proc-macros excluded, the helper itself excluded).
fn linked_crates() -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for t in TARGETS {
        let o = Command::new(env!("CARGO"))
            .args([
                "tree",
                "--locked",
                // CI sets CARGO_TERM_COLOR=always; a coloured `(*)` would survive the trim below.
                "--color",
                "never",
                "--manifest-path",
                concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"),
                "--target",
                t,
                "-e",
                "normal,no-proc-macro",
                "--prefix",
                "none",
                "--format",
                "{p}",
            ])
            .output()
            .expect("cargo tree");
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        for line in String::from_utf8_lossy(&o.stdout).lines() {
            // `{p}` prints `name vX.Y.Z`, with ` (*)` or a path after it on some lines.
            let Some(name) = line.split_whitespace().next() else {
                continue;
            };
            if name != "akou-diarize" {
                out.insert(name.to_string());
            }
        }
    }
    out
}

#[test]
fn notice_names_every_crate_linked_into_a_shipping_helper() {
    let notice = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../NOTICE"))
        .expect("NOTICE at the repository root");
    // This helper's own section, from its heading to the line that names this test, so a crate
    // listed only under the other helper does not count.
    let section: Vec<&str> = notice
        .lines()
        .skip_while(|l| !l.ends_with("(native/akou-diarize)"))
        .take_while(|l| !l.contains("native/akou-diarize/tests/notice.rs"))
        .collect();
    assert!(
        section.len() > 10,
        "no native/akou-diarize section in NOTICE"
    );
    let crates = linked_crates();
    assert!(crates.len() > 10, "{crates:?}");
    let missing: Vec<&String> = crates
        .iter()
        .filter(|c| {
            // The whole first word of a line, so a `serde_json` line does not cover `serde`.
            !section
                .iter()
                .any(|l| l.split_whitespace().next() == Some(c.as_str()))
        })
        .collect();
    assert!(missing.is_empty(), "missing from NOTICE: {missing:?}");
}
