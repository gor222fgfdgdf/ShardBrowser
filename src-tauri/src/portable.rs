//! Portable mode (#168): everything the launcher keeps, in one folder beside
//! it, so the launcher, its engine and every profile travel together (a USB
//! drive, another folder, another computer).
//!
//! On when a folder named `ShardBrowserData` sits beside the launcher: beside
//! its `.exe` on Windows, beside its `.app` on macOS, beside the AppImage file
//! on Linux. `SHARDX_PORTABLE_DIR` names any other folder (a relative one is
//! taken from the launcher's). Read once, at start.
//!
//! In it: `config/` (settings, proxies, profiles and their browser data),
//! `local/` (this machine's caches and logs), `runtime/` (the engine) and, on
//! Windows, `webview/` (the window's own storage).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The folder that turns portable mode on, beside the launcher.
pub const FOLDER: &str = "ShardBrowserData";
/// A folder of the person's choosing instead.
pub const ENV: &str = "SHARDX_PORTABLE_DIR";

/// The portable folder, when the launcher runs portable.
pub fn root() -> Option<&'static Path> {
    // A test never takes the folder beside the test binary for its own.
    #[cfg(test)]
    return None;
    #[allow(unreachable_code)]
    {
        static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
        ROOT.get_or_init(|| find(std::env::var_os(ENV), launcher_dir().as_deref())).as_deref()
    }
}

/// The portable folder's part for `name`, when the launcher runs portable.
pub fn sub(name: &str) -> Option<PathBuf> {
    root().map(|r| r.join(name))
}

/// Where the launcher sits as a person sees it: beside its file, its bundle or its AppImage.
fn launcher_dir() -> Option<PathBuf> {
    // An AppImage runs from a mount of itself; the file a person moves is this one.
    if let Some(image) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
        return PathBuf::from(image).parent().map(Path::to_path_buf);
    }
    let exe = std::env::current_exe().ok()?;
    exe.parent().map(beside_bundle)
}

/// Inside a macOS bundle (`X.app/Contents/MacOS`), the folder the bundle is in.
fn beside_bundle(dir: &Path) -> PathBuf {
    if dir.ends_with("Contents/MacOS") {
        if let Some(app) = dir.parent().and_then(Path::parent) {
            if app.extension().is_some_and(|e| e == "app") {
                if let Some(parent) = app.parent() {
                    return parent.to_path_buf();
                }
            }
        }
    }
    dir.to_path_buf()
}

/// The variable's folder (made if missing), else `FOLDER` beside the launcher when it exists.
fn find(env: Option<OsString>, beside: Option<&Path>) -> Option<PathBuf> {
    if let Some(v) = env.filter(|v| !v.is_empty()) {
        let p = PathBuf::from(v);
        let p = if p.is_absolute() { p } else { beside?.join(p) };
        return match std::fs::create_dir_all(&p) {
            Ok(()) => Some(p),
            Err(e) => {
                eprintln!("[launcher] {ENV}={} cannot be used: {e}", p.display());
                None
            }
        };
    }
    let dir = beside?.join(FOLDER);
    dir.is_dir().then_some(dir)
}

/// Before any window: the window's own storage goes into the folder too.
/// WebView2 reads this variable when it starts; the other webviews keep
/// theirs in the OS folders (an AppImage's `--appimage-portable-home` moves those).
pub fn prepare_process() {
    let Some(root) = root() else { return };
    eprintln!("[launcher] portable: everything is kept in {}", root.display());
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        // Only the main thread runs yet: nothing else reads the environment.
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_beside_the_launcher_turns_it_on_and_none_leaves_it_off() {
        let base = std::env::temp_dir().join(format!("shardx-portable-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        assert_eq!(find(None, Some(&base)), None, "no folder: the OS folders, as ever");
        std::fs::create_dir_all(base.join(FOLDER)).unwrap();
        assert_eq!(find(None, Some(&base)), Some(base.join(FOLDER)));
        // A file of that name is not the folder.
        let other = base.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(FOLDER), b"").unwrap();
        assert_eq!(find(None, Some(&other)), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_variable_names_a_folder_of_its_own_relative_to_the_launcher() {
        let base = std::env::temp_dir().join(format!("shardx-portable-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        assert_eq!(find(Some("Data".into()), Some(&base)), Some(base.join("Data")));
        assert!(base.join("Data").is_dir(), "made when missing");
        let abs = base.join("abs");
        assert_eq!(find(Some(abs.clone().into_os_string()), None), Some(abs));
        assert_eq!(find(Some("".into()), Some(&base)), None, "empty is unset");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn inside_a_mac_bundle_the_folder_beside_the_bundle_counts() {
        assert_eq!(beside_bundle(Path::new("/Volumes/USB/ShardBrowser Launcher.app/Contents/MacOS")), PathBuf::from("/Volumes/USB"));
        assert_eq!(beside_bundle(Path::new("/opt/shard")), PathBuf::from("/opt/shard"));
        assert_eq!(beside_bundle(Path::new("/x/Contents/MacOS")), PathBuf::from("/x/Contents/MacOS"), "not a bundle");
    }
}
