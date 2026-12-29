//! #253: tells an address of the operator's own how an automation run went.
//!
//! One POST of JSON per run that ended, and per scheduled run that was skipped,
//! missed or refused: a run nobody watched is otherwise found out only by
//! opening the launcher. The address is a setting of this computer's, never a
//! project's, so a team's project does not carry someone's token along.

use serde::Serialize;
use std::time::Duration;

/// A profile's part in a run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProfileResult {
    pub id: String,
    pub name: String,
    /// done | failed | stopped | starting | running
    pub status: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// What the address is sent. `text` is the same in one line, for chat services
/// that show a `text` field as it is (Slack, Mattermost).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunEvent {
    /// Always "automation.run"; "automation.test" for the settings' test.
    pub event: &'static str,
    pub project_id: String,
    pub project_name: String,
    /// "manual" (Run, the local API) or "schedule".
    pub trigger: &'static str,
    /// finished | failed | stopped | skipped | missed | refused | test
    pub result: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// Unix seconds the scheduled run was due; none for a run started by hand.
    pub due: Option<u64>,
    /// Unix seconds the run started; none for one that never did.
    pub started_at: Option<u64>,
    /// Unix seconds it ended, or the timer gave up on it.
    pub ended_at: u64,
    pub profiles: Vec<ProfileResult>,
    /// The profiles of `profiles` that failed, for a receiver that only wants those.
    pub failed: Vec<ProfileResult>,
    pub text: String,
}

impl RunEvent {
    /// A run that ended; `profiles` as its workers left them.
    pub fn ended(project_id: &str, project_name: &str, trigger: &'static str, result: &str, started_at: u64, due: Option<u64>, profiles: Vec<ProfileResult>) -> Self {
        Self::new(project_id, project_name, trigger, result, "", due, Some(started_at), profiles)
    }

    /// A scheduled run that never started: skipped, missed or refused, and why.
    pub fn not_started(project_id: &str, project_name: &str, result: &str, note: &str, due: u64) -> Self {
        Self::new(project_id, project_name, "schedule", result, note, Some(due), None, Vec::new())
    }

    #[allow(clippy::too_many_arguments)]
    fn new(project_id: &str, project_name: &str, trigger: &'static str, result: &str, note: &str, due: Option<u64>, started_at: Option<u64>, profiles: Vec<ProfileResult>) -> Self {
        let failed: Vec<ProfileResult> = profiles.iter().filter(|p| p.status == "failed").cloned().collect();
        let mut ev = Self {
            event: "automation.run",
            project_id: project_id.into(),
            project_name: project_name.into(),
            trigger,
            result: result.into(),
            note: note.into(),
            due,
            started_at,
            ended_at: unix_now(),
            profiles,
            failed,
            text: String::new(),
        };
        ev.text = summary(&ev);
        ev
    }
}

/// The run in one line: “Daily check” failed on schedule: 2 of 12 profiles failed (Shop 3, Shop 7).
pub fn summary(ev: &RunEvent) -> String {
    let how = if ev.trigger == "schedule" { " on schedule" } else { "" };
    let mut line = format!("“{}” {}{how}", ev.project_name, ev.result);
    if !ev.profiles.is_empty() {
        let n = ev.profiles.len();
        let of = if n == 1 { "profile" } else { "profiles" };
        if ev.failed.is_empty() {
            line.push_str(&format!(": {n} {of}"));
        } else {
            let names: Vec<&str> = ev.failed.iter().take(5).map(|p| if p.name.is_empty() { p.id.as_str() } else { p.name.as_str() }).collect();
            let more = if ev.failed.len() > names.len() { ", …" } else { "" };
            line.push_str(&format!(": {} of {n} {of} failed ({}{more})", ev.failed.len(), names.join(", ")));
        }
    }
    if !ev.note.is_empty() {
        line.push_str(&format!(" — {}", ev.note));
    }
    line
}

/// Whether the settings send this result: all of them, or only a run that did not finish.
pub fn wanted(result: &str, failures_only: bool) -> bool {
    !failures_only || result != "finished"
}

/// The address the settings give, when it is one: http or https, with a host.
pub fn address(raw: Option<&str>) -> Option<url::Url> {
    let raw = raw?.trim();
    let url = url::Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(|h| !h.is_empty())).then_some(url)
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

const TIMEOUT: Duration = Duration::from_secs(10);

/// POSTs `ev` to `url`, once more after a short wait when the address could not
/// be reached or answered 5xx. The error says what the address did.
pub async fn post(url: &url::Url, ev: &RunEvent) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("shardx-launcher/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut last = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        match client.post(url.clone()).json(ev).send().await {
            Ok(r) if r.status().is_success() => return Ok(()),
            Ok(r) if r.status().is_server_error() => last = format!("the address answered {}", r.status()),
            Ok(r) => return Err(format!("the address answered {}", r.status())),
            Err(e) => last = format!("the address could not be reached: {e}"),
        }
    }
    Err(last)
}

