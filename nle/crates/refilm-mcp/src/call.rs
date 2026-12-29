//! Translate tool arguments into editor requests and replies into MCP content.
use anyhow::{anyhow, Context};
use refilm_core::{parse_timecode, Command, CommandOrigin, TimeUs};
use refilm_engine::ExportOptions;
use refilm_ipc::{
    default_socket_path, describe_edits, send_request, tool_definitions, IpcRequest,
    PlaybackAction, SheetRequest,
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const READ_FIRST: &str = "Read get_timeline_state first, then pass its id and revision";

fn text(data: &Value) -> Value {
    json!({"content":[{"type":"text","text":data.to_string()}]})
}
fn picture(caption: String, png: &Value) -> Value {
    json!({"content":[
        {"type":"text","text":caption},
        {"type":"image","data":png,"mimeType":"image/png"}
    ]})
}
fn required(args: &Value, name: &str) -> anyhow::Result<String> {
    args[name]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| anyhow!("Missing '{name}'"))
}
fn timecode(args: &Value, name: &str) -> anyhow::Result<Option<TimeUs>> {
    args[name]
        .as_str()
        .map(|s| parse_timecode(s).map_err(Into::into))
        .transpose()
}
fn parse<T: DeserializeOwned>(args: &Value) -> anyhow::Result<T> {
    serde_json::from_value(args.clone()).context("Invalid arguments")
}
fn guard(args: &Value) -> anyhow::Result<(Option<String>, Option<u64>)> {
    let project = args["project_id"]
        .as_str()
        .ok_or_else(|| anyhow!(READ_FIRST))?;
    let revision = args["revision"]
        .as_u64()
        .ok_or_else(|| anyhow!(READ_FIRST))?;
    Ok((Some(project.to_owned()), Some(revision)))
}

fn playback(args: &Value) -> anyhow::Result<PlaybackAction> {
    let at = timecode(args, "timecode")?;
    Ok(match required(args, "action")?.as_str() {
        "play" => PlaybackAction::Play { time_us: at },
        "pause" => PlaybackAction::Pause,
        "toggle" => PlaybackAction::Toggle,
        "seek" => PlaybackAction::Seek {
            time_us: at.ok_or_else(|| anyhow!("Give a timecode to seek to"))?,
        },
        "step" => PlaybackAction::Step {
            frames: args["frames"].as_i64().unwrap_or(1),
        },
        "shuttle" => PlaybackAction::Shuttle {
            rate: args["rate"]
                .as_f64()
                .ok_or_else(|| anyhow!("Give a shuttle rate"))?,
        },
        "loop" => PlaybackAction::Loop {
            enabled: args["enabled"].as_bool().unwrap_or(true),
        },
        other => anyhow::bail!("Unknown playback action '{other}'"),
    })
}

fn size(args: &Value, name: &str, fallback: u64) -> u32 {
    args[name].as_u64().unwrap_or(fallback).clamp(16, 1920) as u32
}

