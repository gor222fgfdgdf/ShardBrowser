//! #252: which profiles a run goes over, and what each brings along.
//!
//! A project's run used to start threads with no profile, the graph picking one
//! with a profile block. A target names the profiles up front instead: a
//! folder, a tag, a list, or a table with a `profile` column whose other
//! columns become each profile's `{{variables}}`. Every profile is then one
//! worker, bound to it from the start, and the project's threads say how many
//! go at once.

use crate::space::profile::ProfileMeta;
use crate::space::tags::TagState;
use anyhow::{anyhow, bail, Result};
use std::collections::{BTreeMap, HashSet};

pub use crate::space::automation::RunTarget;

/// One profile of a run, and the variables its row gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub vars: BTreeMap<String, String>,
}

/// A table the operator pasted or saved: the first row names the columns.
/// Commas, or tabs or semicolons when the header holds those and no comma;
/// quotes as spreadsheets write them. Blank lines are skipped.
pub fn parse_table(text: &str) -> Result<Vec<BTreeMap<String, String>>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let header_line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let sep = if header_line.contains('\t') {
        '\t'
    } else if header_line.contains(';') && !header_line.contains(',') {
        ';'
    } else {
        ','
    };
    let mut records = split_records(text, sep)?;
    records.retain(|r| r.iter().any(|c| !c.trim().is_empty()));
    let Some(header) = records.first().cloned() else { return Ok(Vec::new()) };
    let header: Vec<String> = header.iter().map(|h| h.trim().to_string()).collect();
    let mut seen = HashSet::new();
    for h in &header {
        if h.is_empty() {
            bail!("a column of the table has no name");
        }
        if !h.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
            bail!("column \"{h}\": a variable name may only use English letters, digits, _ and .");
        }
        if !seen.insert(h.to_ascii_lowercase()) {
            bail!("the table has two columns named \"{h}\"");
        }
    }
    if !header.iter().any(|h| h.eq_ignore_ascii_case("profile")) {
        bail!("the table needs a \"profile\" column: a profile's id or name on each row");
    }
    let mut rows = Vec::new();
    for (n, rec) in records.iter().enumerate().skip(1) {
        if rec.len() > header.len() {
            bail!("row {} has {} cells, the header {}", n + 1, rec.len(), header.len());
        }
        let row: BTreeMap<String, String> =
            header.iter().enumerate().map(|(i, h)| (h.clone(), rec.get(i).map(|c| c.trim().to_string()).unwrap_or_default())).collect();
        rows.push(row);
    }
    Ok(rows)
}

/// Records and their cells, quotes resolved: `"a, b"` is one cell, `""` a quote.
fn split_records(text: &str, sep: char) -> Result<Vec<Vec<String>>> {
    let mut out = Vec::new();
    let mut rec = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    cell.push('"');
                }
                '"' => quoted = false,
                _ => cell.push(c),
            }
            continue;
        }
        match c {
            '"' if cell.trim().is_empty() => {
                cell.clear();
                quoted = true;
            }
            c if c == sep => rec.push(std::mem::take(&mut cell)),
            '\r' => {}
            '\n' => {
                rec.push(std::mem::take(&mut cell));
                out.push(std::mem::take(&mut rec));
            }
            _ => cell.push(c),
        }
    }
    if quoted {
        bail!("a quote in the table is never closed");
    }
    if !cell.is_empty() || !rec.is_empty() {
        rec.push(cell);
        out.push(rec);
    }
    Ok(out)
}

/// The profile a row or a list names: its id, or a name no other profile has.
fn find<'a>(profiles: &'a [ProfileMeta], key: &str) -> Result<&'a ProfileMeta> {
    let key = key.trim();
    if let Some(p) = profiles.iter().find(|p| p.id == key) {
        return Ok(p);
    }
    let named: Vec<&ProfileMeta> = profiles.iter().filter(|p| p.name.trim() == key).collect();
    match named.as_slice() {
        [one] => Ok(one),
        [] => Err(anyhow!("no profile is called \"{key}\"")),
        _ => Err(anyhow!("{} profiles are called \"{key}\": name it by its id", named.len())),
    }
}

