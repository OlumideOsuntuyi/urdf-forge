//! Moves app data left under the old bundle identifier to the current one.
//!
//! Versions up to 0.2.0 used `io.github.olumideosuntuyi.urdfforge`. The identifier names the
//! folders that hold settings, plugins, the sample and material cache and the webview profile,
//! so without this step an update would start with none of them. Each folder is moved once,
//! before any window opens, and only when the new folder does not exist yet.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const OLD_IDENTIFIER: &str = "io.github.olumideosuntuyi.urdfforge";

/// Every per-user folder Tauri or the webview may key by the identifier on this platform.
fn base_dirs() -> Vec<PathBuf> {
    #[allow(unused_mut)]
    let mut bases: Vec<PathBuf> = [
        dirs::data_dir(),
        dirs::data_local_dir(),
        dirs::config_dir(),
        dirs::cache_dir(),
    ]
    .into_iter()
    .flatten()
    .collect();
    // WKWebView keeps local storage and caches here on macOS.
    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        bases.push(home.join("Library").join("WebKit"));
    }
    bases.sort();
    bases.dedup();
    bases
}

/// Moves `<base>/<old_id>` to `<base>/<new_id>` in each base folder. Returns the folders moved.
pub fn move_data(bases: &[PathBuf], old_id: &str, new_id: &str) -> Vec<PathBuf> {
    let mut moved = Vec::new();
    if old_id == new_id {
        return moved;
    }
    for base in bases {
        let old = base.join(old_id);
        let new = base.join(new_id);
        if !old.is_dir() || new.exists() {
            continue;
        }
        // A rename is instant on the same volume; copy only when it fails (another drive, or a
        // file still held open by an old copy of the app).
        let ok = fs::rename(&old, &new).is_ok()
            || match copy_dir(&old, &new) {
                Ok(()) => true,
                Err(_) => {
                    let _ = fs::remove_dir_all(&new);
                    false
                }
            };
        if ok {
            moved.push(new);
        }
    }
    moved
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Runs the move for the real per-user folders. Desktop only: on Android the identifier is the
/// package name, so the old and new apps cannot see each other's data.
pub fn migrate(new_id: &str) {
    move_data(&base_dirs(), OLD_IDENTIFIER, new_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("urdf-forge-legacy-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn moves_old_folder_when_new_is_missing() {
        let base = scratch("move");
        fs::create_dir_all(base.join("old.id/plugins")).unwrap();
        fs::write(base.join("old.id/plugins/a.json"), "{}").unwrap();

        let moved = move_data(std::slice::from_ref(&base), "old.id", "new.id");

        assert_eq!(moved, vec![base.join("new.id")]);
        assert!(!base.join("old.id").exists());
        assert_eq!(
            fs::read_to_string(base.join("new.id/plugins/a.json")).unwrap(),
            "{}"
        );
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn keeps_existing_new_folder() {
        let base = scratch("keep");
        fs::create_dir_all(base.join("old.id")).unwrap();
        fs::create_dir_all(base.join("new.id")).unwrap();
        fs::write(base.join("new.id/settings.json"), "new").unwrap();

        assert!(move_data(std::slice::from_ref(&base), "old.id", "new.id").is_empty());
        assert!(base.join("old.id").exists());
        assert_eq!(
            fs::read_to_string(base.join("new.id/settings.json")).unwrap(),
            "new"
        );
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn copies_nested_folders() {
        let base = scratch("copy");
        fs::create_dir_all(base.join("from/a/b")).unwrap();
        fs::write(base.join("from/a/b/c.txt"), "c").unwrap();

        copy_dir(&base.join("from"), &base.join("to")).unwrap();

        assert_eq!(fs::read_to_string(base.join("to/a/b/c.txt")).unwrap(), "c");
        fs::remove_dir_all(&base).unwrap();
    }
}