/// Sends `ev` in the background when the settings name an address and want this
/// result; a failure goes to `log`, the run's own log when there is one.
pub fn send(ev: RunEvent, log: impl FnOnce(String) + Send + 'static) {
    let Ok(s) = crate::settings::load() else { return };
    let Some(url) = address(s.run_webhook_url.as_deref()) else { return };
    if !wanted(&ev.result, s.run_webhook_failures_only) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(why) = post(&url, &ev).await {
            eprintln!("[launcher] run webhook for \"{}\": {why}", ev.project_name);
            log(format!("the run's webhook was not delivered: {why}"));
        }
    });
}

/// Settings → "Send a test": the address as typed, before it is saved.
#[tauri::command]
pub async fn run_webhook_test(url: String) -> Result<(), String> {
    let Some(url) = address(Some(&url)) else {
        return Err("not an http or https address".into());
    };
    let mut ev = RunEvent::new("test", "ShardBrowser test", "manual", "test", "sent from Settings", None, None, Vec::new());
    ev.event = "automation.test";
    post(&url, &ev).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(id: &str, name: &str, status: &str) -> ProfileResult {
        ProfileResult { id: id.into(), name: name.into(), status: status.into(), note: String::new() }
    }

    #[test]
    fn an_ended_run_names_its_failed_profiles() {
        let ev = RunEvent::ended("pr1", "Daily check", "schedule", "failed", 100, Some(90), vec![p("a", "Shop 1", "done"), p("b", "Shop 2", "failed"), p("c", "", "failed")]);
        assert_eq!(ev.failed, vec![p("b", "Shop 2", "failed"), p("c", "", "failed")]);
        assert_eq!(ev.text, "“Daily check” failed on schedule: 2 of 3 profiles failed (Shop 2, c)");
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["event"], "automation.run");
        assert_eq!(json["result"], "failed");
        assert_eq!(json["due"], 90);
        assert_eq!(json["started_at"], 100);
        assert_eq!(json["failed"][0]["id"], "b");
        assert!(json.get("note").is_none(), "an empty note is left out");

        let ok = RunEvent::ended("pr1", "Daily check", "manual", "finished", 100, None, vec![p("a", "Shop 1", "done")]);
        assert_eq!(ok.text, "“Daily check” finished: 1 profile");
        assert_eq!(serde_json::to_value(&ok).unwrap()["due"], serde_json::Value::Null);
    }

    #[test]
    fn a_run_that_never_started_says_why() {
        let ev = RunEvent::not_started("pr1", "Daily check", "skipped", "the previous run was still going", 90);
        assert_eq!((ev.trigger, ev.started_at, ev.due), ("schedule", None, Some(90)));
        assert_eq!(ev.text, "“Daily check” skipped on schedule — the previous run was still going");
    }

    #[test]
    fn a_long_list_of_failures_is_cut_in_the_line_but_not_in_the_list() {
        let all: Vec<ProfileResult> = (0..8).map(|i| p(&format!("id{i}"), &format!("P{i}"), "failed")).collect();
        let ev = RunEvent::ended("x", "Many", "manual", "failed", 1, None, all);
        assert_eq!(ev.failed.len(), 8);
        assert!(ev.text.ends_with("8 of 8 profiles failed (P0, P1, P2, P3, P4, …)"), "{}", ev.text);
    }

    #[test]
    fn failures_only_leaves_out_a_run_that_finished() {
        assert!(wanted("finished", false));
        assert!(!wanted("finished", true));
        for r in ["failed", "stopped", "skipped", "missed", "refused"] {
            assert!(wanted(r, true), "{r}");
        }
    }

    #[test]
    fn only_an_http_address_with_a_host_is_used() {
        assert!(address(Some("https://hooks.example.com/x?k=1")).is_some());
        assert!(address(Some("  http://127.0.0.1:8080/hook ")).is_some());
        for bad in [None, Some(""), Some("hooks.example.com"), Some("ftp://x/y"), Some("file:///etc/passwd"), Some("https://")] {
            assert!(address(bad).is_none(), "{bad:?}");
        }
    }

    /// The whole way: a run's event reaches a listener as JSON, and an answer
    /// that is not 2xx comes back as the reason.
    #[tokio::test]
    async fn post_delivers_the_json_and_reports_a_refusal() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut bodies = Vec::new();
            for status in ["204 No Content", "404 Not Found"] {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 16384];
                let mut got = Vec::new();
                loop {
                    let n = sock.read(&mut buf).await.unwrap();
                    got.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&got).to_string();
                    if let Some(head_end) = text.find("\r\n\r\n") {
                        let len: usize = text[..head_end]
                            .lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
                            .unwrap_or(0);
                        if got.len() >= head_end + 4 + len {
                            bodies.push(text[head_end + 4..].to_string());
                            break;
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                sock.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
            }
            bodies
        });
        let url = url::Url::parse(&format!("http://127.0.0.1:{port}/hook")).unwrap();
        let ev = RunEvent::not_started("pr1", "Daily check", "missed", "", 90);
        assert_eq!(post(&url, &ev).await, Ok(()));
        assert_eq!(post(&url, &ev).await, Err("the address answered 404 Not Found".into()));
        let bodies = server.await.unwrap();
        let sent: serde_json::Value = serde_json::from_str(&bodies[0]).unwrap();
        assert_eq!(sent["project_name"], "Daily check");
        assert_eq!(sent["result"], "missed");
    }
}
