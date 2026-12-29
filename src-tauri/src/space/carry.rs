//! A portable launcher's profiles keep their cookies and saved passwords on
//! another computer (#168). Windows seals them with a key only the account and
//! computer that made it can open, so a profile carried to another one starts
//! signed out. Once its browser closes, a portable profile keeps a copy any
//! machine takes back, beside its browser data; before it starts somewhere its
//! key does not open, its cookie store is rebuilt from that copy and its
//! passwords sealed again with this machine's key, as a team session is when
//! it comes from another computer (pack.rs).
//!
//! The copy is not encrypted: whoever has the portable folder has the
//! accounts in it, as with any browser carried on a drive.

use std::fs;
use std::path::Path;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::local::cookies::{self, Cookie, SavedLogin};

/// Beside the browser data, never inside what the browser reads.
pub const FILE: &str = "ShardBrowser portable cookies.json";

#[derive(Serialize, Deserialize, Default)]
struct Carried {
    cookies: Vec<Cookie>,
    logins: Vec<SavedLogin>,
}

/// Whether profiles keep a copy: a portable launcher on Windows. Elsewhere the
/// key is the same on every machine, and the browser data moves as it is.
pub fn wanted() -> bool {
    cfg!(target_os = "windows") && crate::portable::root().is_some()
}

/// Once the browser at `udd` has closed: the copy written again. Returns how many cookies it holds.
pub fn keep(udd: &Path) -> Result<usize> {
    // Read where its key opens; elsewhere the copy from before stays as it is.
    if !cookies::key_is_ours(udd) {
        return Ok(0);
    }
    let carried = Carried { cookies: cookies::export(udd)?, logins: cookies::export_logins(udd)? };
    let n = carried.cookies.len();
    let path = udd.join(FILE);
    let tmp = udd.join(format!("{FILE}.tmp"));
    fs::write(&tmp, serde_json::to_vec(&carried)?).with_context(|| format!("write {}", tmp.display()))?;
    fs::rename(&tmp, &path).with_context(|| format!("write {}", path.display()))?;
    Ok(n)
}

/// What a start found: None when the data's key is this machine's, or it has no copy.
#[derive(Debug, PartialEq)]
pub struct Restored {
    pub cookies: usize,
    pub logins: usize,
}

/// Before the browser at `udd` starts: when its key is another machine's, its
/// cookies and passwords back from the copy, under a key of this machine's.
pub fn restore(udd: &Path) -> Result<Option<Restored>> {
    restore_when(udd, cookies::key_is_ours)
}

fn restore_when(udd: &Path, key_is_ours: impl Fn(&Path) -> bool) -> Result<Option<Restored>> {
    let path = udd.join(FILE);
    if !path.is_file() || key_is_ours(udd) {
        return Ok(None);
    }
    let carried: Carried = serde_json::from_slice(&fs::read(&path)?).with_context(|| format!("read {}", path.display()))?;
    // The old store is sealed with the key that does not open here: it goes, with the key.
    for rel in cookies::RAW_COOKIES {
        let f = udd.join(rel);
        if f.exists() {
            fs::remove_file(&f).with_context(|| format!("remove {}", f.display()))?;
        }
    }
    cookies::forget_key(udd)?;
    let n = if carried.cookies.is_empty() { 0 } else { cookies::import(udd, &carried.cookies)? };
    let logins = cookies::reseal_logins(udd, &carried.logins)?;
    Ok(Some(Restored { cookies: n, logins }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(name: &str) -> Cookie {
        serde_json::from_value(serde_json::json!({ "name": name, "value": "v", "domain": ".example.com" })).unwrap()
    }

    #[test]
    fn a_profile_whose_key_is_not_this_machines_gets_its_cookies_back_from_the_copy() {
        let root = crate::store::test_root("carry");
        let udd = root.path.join("udd");
        fs::create_dir_all(&udd).unwrap();
        cookies::import(&udd, &[cookie("sid"), cookie("pref")]).unwrap();
        assert_eq!(keep(&udd).unwrap(), 2);
        assert!(udd.join(FILE).is_file());

        // Its key opens here: nothing is touched.
        assert_eq!(restore_when(&udd, |_| true).unwrap(), None);

        // Carried to a computer where it does not: the old store goes, the copy comes back.
        fs::write(udd.join("Local State"), br#"{"os_crypt":{"encrypted_key":"RFBBUElmb3JlaWdu"},"browser":{"x":1}}"#).unwrap();
        let got = restore_when(&udd, |_| false).unwrap();
        assert_eq!(got, Some(Restored { cookies: 2, logins: 0 }));
        let mut names: Vec<String> = cookies::export(&udd).unwrap().into_iter().map(|c| c.name).collect();
        names.sort();
        assert_eq!(names, ["pref", "sid"]);
        let state = fs::read_to_string(udd.join("Local State")).unwrap();
        assert!(!state.contains("RFBBUElmb3JlaWdu"), "the other machine's key is dropped");
        assert!(state.contains("\"browser\""), "the rest of Local State stays");
    }

    #[test]
    fn no_copy_no_change() {
        let root = crate::store::test_root("carry-none");
        let udd = root.path.join("udd");
        fs::create_dir_all(&udd).unwrap();
        fs::write(udd.join("Local State"), b"{}").unwrap();
        assert_eq!(restore_when(&udd, |_| false).unwrap(), None);
        assert_eq!(fs::read(udd.join("Local State")).unwrap(), b"{}");
    }
}
