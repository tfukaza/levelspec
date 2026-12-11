use sha2::{Digest, Sha256};
use std::{env, fs, path::Path};

fn add_tree(root: &Path, path: &Path, digest: &mut Sha256) {
    if path.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        entries.sort();
        for child in entries {
            if child.is_dir()
                && matches!(
                    child.file_name().and_then(|name| name.to_str()),
                    Some("assets" | "fixtures" | "tests" | "examples" | "art")
                )
            {
                continue;
            }
            add_tree(root, &child, digest);
        }
    } else if matches!(
        path.extension().and_then(|value| value.to_str()),
        Some("rs" | "wgsl" | "toml" | "lock")
    ) {
        let name = path.strip_prefix(root).unwrap().to_string_lossy();
        let bytes = fs::read(path).unwrap();
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name.as_bytes());
        digest.update((bytes.len() as u64).to_le_bytes());
        digest.update(bytes);
    }
}

fn fingerprint(root: &Path, names: &[&str]) -> String {
    let mut digest = Sha256::new();
    for name in names {
        let directory = match *name {
            "Cargo.lock" => root.join(".."),
            value
                if [
                    "asset-kernels",
                    "transport",
                    "dxr",
                    "codec",
                    "types",
                    "model",
                    "export",
                    "lightingspec",
                    "geometry",
                    "graphics",
                    "material-compute",
                ]
                .contains(&value.split('/').nth(1).unwrap_or("")) =>
            {
                root.join("../node_modules/superspec")
            }
            _ => root.to_owned(),
        };
        let path = directory.join(name);
        println!("cargo:rerun-if-changed={}", path.display());
        add_tree(&directory, &path, &mut digest);
    }
    for name in ["TARGET", "PROFILE", "CARGO_ENCODED_RUSTFLAGS"] {
        digest.update(env::var(name).unwrap_or_default());
        digest.update([0]);
    }
    format!("{:x}", digest.finalize())
}

fn main() {
    // The Windows linker defaults to a 1 MiB main stack. A composed Studio
    // bake can exhaust it in debug builds before producing a receipt.
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        println!("cargo:rustc-link-arg-bin=levelspec-compiler=/STACK:8388608");
    }
    let root = Path::new("../..");
    let material = fingerprint(
        root,
        &[
            "Cargo.lock",
            "crates/engine/src/authoring/material",
            "crates/engine/src/authoring/material.rs",
            "crates/engine/src/authoring/layout.rs",
            "crates/engine/src/authoring/paging.rs",
            "crates/engine/src/authoring/receiver.rs",
            "crates/asset-kernels/src/materialspec",
            "crates/material-compute/src",
            "crates/codec/src",
            "crates/types/src/material",
        ],
    );
    let native = fingerprint(
        root,
        &[
            "Cargo.lock",
            "crates/cli/src",
            "crates/engine/src",
            "crates/asset-kernels/src",
            "crates/transport/src",
            "crates/dxr/src",
            "crates/interchange/src",
            "crates/aml/src",
            "crates/types/src",
            "crates/model/src",
            "crates/export/src",
            "crates/lightingspec/src",
            "crates/catalog/src",
            "crates/geometry/src",
            "crates/profiles/src",
            "crates/codec/src",
            "crates/material-compute/src",
            "crates/graphics/src",
        ],
    );
    println!("cargo:rustc-env=SUPERSPEC_MATERIAL_BAKE_REVISION={material}");
    println!("cargo:rustc-env=SUPERSPEC_NATIVE_BUILD={native}");
}