/// The tag a target names: its id, or its name, case aside.
fn tag_id<'a>(tags: &'a TagState, key: &str) -> Result<&'a str> {
    let key = key.trim();
    tags.tags
        .iter()
        .find(|t| t.id == key)
        .or_else(|| tags.tags.iter().find(|t| t.name.trim().eq_ignore_ascii_case(key)))
        .map(|t| t.id.as_str())
        .ok_or_else(|| anyhow!("no tag is called \"{key}\""))
}

/// The profiles `target` names, each once, in this order: the table's rows,
/// the list, the folder's profiles, the tag's. A profile in the table keeps its
/// row's cells as variables, with `profile_id` and `profile_name` beside them.
/// Temporary profiles are never listed, so never a target.
pub fn resolve(target: &RunTarget, profiles: &[ProfileMeta], tags: &TagState) -> Result<Vec<Target>> {
    let mut out: Vec<Target> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add = |p: &ProfileMeta, vars: BTreeMap<String, String>| {
        if seen.insert(p.id.clone()) {
            out.push(Target { id: p.id.clone(), name: p.name.clone(), vars });
        }
    };
    if !target.data.trim().is_empty() {
        let mut rowed: HashSet<String> = HashSet::new();
        for row in parse_table(&target.data)? {
            let key = row.iter().find(|(k, _)| k.eq_ignore_ascii_case("profile")).map(|(_, v)| v.clone()).unwrap_or_default();
            if key.is_empty() {
                bail!("a row of the table names no profile");
            }
            let p = find(profiles, &key)?;
            if !rowed.insert(p.id.clone()) {
                bail!("the table has two rows for \"{}\"", p.name);
            }
            add(p, row.into_iter().filter(|(k, _)| !k.eq_ignore_ascii_case("profile")).collect());
        }
    }
    for key in target.profiles.iter().filter(|k| !k.trim().is_empty()) {
        add(find(profiles, key)?, BTreeMap::new());
    }
    if !target.folder.trim().is_empty() {
        let folder = target.folder.trim();
        let mut any = false;
        for p in profiles.iter().filter(|p| p.folder == folder) {
            add(p, BTreeMap::new());
            any = true;
        }
        if !any {
            bail!("the folder \"{folder}\" has no profiles");
        }
    }
    if !target.tag.trim().is_empty() {
        let id = tag_id(tags, &target.tag)?;
        let tagged = |p: &ProfileMeta| {
            p.tags.as_ref().is_some_and(|t| t.iter().any(|x| x == id))
                || tags.by_profile.get(&p.id).is_some_and(|t| t.iter().any(|x| x == id))
        };
        let mut any = false;
        for p in profiles.iter().filter(|p| tagged(p)) {
            add(p, BTreeMap::new());
            any = true;
        }
        if !any {
            bail!("no profile has the tag \"{}\"", target.tag.trim());
        }
    }
    for t in &mut out {
        t.vars.insert("profile_id".into(), t.id.clone());
        t.vars.insert("profile_name".into(), t.name.clone());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::space::tags::Tag;

    fn profile(id: &str, name: &str, folder: &str) -> ProfileMeta {
        let mut p: ProfileMeta = serde_json::from_value(serde_json::json!({
            "id": id, "name": name, "notes": "", "proxy_id": null, "last_launched_at": null,
            "created_at": null, "pinned": false, "folder": folder
        }))
        .unwrap();
        p.folder = folder.into();
        p
    }

    fn all() -> (Vec<ProfileMeta>, TagState) {
        let profiles = vec![profile("p1", "Shop 1", "Shops"), profile("p2", "Shop 2", "Shops"), profile("p3", "Mail", ""), profile("p4", "Twin", ""), profile("p5", "Twin", "")];
        let tags = TagState {
            tags: vec![Tag { id: "t1".into(), name: "Warm".into(), color: "blue".into() }],
            by_profile: [("p3".to_string(), vec!["t1".to_string()]), ("p2".to_string(), vec!["t1".to_string()])].into_iter().collect(),
        };
        (profiles, tags)
    }

    fn ids(t: &[Target]) -> Vec<&str> {
        t.iter().map(|t| t.id.as_str()).collect()
    }

    #[test]
    fn a_folder_or_a_tag_is_every_profile_in_it_once() {
        let (profiles, tags) = all();
        let folder = RunTarget { folder: "Shops".into(), ..Default::default() };
        assert_eq!(ids(&resolve(&folder, &profiles, &tags).unwrap()), ["p1", "p2"]);
        let tag = RunTarget { tag: "warm".into(), ..Default::default() };
        assert_eq!(ids(&resolve(&tag, &profiles, &tags).unwrap()), ["p2", "p3"]);
        let both = RunTarget { folder: "Shops".into(), tag: "t1".into(), ..Default::default() };
        assert_eq!(ids(&resolve(&both, &profiles, &tags).unwrap()), ["p1", "p2", "p3"]);
        let t = &resolve(&folder, &profiles, &tags).unwrap()[0];
        assert_eq!(t.vars.get("profile_name").map(String::as_str), Some("Shop 1"));
        assert_eq!(t.vars.get("profile_id").map(String::as_str), Some("p1"));
    }

    #[test]
    fn a_target_that_names_nothing_says_so() {
        let (profiles, tags) = all();
        let err = |t: RunTarget| resolve(&t, &profiles, &tags).unwrap_err().to_string();
        assert_eq!(err(RunTarget { folder: "Nope".into(), ..Default::default() }), "the folder \"Nope\" has no profiles");
        assert_eq!(err(RunTarget { tag: "Cold".into(), ..Default::default() }), "no tag is called \"Cold\"");
        assert_eq!(err(RunTarget { profiles: vec!["Ghost".into()], ..Default::default() }), "no profile is called \"Ghost\"");
        assert_eq!(err(RunTarget { profiles: vec!["Twin".into()], ..Default::default() }), "2 profiles are called \"Twin\": name it by its id");
        assert!(resolve(&RunTarget::default(), &profiles, &tags).unwrap().is_empty());
    }

    #[test]
    fn a_table_gives_each_profile_its_row_as_variables() {
        let (profiles, tags) = all();
        let data = "profile,email,note\nShop 2,a@example.com,\"first, then\"\np4,\"b\"\"q\"\"@example.com\",\n";
        let t = resolve(&RunTarget { data: data.into(), folder: "Shops".into(), ..Default::default() }, &profiles, &tags).unwrap();
        // The table's rows first, then the folder's profiles not in it.
        assert_eq!(ids(&t), ["p2", "p4", "p1"]);
        assert_eq!(t[0].vars.get("email").map(String::as_str), Some("a@example.com"));
        assert_eq!(t[0].vars.get("note").map(String::as_str), Some("first, then"));
        assert!(!t[0].vars.contains_key("profile"), "the profile column is the target, not a variable");
        assert_eq!(t[1].vars.get("email").map(String::as_str), Some("b\"q\"@example.com"));
        assert_eq!(t[2].vars.keys().collect::<Vec<_>>(), ["profile_id", "profile_name"]);
    }

    #[test]
    fn a_table_from_a_spreadsheet_reads_by_its_own_separator() {
        assert_eq!(parse_table("\u{feff}profile\tcity\r\np1\tOslo\r\n\r\n").unwrap()[0].get("city").map(String::as_str), Some("Oslo"));
        assert_eq!(parse_table("profile;city\np1;Bergen").unwrap()[0].get("city").map(String::as_str), Some("Bergen"));
        // A short row leaves its last cells empty.
        assert_eq!(parse_table("profile,a,b\np1,x").unwrap()[0].get("b").map(String::as_str), Some(""));
    }

    #[test]
    fn a_table_that_cannot_be_used_says_why() {
        let bad = |s: &str| parse_table(s).unwrap_err().to_string();
        assert_eq!(bad("email\nx"), "the table needs a \"profile\" column: a profile's id or name on each row");
        assert_eq!(bad("profile,e mail\np1,x"), "column \"e mail\": a variable name may only use English letters, digits, _ and .");
        assert_eq!(bad("profile,a,A\np1,x,y"), "the table has two columns named \"A\"");
        assert_eq!(bad("profile,a\np1,x,y"), "row 2 has 3 cells, the header 2");
        assert_eq!(bad("profile,a\np1,\"x"), "a quote in the table is never closed");
        let (profiles, tags) = all();
        let twice = RunTarget { data: "profile\np1\nShop 1".into(), ..Default::default() };
        assert_eq!(resolve(&twice, &profiles, &tags).unwrap_err().to_string(), "the table has two rows for \"Shop 1\"");
    }
}
