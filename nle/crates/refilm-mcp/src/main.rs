use refilm_core::{parse_timecode, Command, CommandOrigin};
use refilm_engine::ExportOptions;
use refilm_ipc::{default_socket_path, send_request, IpcRequest};
use serde_json::{json, Value};
use tokio::io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader};

fn tool_definitions() -> Value {
    json!([
        {
            "name": "get_timeline_state",
            "description": "Read compact timeline in microseconds. Use next_offset to page. For a small status check pass project_id and if_revision. Get one clip via clip_id, transcript rows via transcript_asset_id, or all data via full.",
            "inputSchema": {"type":"object","properties":{
                "full":{"type":"boolean"},"clip_id":{"type":"string"},
                "project_id":{"type":"string"},"if_revision":{"type":"integer"},"transcript_asset_id":{"type":"string"},
                "offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":200}
            },"additionalProperties":false}
        },
        {
            "name": "capture_viewport",
            "description": "Render and visually inspect the exact GPU-composited frame at a given timecode (or the current playhead). Returns a PNG image so you can verify framing, cuts, color grading, and overlays.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timecode": { "type": "string", "description": "Optional timecode (e.g. '4.5s', '00:00:12.500'). Defaults to current playhead." },
                    "width": { "type": "integer", "default": 640 },
                    "height": { "type": "integer", "default": 360 }
                }
            }
        },
        {
            "name": "import_media",
            "description": "Import a local file, including generated footage. Give track_id to insert in the same edit (default append).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute path to the media file." },
                    "track_id":{"type":"string"}, "start_us":{"type":"integer"}, "revision":{"type":"integer","minimum":0},"project_id":{"type":"string"}
                },
                "required": ["path","revision","project_id"]
            }
        },
        {
            "name": "dispatch_edit",
            "description": "Submit one edit or a batch for human preview. Only applies immediately in automatic mode. Pass the id as project_id and the revision you read. Never retry a pending batch.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "revision":{"type":"integer","minimum":0},"project_id":{"type":"string"},
                    "command":{"type":"object","description":"Tagged Rust command, e.g. {\"type\":\"batch\",\"label\":\"Rough cut\",\"commands\":[{\"type\":\"split_clip\",\"clip_id\":\"...\",\"at_timeline_us\":4000000}]}"}
                },
                "required": ["command","revision","project_id"]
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
            "description": "Restore a saved checkpoint in automatic mode only.",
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
            "description": "Undo in automatic mode only.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "redo",
            "description": "Redo in automatic mode only.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "export_video",
            "description": "Export to a new MP4 file in automatic mode only.",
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

async fn call_tool(name: &str, args: &Value, client: &str) -> anyhow::Result<Value> {
    let sock = default_socket_path();
    match name {
        "get_timeline_state" => {
            let query = serde_json::from_value(args.clone())?;
            let data = send_request(
                &sock,
                &IpcRequest::AgentState {
                    client: client.to_owned(),
                    query,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
            }))
        }
        "capture_viewport" => {
            let time_us = match args.get("timecode").and_then(|v| v.as_str()) {
                Some(tc) => Some(parse_timecode(tc)?),
                None => None,
            };
            let width = args
                .get("width")
                .and_then(|v| v.as_u64())
                .unwrap_or(640)
                .clamp(16, 1920) as u32;
            let height = args
                .get("height")
                .and_then(|v| v.as_u64())
                .unwrap_or(360)
                .clamp(16, 1920) as u32;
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
                &IpcRequest::AgentImport {
                    client: client.to_owned(),
                    path,
                    project_id: Some(
                        args["project_id"]
                            .as_str()
                            .ok_or_else(|| {
                                anyhow::anyhow!(
                                    "Read get_timeline_state first, then pass its id as project_id"
                                )
                            })?
                            .to_owned(),
                    ),
                    revision: Some(args["revision"].as_u64().ok_or_else(|| {
                        anyhow::anyhow!("Read get_timeline_state first and pass its revision")
                    })?),
                    track_id: args["track_id"].as_str().map(str::to_owned),
                    start_us: args["start_us"].as_i64(),
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
            }))
        }
        "dispatch_edit" => {
            let cmd: Command = serde_json::from_value(args["command"].clone())?;
            let data = send_request(
                &sock,
                &IpcRequest::AgentEdit {
                    client: client.to_owned(),
                    command: cmd,
                    project_id: Some(
                        args["project_id"]
                            .as_str()
                            .ok_or_else(|| {
                                anyhow::anyhow!(
                                    "Read get_timeline_state first, then pass its id as project_id"
                                )
                            })?
                            .to_owned(),
                    ),
                    revision: Some(args["revision"].as_u64().ok_or_else(|| {
                        anyhow::anyhow!("Read get_timeline_state first and pass its revision")
                    })?),
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
            }))
        }
        "create_checkpoint" => {
            let cp = args["name"].as_str().unwrap_or("ai_checkpoint").to_string();
            let data = send_request(&sock, &IpcRequest::CreateCheckpoint { name: cp }).await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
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
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
            }))
        }
        "undo" => {
            let data = send_request(
                &sock,
                &IpcRequest::Undo {
                    origin: CommandOrigin::AiAgent,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
            }))
        }
        "redo" => {
            let data = send_request(
                &sock,
                &IpcRequest::Redo {
                    origin: CommandOrigin::AiAgent,
                },
            )
            .await?;
            Ok(json!({
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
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
                &IpcRequest::AgentExport {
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
                "content": [{ "type": "text", "text": serde_json::to_string(&data)? }]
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

    let mut client = String::from("MCP");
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

        if method == "initialize" {
            if let Some(name) = req["params"]["clientInfo"]["name"].as_str() {
                client = name.chars().filter(|c| !c.is_control()).take(64).collect();
            }
        }
        let protocol = match req["params"]["protocolVersion"].as_str() {
            Some(v @ ("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")) => v,
            _ => "2025-11-25",
        };
        let response = match method {
            "ping" => json!({"jsonrpc":"2.0","id":id,"result":{}}),
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion":protocol,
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
                let tool_args = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match call_tool(tool_name, &tool_args, &client).await {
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
