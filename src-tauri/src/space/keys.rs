//! A profile's browser key kept across starts (#282).
//!
//! On Windows, Chromium seals the key its saved passwords and cookies are
//! encrypted with (`os_crypt.encrypted_key` in `Local State`) to the Windows
//! account that started it. When a start cannot open it (the browser started
//! by another account, by a service or a scheduled task under another one, or
//! after the account's protection keys changed), Chromium quietly makes a new
//! key and writes it over the old one: from then on every password and cookie
//! saved before reads as nothing, and the next start under the first account
//! does the same again.
//!
//! Before each start the key in `Local State` is noted, sealed as it is (never
//! opened), beside the browser data. When it does not open here, a key noted
//! before that does is put back in its place, so Chromium reads the data saved
//! under it instead of starting over; what was saved under the other account's
//! key stays that account's.

use std::fs;
use std::path::Path;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::local::cookies;

/// Beside `Local State`; the keys in it are as sealed as there.
pub const FILE: &str = "ShardBrowser keys.json";
/// The most keys noted: older ones belong to accounts long gone.
const KEEP: usize = 8;

#[derive(Serialize, Deserialize, Default)]
struct Noted {
    /// Oldest first, each as `Local State` held it.
    keys: Vec<String>,
}

/// What a start found.
#[derive(Debug, PartialEq, Eq)]
pub enum Settled {
    /// No browser data yet, or no key in it: Chromium makes the first.
    NoKey,
    /// The key opens here: nothing to do.
    Opens,
    /// It did not; one noted before that does is back in its place.
    PutBack,
    /// It did not, and none noted does: Chromium makes a new key.
    Lost,
}

/// Before the browser at `udd` starts. Only Windows seals the key to an account.
pub fn settle(udd: &Path) -> Result<Settled> {
    if !cfg!(target_os = "windows") {
        return Ok(Settled::Opens);
    }
    settle_with(udd, cookies::key_opens)
}

fn settle_with(udd: &Path, opens: impl Fn(&str) -> bool) -> Result<Settled> {
    let ls_path = udd.join("Local State");
    let Ok(body) = fs::read(&ls_path) else { return Ok(Settled::NoKey) };
    // One Chromium cannot read either: it starts a fresh one, and nothing here helps.
    let Ok(mut state) = serde_json::from_slice::<Value>(&body) else { return Ok(Settled::NoKey) };
    let Some(current) = state.pointer("/os_crypt/encrypted_key").and_then(Value::as_str).map(str::to_string) else {
        return Ok(Settled::NoKey);
    };
    let mut noted = read(udd);
    note(&mut noted, &current);
    let settled = if opens(&current) {
        Settled::Opens
    } else if let Some(back) = noted.keys.iter().rev().find(|k| **k != current && opens(k)).cloned() {
        state["os_crypt"]["encrypted_key"] = Value::String(back);
        let tmp = udd.join("Local State.shardx-tmp");
        fs::write(&tmp, serde_json::to_vec(&state)?).with_context(|| format!("write {}", tmp.display()))?;
        fs::rename(&tmp, &ls_path).with_context(|| format!("write {}", ls_path.display()))?;
        Settled::PutBack
    } else {
        Settled::Lost
    };
    write(udd, &noted)?;
    Ok(settled)
}

/// `key` as the newest noted, once.
fn note(noted: &mut Noted, key: &str) {
    noted.keys.retain(|k| k != key);
    noted.keys.push(key.to_string());
    let over = noted.keys.len().saturating_sub(KEEP);
    noted.keys.drain(..over);
}

fn read(udd: &Path) -> Noted {
    fs::read(udd.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write(udd: &Path, noted: &Noted) -> Result<()> {
    let path = udd.join(FILE);
    let tmp = udd.join(format!("{FILE}.tmp"));
    fs::write(&tmp, serde_json::to_vec(noted)?).with_context(|| format!("write {}", tmp.display()))?;
    fs::rename(&tmp, &path).with_context(|| format!("write {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn udd(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("shardx-keys-{tag}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn state(udd: &Path, key: &str) {
        fs::write(udd.join("Local State"), serde_json::to_vec(&serde_json::json!({ "os_crypt": { "encrypted_key": key }, "browser": { "x": 1 } })).unwrap()).unwrap();
    }

    fn key_in(udd: &Path) -> String {
        let v: Value = serde_json::from_slice(&fs::read(udd.join("Local State")).unwrap()).unwrap();
        v["os_crypt"]["encrypted_key"].as_str().unwrap().to_string()
    }

    /// Two accounts start the same profile in turn: each gets its own key back,
    /// where Chromium alone would make a new one every time.
    #[test]
    fn each_account_gets_back_the_key_it_can_open() {
        let d = udd("turns");
        let as_a = |k: &str| k.starts_with("A");
        let as_b = |k: &str| k.starts_with("B");

        state(&d, "A1");
        assert_eq!(settle_with(&d, as_a).unwrap(), Settled::Opens);

        // Account B: none noted opens for it. Chromium makes B1.
        assert_eq!(settle_with(&d, as_b).unwrap(), Settled::Lost);
        assert_eq!(key_in(&d), "A1", "left for Chromium to replace");
        state(&d, "B1");

        // A again: its own key goes back, and with it everything saved under it.
        assert_eq!(settle_with(&d, as_a).unwrap(), Settled::PutBack);
        assert_eq!(key_in(&d), "A1");
        let v: Value = serde_json::from_slice(&fs::read(d.join("Local State")).unwrap()).unwrap();
        assert_eq!(v["browser"]["x"], 1, "the rest of Local State stays");

        // And B finds B1 noted.
        assert_eq!(settle_with(&d, as_b).unwrap(), Settled::PutBack);
        assert_eq!(key_in(&d), "B1");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn no_browser_data_or_no_key_is_left_alone() {
        let d = udd("none");
        assert_eq!(settle_with(&d, |_| false).unwrap(), Settled::NoKey);
        fs::write(d.join("Local State"), b"{}").unwrap();
        assert_eq!(settle_with(&d, |_| false).unwrap(), Settled::NoKey);
        fs::write(d.join("Local State"), b"not json").unwrap();
        assert_eq!(settle_with(&d, |_| false).unwrap(), Settled::NoKey);
        assert_eq!(fs::read(d.join("Local State")).unwrap(), b"not json");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn the_newest_keys_are_kept_each_once() {
        let mut n = Noted::default();
        for k in ["k0", "k1", "k0", "k2", "k3", "k4", "k5", "k6", "k7", "k8"] {
            note(&mut n, k);
        }
        assert_eq!(n.keys, ["k0", "k2", "k3", "k4", "k5", "k6", "k7", "k8"]);
        assert_eq!(n.keys.len(), KEEP);
    }
}
