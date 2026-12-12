use crate::{bridge, AppState};
use base64::Engine;
use refilm_core::{new_id, Command};
use refilm_engine::probe_media;
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tauri::{AppHandle, Manager, State};
use tokio::{io::AsyncWriteExt, process::Command as Process};

pub(super) fn binary(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let extra = std::env::var_os("HOME").map(|s| PathBuf::from(s).join(".local/bin"));
    std::env::split_paths(&path)
        .chain(extra)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(name))
        .find(|p| p.is_file())
}

pub(super) fn choices() -> Value {
    serde_json::from_str(include_str!("../planners.json")).expect("Invalid planner allowlist")
}

fn planner_args(
    provider: &str,
    instance: &str,
    model: &str,
) -> Result<(&'static str, Vec<String>), String> {
    let (bin, args) = match provider {
        "T3 Code" => {
            if !choices().as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|v| v["instance"] == instance && v["model"] == model)
            }) {
                return Err(
                    "Select an approved T3 provider and model. No request was made.".into(),
                );
            }
            (
                "t3",
                vec![
                    "thread",
                    "start",
                    "--provider",
                    instance,
                    "--model",
                    model,
                    "--title",
                    "ReFilm shot list",
                    "--wait",
                    "--json",
                    ".",
                    "-",
                ],
            )
        }
        "Codex" => (
            "codex",
            vec![
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--sandbox",
                "read-only",
                "--skip-git-repo-check",
                "--color",
                "never",
                "-",
            ],
        ),
        _ => return Err("Choose a supported planner.".into()),
    };
    Ok((bin, args.into_iter().map(str::to_owned).collect()))
}

fn reply(json: &Value) -> Option<String> {
    match json {
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        Value::Object(map) if map.contains_key("shots") => Some(json.to_string()),
        Value::Object(map) => [
            "reply",
            "assistantMessage",
            "assistantText",
            "response",
            "output",
            "result",
            "text",
            "message",
            "content",
        ]
        .iter()
        .find_map(|k| map.get(*k).and_then(reply)),
        Value::Array(items) => items.iter().rev().find_map(reply),
        _ => None,
    }
}

async fn run_planner(
    prompt: String,
    provider: &str,
    instance: &str,
    model: &str,
) -> Result<String, String> {
    if prompt.len() > 40_000 || prompt.trim().is_empty() {
        return Err("Provide a shorter, nonempty editing brief.".into());
    }
    let (bin, args) = planner_args(provider, instance, model)?;
    let path = binary(bin)
        .ok_or_else(|| format!("Install {bin} and sign in before asking for an edit."))?;
    let cwd = if bin == "t3" {
        bridge::workspace()
    } else {
        let dir = std::env::temp_dir().join(new_id("refilm-planner"));
        tokio::fs::create_dir(&dir)
            .await
            .map_err(|e| e.to_string())?;
        dir
    };
    let run = async {
        let mut child = Process::new(path)
            .args(args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut stdin = child.stdin.take().ok_or("Could not open planner input")?;
        stdin
            .write_all(prompt.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        drop(stdin);
        let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("{provider} did not return a plan. Check the selected account and model in {provider}. No alternate provider was tried."));
        }
        let raw =
            String::from_utf8(out.stdout).map_err(|_| "The planner returned unreadable text.")?;
        let result = if bin == "t3" {
            let json: Value = serde_json::from_str(raw.trim()).map_err(|_| {
                "T3 returned an unreadable result. Open the thread and copy the JSON reply."
            })?;
            reply(&json).ok_or("T3 returned no shot list. Check the thread in T3 Code.")?
        } else {
            raw.trim().to_owned()
        };
        if result.len() > 64_000 {
            return Err("The generated shot list was too large.".to_owned());
        }
        Ok(result)
    };
    let output = tokio::time::timeout(Duration::from_secs(180), run).await;
    if bin == "codex" {
        let _ = tokio::fs::remove_dir(cwd).await;
    }
    output.map_err(|_| {
        "Planner timed out. Check the original thread before trying again.".to_string()
    })?
}

#[tauri::command]
pub(super) async fn plan_edit(
    prompt: String,
    provider: String,
    instance: String,
    model: String,
) -> Result<String, String> {
    run_planner(prompt, &provider, &instance, &model).await
}

