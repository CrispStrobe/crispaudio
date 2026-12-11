fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let root = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
        let output = root.join("generated/native-helpers");
        let target = std::env::var("TARGET").unwrap();
        // Keep architecture-specific source copies stable while other targets stage aliases.
        let sources = output.join(&target);
        crispaudio_native_helper_build::build_helpers(&root.join("../media"), &sources, &target);
        for name in ["crispaudio-apple-media", "crispaudio-vst3-host"] {
            // Retain the unqualified names used by local resource checks.
            crispaudio_native_helper_build::stage_helper(&sources.join(name), &output.join(name))
                .expect("Cannot stage native helper compatibility copy");
            crispaudio_native_helper_build::stage_helper(
                &sources.join(name),
                &output.join(format!("{name}-{target}")),
            )
            .expect("Cannot stage signed-bundle sidecar");
        }
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // tauri-build 2.7 embeds Common Controls v6 only in app binaries.
        // The lib test harness also links the WebviewWindow mock. Use the
        // same manifest once for all MSVC targets until tauri-build 2.8.
        // https://github.com/tauri-apps/tauri/issues/13419
        let manifest = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap())
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
        tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
            .expect("Cannot build Windows resources");
    } else {
        tauri_build::build()
    }
}