fn build(name: &str, args: &Value, client: &str) -> anyhow::Result<IpcRequest> {
    let origin = CommandOrigin::AiAgent;
    let client = client.to_owned();
    Ok(match name {
        "get_timeline_state" => IpcRequest::AgentState {
            client,
            query: parse(args)?,
        },
        "capture_viewport" => IpcRequest::RenderFrame {
            time_us: timecode(args, "timecode")?,
            width: size(args, "width", 640),
            height: size(args, "height", 360),
        },
        "capture_contact_sheet" => IpcRequest::ContactSheet(SheetRequest {
            from_us: timecode(args, "from")?,
            to_us: timecode(args, "to")?,
            ..parse(args)?
        }),
        "measure_frame" => IpcRequest::MeasureFrame {
            time_us: timecode(args, "timecode")?,
        },
        "get_history" => IpcRequest::AgentHistory {
            limit: args["limit"].as_u64().unwrap_or(30).clamp(1, 200) as usize,
        },
        "playback" => IpcRequest::Playback(playback(args)?),
        "set_view" => IpcRequest::View(parse(args)?),
        "dispatch_edit" => {
            let (project_id, revision) = guard(args)?;
            let command: Command = serde_json::from_value(args["command"].clone())
                .context("Invalid command. describe_edits lists the fields")?;
            IpcRequest::AgentEdit {
                client,
                project_id,
                command,
                revision,
            }
        }
        "set_clip_properties" => {
            let (project_id, revision) = guard(args)?;
            IpcRequest::AgentProperties {
                client,
                project_id,
                revision,
                patch: parse(args)?,
            }
        }
        "import_media" => {
            let (project_id, revision) = guard(args)?;
            IpcRequest::AgentImport {
                client,
                path: required(args, "path")?,
                project_id,
                revision,
                track_id: args["track_id"].as_str().map(str::to_owned),
                start_us: args["start_us"].as_i64(),
            }
        }
        "wait_for_review" => IpcRequest::AgentWait {
            id: args["id"].as_str().map(str::to_owned),
            timeout_ms: args["timeout_s"].as_u64().unwrap_or(45).clamp(1, 55) * 1000,
        },
        "create_checkpoint" => IpcRequest::CreateCheckpoint {
            name: required(args, "name")?,
        },
        "restore_checkpoint" => IpcRequest::RestoreCheckpoint {
            name: required(args, "name")?,
            origin,
        },
        "undo" => IpcRequest::Undo { origin },
        "redo" => IpcRequest::Redo { origin },
        "export_video" => {
            let mut options: ExportOptions = parse(args)?;
            options.crf = options.crf.min(51);
            IpcRequest::AgentExport {
                output_path: required(args, "output_path")?,
                options,
            }
        }
        "export_status" => IpcRequest::ExportStatus {
            job_id: args["job_id"].as_str().map(str::to_owned),
            cancel: args["cancel"].as_bool().unwrap_or(false),
        },
        other => anyhow::bail!("Unknown tool: {other}"),
    })
}

/// A misspelled argument would otherwise be ignored and give a misleading result.
fn check_names(tool: &str, args: &Value) -> anyhow::Result<()> {
    let tools = tool_definitions();
    let schema = tools
        .iter()
        .find(|t| t["name"] == tool)
        .and_then(|t| t["inputSchema"]["properties"].as_object());
    let (Some(known), Some(given)) = (schema, args.as_object()) else {
        return Ok(());
    };
    if let Some(extra) = given.keys().find(|k| !known.contains_key(*k)) {
        let names: Vec<_> = known.keys().map(String::as_str).collect();
        anyhow::bail!(
            "Unknown argument '{extra}'. {tool} accepts: {}",
            names.join(", ")
        );
    }
    Ok(())
}

pub async fn call_tool(name: &str, args: &Value, client: &str) -> anyhow::Result<Value> {
    check_names(name, args)?;
    // The edit reference is static, so it also works before the editor opens.
    if name == "describe_edits" {
        let names: Vec<String> = match &args["names"] {
            Value::Null => vec![],
            list => parse(list)?,
        };
        return Ok(text(&describe_edits(args["group"].as_str(), &names)?));
    }
    let request = IpcRequest::Agent {
        client: client.to_owned(),
        tool: name.to_owned(),
        request: Box::new(build(name, args, client)?),
    };
    let mut data = send_request(&default_socket_path(), &request).await?;
    Ok(match name {
        "capture_viewport" => picture(
            format!("Frame at {}us", data["time_us"]),
            &data["png_base64"],
        ),
        "capture_contact_sheet" => {
            let png = data["png_base64"].take();
            data.as_object_mut().map(|o| o.remove("png_base64"));
            picture(data.to_string(), &png)
        }
        _ => text(&data),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn misspelled_arguments_name_the_valid_ones() {
        let error = check_names("describe_edits", &json!({"name":"split_clip"})).unwrap_err();
        assert_eq!(
            error.to_string(),
            "Unknown argument 'name'. describe_edits accepts: group, names"
        );
        check_names("describe_edits", &json!({"names":["split_clip"]})).unwrap();
        check_names("undo", &Value::Null).unwrap();
        check_names("missing_tool", &json!({"x":1})).unwrap();
    }
}