fn video_bytes(json: Value) -> Result<Vec<u8>, String> {
    let data = json["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["type"] == "model_output")
        .flat_map(|s| s["content"].as_array().into_iter().flatten())
        .filter(|c| c["type"] == "video" && c["mime_type"] == "video/mp4")
        .find_map(|c| c["data"].as_str())
        .ok_or("No MP4 was returned. Check the generation request in Google AI Studio.")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "Invalid video data")?;
    if bytes.get(4..8) != Some(b"ftyp") {
        return Err("Expected an MP4 file.".into());
    }
    Ok(bytes)
}
/// This API is independent of any desktop subscription. Never expose its key to the webview.
async fn generate(prompt: &str, portrait: bool) -> Result<Vec<u8>, String> {
    let key = std::env::var("GEMINI_API_KEY")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or("Start ReFilm with your Google API key to enable generation.")?;
    let body = json!({"model":"gemini-omni-1.2-flash","input":prompt,"response_format":{
        "type":"video","aspect_ratio":if portrait{"9:16"}else{"16:9"},"resolution":"720p"
    }});
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(540))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start video generation")?;
    let response = client
        .post("https://generativelanguage.googleapis.com/v1beta/interactions")
        .header("x-goog-api-key", key)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Could not finish the request. Check Google AI Studio before resubmitting.")?;
    if !response.status().is_success() {
        return Err(format!("Google video generation returned HTTP {}. Check API access, billing, and available quota.",response.status().as_u16()));
    }
    video_bytes(
        response
            .json()
            .await
            .map_err(|_| "No video response received.")?,
    )
}

#[tauri::command]
pub(super) async fn generate_video(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
    project_id: String,
    revision: u64,
) -> Result<Value, String> {
    if prompt.trim().is_empty() || prompt.chars().count() > 1600 {
        return Err("Enter a shot description up to 1,600 characters.".into());
    }
    let portrait = {
        let store = state.session.store.lock().map_err(|e| e.to_string())?;
        let p = store.project();
        if p.id != project_id || p.revision != revision || store.review.pending.is_some() {
            return Err("Review the current cut before generating footage.".into());
        }
        p.settings.height > p.settings.width
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("Generated");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.mp4", new_id("shot")));
    let bytes = generate(prompt.trim(), portrait).await?;
    tokio::fs::write(&path, bytes)
        .await
        .map_err(|e| e.to_string())?;
    let probe = path.clone();
    let asset = tokio::task::spawn_blocking(move || probe_media(probe))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    state
        .session
        .submit_for_project(
            Command::Batch {
                label: "Import generated shot".into(),
                commands: vec![Command::ImportMedia { asset }],
            },
            "Gemini Omni".into(),
            Some(revision),
            Some(&project_id),
        )
        .map_err(|_| {
            format!(
                "Timeline changed. Generated video saved to {}. Import it when ready.",
                path.display()
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_provider_and_model_only() {
        for (instance, model) in [
            ("", ""),
            ("antigravity_2", "gemini-4-hydrogen"),
            ("antigravity", "auto"),
            ("antigravity", "claude"),
        ] {
            assert!(planner_args("T3 Code", instance, model).is_err());
        }
        let (name, args) = planner_args("T3 Code", "antigravity", "gemini-4-hydrogen").unwrap();
        assert_eq!(name, "t3");
        assert_eq!(
            &args[2..6],
            &["--provider", "antigravity", "--model", "gemini-4-hydrogen"]
        );
        assert_eq!(args.last().unwrap(), "-");
    }
    #[test]
    fn extracts_verified_video_content_only() {
        let data = base64::engine::general_purpose::STANDARD.encode(b"0000ftypisom");
        let part = json!({"type":"video","mime_type":"video/mp4","data":data});
        assert!(video_bytes(json!({"steps":[{"type":"user_input","content":[part]}]})).is_err());
        let video =
            video_bytes(json!({"steps":[{"type":"model_output","content":[part]}]})).unwrap();
        assert_eq!(video, b"0000ftypisom");
    }
    #[test]
    fn unwraps_only_the_response() {
        let r = reply(&json!({"id":"unused","reply":{"text":"{\"shots\":[]}"}}));
        assert_eq!(r.as_deref(), Some("{\"shots\":[]}"));
    }
}
