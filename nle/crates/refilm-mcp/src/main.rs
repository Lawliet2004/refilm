use refilm_core::{parse_timecode, Command, CommandOrigin};
use refilm_engine::ExportOptions;
use refilm_ipc::{default_socket_path, send_request, IpcRequest};
use serde_json::{json, Value};
use tokio::io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader};

fn tool_definitions() -> Value {
    json!([
        {
            "name": "get_timeline_state",
            "description": "Inspect the live ReFilm NLE timeline: project settings, imported media assets, tracks, clips, keyframes, markers, playhead position, and current selection.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "capture_viewport",
            "description": "Render and visually inspect the exact GPU-composited frame at a given timecode (or the current playhead). Returns a PNG image so you can verify framing, cuts, color grading, and overlays.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timecode": { "type": "string", "description": "Optional timecode (e.g. '4.5s', '00:00:12.500'). Defaults to current playhead." },
                    "width": { "type": "integer", "default": 960 },
                    "height": { "type": "integer", "default": 540 }
                }
            }
        },
        {
            "name": "import_media",
            "description": "Probe and import a local video, audio, or image file into the live ReFilm Media Bin.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute path to the media file." }
                },
                "required": ["path"]
            }
        },
        {
            "name": "dispatch_edit",
            "description": "Execute any atomic timeline edit command on the live ReFilm Command Bus (add_clip, split_clip, move_clip, trim_clip, remove_clip, set_clip_speed, update_transform, update_color, update_audio, set_keyframe, add_marker, set_playhead, set_selection, batch). All edits appear live in the GUI and are undoable.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "object",
                        "description": "Tagged Command JSON object with a 'type' field (e.g. {\"type\":\"split_clip\",\"clip_id\":\"...\",\"at_timeline_us\":4000000})."
                    }
                },
                "required": ["command"]
            }
        },
        {
            "name": "create_checkpoint",
            "description": "Save a named timeline snapshot before a multi-step AI edit so the user or agent can revert cleanly.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" }
                },
                "required": ["name"]
            }
        },
        {
            "name": "restore_checkpoint",
            "description": "Restore a previously saved named checkpoint.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" }
                },
                "required": ["name"]
            }
        },
        {
            "name": "undo",
            "description": "Undo the last edit on the live timeline.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "redo",
            "description": "Redo the last undone edit on the live timeline.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "export_video",
            "description": "Render and export the current timeline to an MP4 file.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "output_path": { "type": "string" },
                    "crf": { "type": "integer", "default": 18 },
                    "preset": { "type": "string", "default": "fast" }
                },
                "required": ["output_path"]
            }
        }
    ])
}

async fn call_tool(name: &str, args: &Value) -> anyhow::Result<Value> {
    let sock = default_socket_path();
    match name {
        "get_timeline_state" => {
            let data = send_request(&sock, &IpcRequest::GetProject).await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "capture_viewport" => {
            let time_us = match args.get("timecode").and_then(|v| v.as_str()) {
                Some(tc) => Some(parse_timecode(tc)?),
                None => None,
            };
            let width = args.get("width").and_then(|v| v.as_u64()).unwrap_or(960) as u32;
            let height = args.get("height").and_then(|v| v.as_u64()).unwrap_or(540) as u32;
            let data = send_request(
                &sock,
                &IpcRequest::RenderFrame {
                    time_us,
                    width,
                    height,
                },
            )
            .await?;
            let b64 = data["png_base64"].as_str().unwrap_or_default();
            let t_us = data["time_us"].as_i64().unwrap_or(0);
            Ok(json!({
                "content": [
                    { "type": "text", "text": format!("Captured viewport frame at {}us ({width}x{height})", t_us) },
                    { "type": "image", "data": b64, "mimeType": "image/png" }
                ]
            }))
        }
        "import_media" => {
            let path = args["path"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("missing 'path'"))?
                .to_string();
            let data = send_request(
                &sock,
                &IpcRequest::ImportFile {
                    path,
                    origin: CommandOrigin::AiAgent,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "dispatch_edit" => {
            let cmd: Command = serde_json::from_value(args["command"].clone())?;
            let data = send_request(
                &sock,
                &IpcRequest::Dispatch {
                    command: cmd,
                    origin: CommandOrigin::AiAgent,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "create_checkpoint" => {
            let cp = args["name"].as_str().unwrap_or("ai_checkpoint").to_string();
            let data = send_request(&sock, &IpcRequest::CreateCheckpoint { name: cp }).await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "restore_checkpoint" => {
            let cp = args["name"].as_str().unwrap_or("ai_checkpoint").to_string();
            let data = send_request(
                &sock,
                &IpcRequest::RestoreCheckpoint {
                    name: cp,
                    origin: CommandOrigin::AiAgent,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "undo" => {
            let data = send_request(&sock, &IpcRequest::Undo { origin: CommandOrigin::AiAgent }).await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "redo" => {
            let data = send_request(&sock, &IpcRequest::Redo { origin: CommandOrigin::AiAgent }).await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        "export_video" => {
            let output_path = args["output_path"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("missing 'output_path'"))?
                .to_string();
            let crf = args.get("crf").and_then(|v| v.as_u64()).unwrap_or(18) as u8;
            let preset = args
                .get("preset")
                .and_then(|v| v.as_str())
                .unwrap_or("fast")
                .to_string();
            let data = send_request(
                &sock,
                &IpcRequest::Export {
                    output_path,
                    options: ExportOptions {
                        crf,
                        preset,
                        ..Default::default()
                    },
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&data)? }]
            }))
        }
        other => anyhow::bail!("unknown tool: {other}"),
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");

        // Notifications have no id and expect no response
        if id.is_none() {
            continue;
        }

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "refilm-mcp", "version": "0.1.0" }
                }
            }),
            "tools/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tool_definitions() }
            }),
            "tools/call" => {
                let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
                let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let tool_args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                match call_tool(tool_name, &tool_args).await {
                    Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                    Err(e) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "isError": true,
                            "content": [{ "type": "text", "text": format!("Error: {e}") }]
                        }
                    }),
                }
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            }),
        };

        let mut out = serde_json::to_string(&response)?;
        out.push('\n');
        stdout.write_all(out.as_bytes()).await?;
        stdout.flush().await?;
    }
    Ok(())
}
